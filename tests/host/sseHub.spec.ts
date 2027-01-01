import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {SseHub} from '../../src/host/sseHub'
import {HOST_ROUTES, LIMITS} from '../../src/shared/constants'
import type {SseChangeFrame} from '../../src/shared/types'

const decoder = new TextDecoder()

const createFakeTimers = () => {
  const ticks: Array<{cb: () => void; ms: number; handle: ReturnType<typeof setInterval>}> = []
  const cleared: Array<ReturnType<typeof setInterval>> = []
  let nextId = 1
  const setIntervalFn = (cb: () => void, ms: number): ReturnType<typeof setInterval> => {
    const handle = nextId as unknown as ReturnType<typeof setInterval>
    nextId += 1
    ticks.push({cb, ms, handle})
    return handle
  }
  const clearIntervalFn = (handle: ReturnType<typeof setInterval>): void => {
    cleared.push(handle)
  }
  return {ticks, cleared, setIntervalFn, clearIntervalFn}
}

const withTimeout = async <T>(p: Promise<T>, ms = 2000): Promise<T> => {
  const {promise, reject} = Promise.withResolvers<never>()
  const timer = setTimeout(() => {
    reject(new Error('SSE read timed out'))
  }, ms)
  try {
    return await Promise.race([p, promise])
  } finally {
    clearTimeout(timer)
  }
}

const readText = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string> => {
  const {value, done} = await withTimeout(reader.read())
  assert.equal(done, false)
  return value ? decoder.decode(value) : ''
}

const readRemaining = async (reader: ReadableStreamDefaultReader<Uint8Array>): Promise<string[]> => {
  const out: string[] = []
  for (;;) {
    const {value, done} = await withTimeout(reader.read())
    if (done) return out
    if (value) out.push(decoder.decode(value))
  }
}

describe('SseHub framing and publishing', () => {
  test('emits ready frame first then single-line data frames for published payloads', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    assert.equal(ft.ticks.length, 0)
    const ac = new AbortController()
    const sub = hub.subscribe(ac.signal)
    assert.equal(HOST_ROUTES.events, '/api/dsh-teammate/events')
    assert.equal(ft.ticks.length, 1)
    assert.equal(ft.ticks[0].ms, LIMITS.sseHeartbeatMs)
    assert.equal(hub.size, 1)
    const reader = sub.stream.getReader()
    assert.equal(await readText(reader), 'data: {"type":"ready"}\n\n')

    const payload: SseChangeFrame = {type: 'change', topics: ['teammates', 'drafts'], id: 'id-1', sessionId: 's-1'}
    hub.publish(payload)
    const changeText = await readText(reader)
    assert.equal(changeText, `data: ${JSON.stringify(payload)}\n\n`)
    assert.deepEqual(changeText.split('\n'), [`data: ${JSON.stringify(payload)}`, '', ''])

    hub.publish({type: 'change', topics: ['line1\nline2']})
    const multilineText = await readText(reader)
    assert.equal(multilineText.split('\n').length, 3)
    assert.ok(multilineText.startsWith('data: '))
    const jsonLine = multilineText.slice('data: '.length).trimEnd()
    const parsed: unknown = JSON.parse(jsonLine) as unknown
    assert.deepEqual(parsed, {type: 'change', topics: ['line1\nline2']})

    sub.close()
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 1)
    assert.deepEqual(await readRemaining(reader), [])
  })

  test('writes heartbeat comment frames and stops sending after close', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({maxQueue: 8, heartbeatMs: 250, setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    const sub = hub.subscribe(new AbortController().signal)
    assert.equal(ft.ticks[0].ms, 250)
    const reader = sub.stream.getReader()
    assert.equal(await readText(reader), 'data: {"type":"ready"}\n\n')

    ft.ticks[0].cb()
    assert.equal(await readText(reader), ': ping\n\n')

    const pendingRead = reader.read()
    ft.ticks[0].cb()
    const {value} = await withTimeout(pendingRead)
    assert.equal(value ? decoder.decode(value) : '', ': ping\n\n')

    sub.close()
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 1)
    ft.ticks[0].cb()
    hub.publish({type: 'change', topics: ['after-close']})
    assert.deepEqual(await readRemaining(reader), [])
  })

  test('flushes queued frames in order through pull once backpressure clears', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({maxQueue: 10, setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    const sub = hub.subscribe(new AbortController().signal)
    hub.publish({type: 'change', topics: ['first']})
    hub.publish({type: 'change', topics: ['second']})
    const reader = sub.stream.getReader()
    assert.equal(await readText(reader), 'data: {"type":"ready"}\n\n')
    assert.equal(await readText(reader), 'data: {"type":"change","topics":["first"]}\n\n')
    assert.equal(await readText(reader), 'data: {"type":"change","topics":["second"]}\n\n')
    sub.close()
    assert.deepEqual(await readRemaining(reader), [])
  })
})

describe('SseHub lifecycle and closure', () => {
  test('closes subscribers on signal abort including already-aborted signals and keeps close idempotent', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    const ac = new AbortController()
    const sub = hub.subscribe(ac.signal)
    const reader = sub.stream.getReader()
    assert.equal(await readText(reader), 'data: {"type":"ready"}\n\n')
    ac.abort()
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 1)
    hub.publish({type: 'change', topics: ['ignored']})
    assert.deepEqual(await readRemaining(reader), [])
    sub.close()
    assert.equal(ft.cleared.length, 1)

    const preAborted = hub.subscribe(AbortSignal.abort())
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 2)
    const reader2 = preAborted.stream.getReader()
    assert.equal(await readText(reader2), 'data: {"type":"ready"}\n\n')
    assert.deepEqual(await readRemaining(reader2), [])
    preAborted.close()
    assert.equal(ft.cleared.length, 2)
  })

  test('closeAll closes all subscribers, cancel closes stream, and closeAll on empty hub is safe', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    hub.closeAll()
    assert.equal(hub.size, 0)
    const subs = [hub.subscribe(new AbortController().signal), hub.subscribe(new AbortController().signal), hub.subscribe(new AbortController().signal)]
    assert.equal(hub.size, 3)
    hub.closeAll()
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 3)
    for (const s of subs) {
      const r = s.stream.getReader()
      assert.equal(await readText(r), 'data: {"type":"ready"}\n\n')
      assert.deepEqual(await readRemaining(r), [])
      s.close()
    }
    assert.equal(ft.cleared.length, 3)

    const subCancel = hub.subscribe(new AbortController().signal)
    const cancelReader = subCancel.stream.getReader()
    assert.equal(subCancel.stream.locked, true)
    await withTimeout(cancelReader.cancel())
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 4)
    subCancel.close()
    assert.equal(ft.cleared.length, 4)
  })

  test('works with default constructor and real timers for heartbeat and disposal', async () => {
    const defaultHub = new SseHub()
    const s0 = defaultHub.subscribe(new AbortController().signal)
    assert.equal(defaultHub.size, 1)
    defaultHub.closeAll()
    assert.equal(defaultHub.size, 0)
    const r0 = s0.stream.getReader()
    assert.equal(await readText(r0), 'data: {"type":"ready"}\n\n')
    assert.deepEqual(await readRemaining(r0), [])

    const realHub = new SseHub({heartbeatMs: 10})
    const s1 = realHub.subscribe(new AbortController().signal)
    const r1 = s1.stream.getReader()
    assert.equal(await readText(r1), 'data: {"type":"ready"}\n\n')
    assert.equal(await readText(r1), ': ping\n\n')
    await withTimeout(r1.cancel())
    assert.equal(realHub.size, 0)
  })
})

describe('SseHub backpressure and bounded queues', () => {
  test('closes slow non-reading subscribers once queue exceeds maxQueue and keeps fast ones alive', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({maxQueue: 3, setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    const slow = hub.subscribe(new AbortController().signal)
    const fast = hub.subscribe(new AbortController().signal)
    const fastReader = fast.stream.getReader()
    assert.equal(await readText(fastReader), 'data: {"type":"ready"}\n\n')
    assert.equal(hub.size, 2)

    hub.publish({type: 'change', topics: ['p1']})
    hub.publish({type: 'change', topics: ['p2']})
    assert.equal(hub.size, 2)
    hub.publish({type: 'change', topics: ['p3']})
    assert.equal(hub.size, 2)
    assert.equal(ft.cleared.length, 0)

    assert.equal(await readText(fastReader), 'data: {"type":"change","topics":["p1"]}\n\n')

    hub.publish({type: 'change', topics: ['p4']})
    assert.equal(hub.size, 1)
    assert.equal(ft.cleared.length, 1)

    assert.equal(await readText(fastReader), 'data: {"type":"change","topics":["p2"]}\n\n')
    assert.equal(await readText(fastReader), 'data: {"type":"change","topics":["p3"]}\n\n')
    assert.equal(await readText(fastReader), 'data: {"type":"change","topics":["p4"]}\n\n')

    slow.close()
    assert.equal(ft.cleared.length, 1)
    fast.close()
    assert.equal(hub.size, 0)
  })

  test('uses LIMITS.sseMaxQueue by default for overflow protection', async () => {
    const ft = createFakeTimers()
    const hub = new SseHub({setIntervalFn: ft.setIntervalFn, clearIntervalFn: ft.clearIntervalFn})
    const slow = hub.subscribe(new AbortController().signal)
    assert.equal(LIMITS.sseMaxQueue, 256)
    for (let i = 0; i < LIMITS.sseMaxQueue; i += 1) {
      hub.publish({type: 'change', topics: [`t${i}`]})
    }
    assert.equal(hub.size, 1)
    hub.publish({type: 'change', topics: ['overflow']})
    assert.equal(hub.size, 0)
    assert.equal(ft.cleared.length, 1)
    const reader = slow.stream.getReader()
    const chunks = await readRemaining(reader)
    assert.ok(chunks.length > 0)
    assert.equal(chunks[0], 'data: {"type":"ready"}\n\n')
  })
})
