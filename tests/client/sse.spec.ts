import {spyOn} from 'bun:test'
import {describe, expect, test} from 'vitest'
import {DEFAULT_BACKOFF_MS, createSseClient, frameDataLines, parseSseBuffer, type ReaderLike, type ResponseLike} from '../../src/client/sse'
import type {SseChangeFrame} from '../../src/shared/types'

const enc = new TextEncoder()

const flush = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0))
}

function deferred<T>() {
  const box: {resolve: (value: T) => void; reject: (reason: unknown) => void} = {resolve: () => {}, reject: () => {}}
  const promise = new Promise<T>((res, rej) => {
    box.resolve = res
    box.reject = rej
  })
  return {promise, resolve: box.resolve, reject: box.reject}
}

function makeTimers() {
  let nextId = 1
  const pending = new Map<number, {cb: () => void; ms: number}>()
  const cleared: number[] = []
  const setTimeoutImpl = (cb: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const id = nextId
    nextId += 1
    pending.set(id, {cb, ms})
    return id as unknown as ReturnType<typeof setTimeout>
  }
  const clearTimeoutImpl = (h: ReturnType<typeof setTimeout>): void => {
    const id = h as unknown as number
    cleared.push(id)
    pending.delete(id)
  }
  const fireNext = (): number => {
    const first = pending.keys().next()
    if (first.done) throw new Error('no pending timer')
    const id = first.value
    const entry = pending.get(id)
    pending.delete(id)
    if (entry === undefined) throw new Error('missing timer')
    entry.cb()
    return entry.ms
  }
  return {pending, cleared, setTimeoutImpl, clearTimeoutImpl, fireNext}
}

interface FakeStreamOptions {
  chunks?: Array<{done: boolean; value?: Uint8Array} | Promise<{done: boolean; value?: Uint8Array}>>
  cancelImpl?: () => Promise<void>
}

function makeReader(opts: FakeStreamOptions) {
  const queue = [...(opts.chunks ?? [])]
  let cancelled = 0
  const reader: ReaderLike = {
    read: async () => {
      const next = queue.shift()
      if (next === undefined) return {done: true}
      return next
    },
    cancel: () => {
      cancelled += 1
      return opts.cancelImpl ? opts.cancelImpl() : Promise.resolve()
    },
  }
  return {
    reader,
    cancelledCount: () => cancelled,
    push: (c: {done: boolean; value?: Uint8Array}) => {
      queue.push(c)
    },
  }
}

function streamResponse(reader: ReaderLike, ok = true): ResponseLike {
  return {ok, body: {getReader: () => reader}}
}

describe('parseSseBuffer', () => {
  test('reassembles partial frames across chunks and multiple frames per chunk', () => {
    const r1 = parseSseBuffer('', 'data: {"a":')
    expect(r1.frames).toEqual([])
    expect(r1.rest).toBe('data: {"a":')
    const r2 = parseSseBuffer(r1.rest, '1}\n\ndata: second\n\ndata: partial')
    expect(r2.frames).toEqual(['data: {"a":1}', 'data: second'])
    expect(r2.rest).toBe('data: partial')
  })
  test('normalizes CRLF and bare CR including split CRLF across chunks', () => {
    const r1 = parseSseBuffer('', 'data: one\r\n\r\ndata: two\r\n\r')
    expect(r1.frames).toEqual(['data: one'])
    expect(r1.rest).toBe('data: two\n\r')
    const r2 = parseSseBuffer(r1.rest, '\n')
    expect(r2.frames).toEqual(['data: two'])
    expect(r2.rest).toBe('')
    const r3 = parseSseBuffer('', 'a\rb')
    expect(r3.rest).toBe('a\nb')
    expect(parseSseBuffer('', '')).toEqual({frames: [], rest: ''})
  })
})

describe('frameDataLines', () => {
  test('extracts data lines, strips single space, ignores comments and fields', () => {
    expect(frameDataLines(': ping\nevent: change\ndata: hello\ndata:world\ndata:\ndata:  spaced')).toBe('hello\nworld\n\n spaced')
    expect(frameDataLines(': only comment\r\nevent: x')).toBe('')
    expect(frameDataLines('data: a\r\ndata: b')).toBe('a\nb')
  })
})

describe('createSseClient', () => {
  test('emits ready and change frames across chunk boundaries, ignores comments and malformed frames, reconnects on end', async () => {
    const timers = makeTimers()
    const frames: SseChangeFrame[] = []
    const statuses: string[] = []
    const r = makeReader({
      chunks: [
        {done: false, value: enc.encode(': ping\n\ndata: {"type":"re')},
        {done: false},
        {done: false, value: enc.encode('ady"}\r\n\r\ndata: {"type":"change","top')},
        {done: false, value: enc.encode('ics":["drafts","tasks"],"id":"c1","sessionId":"s1"}\n\n')},
        {done: false, value: enc.encode('data: {bad json\n\ndata: 123\n\ndata: {"type":"unknown"}\n\ndata: {"type":"change","topics":"bad"}\n\n')},
        {done: false, value: enc.encode('data: {"type":\ndata: "ready"}\n\n')},
        {done: true},
      ],
    })
    const urls: string[] = []
    const signals: Array<AbortSignal | undefined> = []
    const client = createSseClient({
      url: 'api/dsh-teammate/events',
      fetchImpl: async (input, init) => {
        urls.push(input)
        signals.push(init?.signal)
        return streamResponse(r.reader)
      },
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      backoffMs: [100, 200],
      onFrame: f => {
        frames.push(f)
      },
      onStatus: s => {
        statuses.push(s)
      },
    })
    client.start()
    client.start()
    await flush()
    expect(urls).toEqual(['api/dsh-teammate/events'])
    expect(frames).toEqual([{type: 'ready'}, {type: 'change', topics: ['drafts', 'tasks'], id: 'c1', sessionId: 's1'}, {type: 'ready'}])
    expect(statuses).toEqual(['open', 'open', 'reconnecting'])
    expect(signals[0]?.aborted).toBe(false)
    expect(timers.pending.size).toBe(1)
    client.dispose()
    expect(signals[0]?.aborted).toBe(true)
  })

  test('change frame without optional id/sessionId omits them and handles non-string topic items', async () => {
    const timers = makeTimers()
    const frames: SseChangeFrame[] = []
    const r = makeReader({chunks: [{done: false, value: enc.encode('data: {"type":"change","topics":["tasks",7]}\n\n\n\n')}, {done: true}]})
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => streamResponse(r.reader),
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: f => {
        frames.push(f)
      },
    })
    client.start()
    await flush()
    expect(frames).toEqual([{type: 'change', topics: ['tasks']}])
    client.dispose()
  })

  test('reconnect backoff caps at last entry and resets after ready frame, aborting previous controller', async () => {
    const timers = makeTimers()
    const statuses: string[] = []
    const frames: SseChangeFrame[] = []
    let call = 0
    const abortSpy = spyOn(AbortController.prototype, 'abort')
    let threwOnce = false
    abortSpy.mockImplementation(() => {
      if (!threwOnce) {
        threwOnce = true
        throw new Error('abort boom')
      }
    })
    try {
      const client = createSseClient({
        url: '/sse',
        fetchImpl: async () => {
          call += 1
          if (call === 1 || call === 2 || call === 3) throw new Error('network down')
          if (call === 4) return streamResponse(makeReader({chunks: [{done: false, value: enc.encode('data: {"type":"ready"}\n\n')}, {done: true}]}).reader)
          throw new Error('fail again')
        },
        setTimeoutImpl: timers.setTimeoutImpl,
        clearTimeoutImpl: timers.clearTimeoutImpl,
        backoffMs: [10, 20, 30],
        onFrame: f => {
          frames.push(f)
        },
        onStatus: s => {
          statuses.push(s)
        },
      })
      client.start()
      await flush()
      expect(call).toBe(1)
      expect(timers.fireNext()).toBe(10)
      await flush()
      expect(call).toBe(2)
      expect(timers.fireNext()).toBe(20)
      await flush()
      expect(call).toBe(3)
      expect(timers.fireNext()).toBe(30)
      await flush()
      expect(call).toBe(4)
      expect(frames).toEqual([{type: 'ready'}])
      expect(timers.fireNext()).toBe(10)
      await flush()
      expect(call).toBe(5)
      expect(statuses[0]).toBe('reconnecting')
      expect(statuses).toContain('open')
      client.dispose()
    } finally {
      abortSpy.mockRestore()
    }
  })

  test('uses default backoff and empty backoff list fallback', async () => {
    const timers = makeTimers()
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => ({ok: false, status: 503, body: null}),
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: () => {},
    })
    client.start()
    await flush()
    expect(timers.fireNext()).toBe(DEFAULT_BACKOFF_MS.at(0) ?? 500)
    client.dispose()

    const timers2 = makeTimers()
    const client2 = createSseClient({
      url: '/sse',
      fetchImpl: async () => ({ok: false, status: 503, body: null}),
      setTimeoutImpl: timers2.setTimeoutImpl,
      clearTimeoutImpl: timers2.clearTimeoutImpl,
      backoffMs: [],
      onFrame: () => {},
    })
    client2.start()
    await flush()
    expect(timers2.fireNext()).toBe(0)
    client2.dispose()
  })

  test('reconnects on ok response with null body', async () => {
    const timers = makeTimers()
    const statuses: string[] = []
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => ({ok: true, body: null}),
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: () => {},
      onStatus: s => {
        statuses.push(s)
      },
    })
    client.start()
    await flush()
    expect(statuses).toEqual(['reconnecting'])
    expect(timers.pending.size).toBe(1)
    client.dispose()
    expect(timers.pending.size).toBe(0)
  })

  test('default setTimeoutImpl and clearTimeoutImpl and default fetchImpl wrapper work and clean up', async () => {
    const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue({ok: false, status: 502} as Response)
    try {
      const statuses: string[] = []
      const client = createSseClient({
        url: '/sse-default',
        backoffMs: [60000],
        onFrame: () => {},
        onStatus: s => {
          statuses.push(s)
        },
      })
      client.start()
      await flush()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(statuses).toEqual(['reconnecting'])
      client.dispose()
      expect(statuses).toEqual(['reconnecting'])
    } finally {
      fetchSpy.mockRestore()
    }
  })

  test('dispose mid-read cancels reader, swallows cancel rejection and aborts, and never reconnects', async () => {
    const timers = makeTimers()
    const pendingRead = deferred<{done: boolean; value?: Uint8Array}>()
    let cancelCalls = 0
    const reader: ReaderLike = {
      read: () => pendingRead.promise,
      cancel: () => {
        cancelCalls += 1
        return Promise.reject(new Error('cancel failed'))
      },
    }
    const statuses: string[] = []
    const frames: SseChangeFrame[] = []
    let fetchCount = 0
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => {
        fetchCount += 1
        return streamResponse(reader)
      },
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: f => {
        frames.push(f)
      },
      onStatus: s => {
        statuses.push(s)
      },
    })
    client.start()
    await flush()
    client.dispose()
    client.dispose()
    pendingRead.resolve({done: false, value: enc.encode('data: {"type":"ready"}\n\n')})
    await flush()
    expect(cancelCalls).toBe(1)
    expect(fetchCount).toBe(1)
    expect(frames).toEqual([])
    expect(statuses).toEqual([])
    expect(timers.pending.size).toBe(0)
    client.start()
    await flush()
    expect(fetchCount).toBe(1)
  })

  test('dispose before start prevents start from connecting', async () => {
    const timers = makeTimers()
    let fetchCount = 0
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => {
        fetchCount += 1
        throw new Error('x')
      },
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: () => {},
    })
    client.dispose()
    client.start()
    await flush()
    expect(fetchCount).toBe(0)
  })

  test('dispose while fetch promise is in flight prevents reader attach and reconnect', async () => {
    const timers = makeTimers()
    const pendingFetch = deferred<ResponseLike>()
    let cancelCalls = 0
    const client = createSseClient({url: '/sse', fetchImpl: () => pendingFetch.promise, setTimeoutImpl: timers.setTimeoutImpl, clearTimeoutImpl: timers.clearTimeoutImpl, onFrame: () => {}})
    client.start()
    client.dispose()
    pendingFetch.resolve(
      streamResponse(
        makeReader({
          cancelImpl: async () => {
            cancelCalls += 1
          },
        }).reader,
      ),
    )
    await flush()
    expect(cancelCalls).toBe(0)
    expect(timers.pending.size).toBe(0)
  })

  test('dispose on first frame breaks frame batch and read loop without reconnect', async () => {
    const timers = makeTimers()
    const frames: SseChangeFrame[] = []
    let holder: {dispose(): void} | null = null
    let readCount = 0
    const reader: ReaderLike = {
      read: async () => {
        readCount += 1
        if (readCount === 1) {
          return {done: false, value: enc.encode('data: {"type":"ready"}\n\ndata: {"type":"ready"}\n\n')}
        }
        return Promise.reject(new Error('read error'))
      },
      cancel: () => Promise.resolve(),
    }
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => streamResponse(reader),
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: f => {
        frames.push(f)
        holder?.dispose()
      },
    })
    holder = client
    client.start()
    await flush()
    expect(frames).toEqual([{type: 'ready'}])
    expect(readCount).toBe(1)
    expect(timers.pending.size).toBe(0)
  })

  test('read rejection after dispose is swallowed without status or reconnect', async () => {
    const timers2 = makeTimers()
    const statuses2: string[] = []
    const d = deferred<{done: boolean; value?: Uint8Array}>()
    const client2 = createSseClient({
      url: '/sse2',
      fetchImpl: async () => streamResponse({read: () => d.promise, cancel: () => Promise.resolve()}),
      setTimeoutImpl: timers2.setTimeoutImpl,
      clearTimeoutImpl: timers2.clearTimeoutImpl,
      onFrame: () => {},
      onStatus: s => {
        statuses2.push(s)
      },
    })
    client2.start()
    await flush()
    client2.dispose()
    d.reject(new Error('aborted read'))
    await flush()
    expect(statuses2).toEqual([])
    expect(timers2.pending.size).toBe(0)
  })

  test('reader read rejection while active triggers reconnect and clears active reader state', async () => {
    const timers = makeTimers()
    const statuses: string[] = []
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async () => streamResponse({read: () => Promise.reject(new Error('stream broke')), cancel: () => Promise.resolve()}),
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: () => {},
      onStatus: s => {
        statuses.push(s)
      },
    })
    client.start()
    await flush()
    expect(statuses).toEqual(['reconnecting'])
    expect(timers.pending.size).toBe(1)
    client.dispose()
  })

  test('dispose when controller.abort throws swallows error; timer cleared when handle exists', async () => {
    const timers = makeTimers()
    const abortSpy = spyOn(AbortController.prototype, 'abort').mockImplementation(() => {
      throw new Error('abort failed')
    })
    try {
      const client = createSseClient({
        url: '/sse',
        fetchImpl: async () => ({ok: false, body: null}),
        setTimeoutImpl: timers.setTimeoutImpl,
        clearTimeoutImpl: timers.clearTimeoutImpl,
        onFrame: () => {},
      })
      client.start()
      await flush()
      expect(timers.pending.size).toBe(1)
      client.dispose()
      expect(timers.pending.size).toBe(0)
      expect(timers.cleared.length).toBe(1)
    } finally {
      abortSpy.mockRestore()
    }
  })

  test('real AbortSignal passed to fetch is aborted between attempts and on dispose', async () => {
    const timers = makeTimers()
    const seenSignals: Array<AbortSignal | undefined> = []
    let call = 0
    const client = createSseClient({
      url: '/sse',
      fetchImpl: async (_input, init) => {
        call += 1
        seenSignals.push(init?.signal)
        return {ok: false, body: null}
      },
      setTimeoutImpl: timers.setTimeoutImpl,
      clearTimeoutImpl: timers.clearTimeoutImpl,
      onFrame: () => {},
    })
    client.start()
    await flush()
    timers.fireNext()
    await flush()
    expect(call).toBe(2)
    expect(seenSignals.at(0)?.aborted).toBe(true)
    client.dispose()
    expect(seenSignals.at(1)?.aborted).toBe(true)
  })
})
