import {mock} from 'bun:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, rmSync, writeFileSync, type FSWatcher, type PathLike} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {describe, test} from 'vitest'
import {WorkingTreeWatcher} from '../../src/host/watch'

type WatchCallback = (event: 'rename' | 'change', filename: string | Buffer | null) => void

const ROOT = join('/data', 'teammates')

const flush = (): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms)
  })

const createFakeWatch = (onClose?: () => void) => {
  const roots: PathLike[] = []
  const optionCalls: unknown[] = []
  const listeners: WatchCallback[] = []
  const closeSpy = mock(() => {
    if (onClose) onClose()
  })
  const impl = (root: PathLike, options?: unknown, listener?: WatchCallback): FSWatcher => {
    roots.push(root)
    optionCalls.push(options)
    if (listener !== undefined) listeners.push(listener)
    return {close: closeSpy} as unknown as FSWatcher
  }
  const emit = (filename: string | Buffer | null, event: 'rename' | 'change' = 'change'): void => {
    for (const listener of listeners) listener(event, filename)
  }
  return {watchFn: impl as unknown as typeof import('node:fs').watch, roots, optionCalls, closeSpy, emit}
}

const createFakeTimers = () => {
  const scheduled: Array<{handle: ReturnType<typeof setTimeout>; cb: () => void; ms: number}> = []
  const cleared: Array<ReturnType<typeof setTimeout>> = []
  const setTimeoutFn = (cb: () => void, ms: number): ReturnType<typeof setTimeout> => {
    const handle = (scheduled.length + 1) as unknown as ReturnType<typeof setTimeout>
    scheduled.push({handle, cb, ms})
    return handle
  }
  const clearTimeoutFn = (h: ReturnType<typeof setTimeout>): void => {
    cleared.push(h)
  }
  return {scheduled, cleared, setTimeoutFn, clearTimeoutFn}
}

const createDeps = () => {
  const fakeWatch = createFakeWatch()
  const timers = createFakeTimers()
  const clock = {now: 10_000}
  const externalSlugs: string[] = []
  const onExternalChange = (slug: string): Promise<void> => {
    externalSlugs.push(slug)
    return Promise.resolve()
  }
  return {fakeWatch, timers, clock, externalSlugs, onExternalChange}
}

describe('WorkingTreeWatcher', () => {
  test('start subscribes recursively once, handles Buffer and separators, and ignores null dot and invalid names', async () => {
    const d = createDeps()
    const w = new WorkingTreeWatcher({
      rootDir: ROOT,
      onExternalChange: d.onExternalChange,
      debounceMs: 120,
      setTimeoutFn: d.timers.setTimeoutFn,
      clearTimeoutFn: d.timers.clearTimeoutFn,
      watchFn: d.fakeWatch.watchFn,
    })
    w.start()
    w.start()
    assert.deepEqual(d.fakeWatch.roots, [ROOT])
    assert.deepEqual(d.fakeWatch.optionCalls, [{recursive: true}])

    d.fakeWatch.emit(null)
    d.fakeWatch.emit('')
    d.fakeWatch.emit('.hidden/TEAMMATE.md')
    d.fakeWatch.emit('.env')
    d.fakeWatch.emit('my-agent/.TEAMMATE.md.swp')
    d.fakeWatch.emit('my-agent/.git/config')
    d.fakeWatch.emit('my-agent/prompts/.tmp-9.md')
    d.fakeWatch.emit('Bad Slug/TEAMMATE.md')
    d.fakeWatch.emit('1numeric/x.md')
    assert.equal(d.timers.scheduled.length, 0)

    d.fakeWatch.emit(Buffer.from('buf-agent\\prompts\\01-intro.md'))
    assert.equal(d.timers.scheduled.length, 1)
    assert.equal(d.timers.scheduled[0].ms, 120)
    d.timers.scheduled[0].cb()
    await flush()
    assert.deepEqual(d.externalSlugs, ['buf-agent'])

    d.fakeWatch.emit('other-agent/prompts/01.md', 'rename')
    assert.equal(d.timers.scheduled.length, 2)
    d.timers.scheduled[1].cb()
    await flush()
    assert.deepEqual(d.externalSlugs, ['buf-agent', 'other-agent'])

    d.fakeWatch.emit('third-agent')
    assert.equal(d.timers.scheduled.length, 3)
    d.timers.scheduled[2].cb()
    await flush()
    assert.deepEqual(d.externalSlugs, ['buf-agent', 'other-agent', 'third-agent'])
    w.close()
  })

  test('default debounce is 300ms and bursts collapse per slug independently', async () => {
    const d = createDeps()
    const w = new WorkingTreeWatcher({rootDir: ROOT, onExternalChange: d.onExternalChange, setTimeoutFn: d.timers.setTimeoutFn, clearTimeoutFn: d.timers.clearTimeoutFn, watchFn: d.fakeWatch.watchFn})
    w.start()
    d.fakeWatch.emit('alpha/TEAMMATE.md')
    assert.equal(d.timers.scheduled[0].ms, 300)
    d.fakeWatch.emit('beta/TEAMMATE.md')
    d.fakeWatch.emit('alpha/prompts/02.md')
    assert.equal(d.timers.scheduled.length, 3)
    assert.deepEqual(d.timers.cleared, [d.timers.scheduled[0].handle])
    d.timers.scheduled[1].cb()
    d.timers.scheduled[2].cb()
    await flush()
    assert.deepEqual([...d.externalSlugs].sort(), ['alpha', 'beta'])
    w.close()
  })

  test('default real timer functions debounce and clear superseded timers', async () => {
    const d = createDeps()
    const w = new WorkingTreeWatcher({rootDir: ROOT, onExternalChange: d.onExternalChange, debounceMs: 30, watchFn: d.fakeWatch.watchFn})
    w.start()
    d.fakeWatch.emit('rt-agent/a.md')
    await delay(5)
    d.fakeWatch.emit('rt-agent/b.md')
    await delay(110)
    assert.deepEqual(d.externalSlugs, ['rt-agent'])
    w.close()
  })

  test('onExternalChange rejection is caught and swallowed', async () => {
    let fired = 0
    const timers = new Map<number, () => void>()
    let nextId = 1
    const w = new WorkingTreeWatcher({
      rootDir: '/fake',
      onExternalChange: async () => {
        fired += 1
        throw new Error('boom')
      },
      watchFn: (() => ({close: () => {}})) as unknown as typeof import('node:fs').watch,
      setTimeoutFn: cb => {
        const id = nextId++
        timers.set(id, cb)
        return id as unknown as ReturnType<typeof setTimeout>
      },
      clearTimeoutFn: h => {
        timers.delete(h as unknown as number)
      },
    })
    w.start()
    const hook = (w as unknown as {handleFilename: (n: string) => void}).handleFilename.bind(w)
    hook('my-agent/TEAMMATE.md')
    for (const cb of [...timers.values()]) cb()
    await new Promise(r => setTimeout(r, 10))
    assert.equal(fired, 1)
    w.close()
  })

  test('close clears pending timers, closes watcher once, is idempotent and stops post-close work', async () => {
    const d = createDeps()
    const w = new WorkingTreeWatcher({rootDir: ROOT, onExternalChange: d.onExternalChange, setTimeoutFn: d.timers.setTimeoutFn, clearTimeoutFn: d.timers.clearTimeoutFn, watchFn: d.fakeWatch.watchFn})
    w.start()
    d.fakeWatch.emit('a-one/TEAMMATE.md')
    d.fakeWatch.emit('b-two/TEAMMATE.md')
    assert.equal(d.timers.scheduled.length, 2)
    w.close()
    assert.equal(d.fakeWatch.closeSpy.mock.calls.length, 1)
    assert.deepEqual(d.timers.cleared, [d.timers.scheduled[0].handle, d.timers.scheduled[1].handle])
    w.close()
    assert.equal(d.fakeWatch.closeSpy.mock.calls.length, 1)
    assert.equal(d.timers.cleared.length, 2)

    d.fakeWatch.emit('a-one/other.md')
    d.fakeWatch.emit(null)
    assert.equal(d.timers.scheduled.length, 2)
    d.timers.scheduled[0].cb()
    d.timers.scheduled[1].cb()
    await flush()
    assert.deepEqual(d.externalSlugs, [])
    w.start()
    assert.deepEqual(d.fakeWatch.roots, [ROOT])
  })

  test('close before start never opens watcher and close tolerates watcher.close errors', async () => {
    const d1 = createDeps()
    const w1 = new WorkingTreeWatcher({rootDir: ROOT, onExternalChange: d1.onExternalChange, watchFn: d1.fakeWatch.watchFn})
    w1.close()
    w1.close()
    assert.equal(d1.fakeWatch.closeSpy.mock.calls.length, 0)
    w1.start()
    assert.equal(d1.fakeWatch.roots.length, 0)

    const failingWatch = createFakeWatch(() => {
      throw new Error('EIO on close')
    })
    const w2 = new WorkingTreeWatcher({rootDir: ROOT, onExternalChange: () => Promise.resolve(), watchFn: failingWatch.watchFn})
    w2.start()
    assert.doesNotThrow(() => {
      w2.close()
    })
    assert.equal(failingWatch.closeSpy.mock.calls.length, 1)
    assert.doesNotThrow(() => {
      w2.close()
    })
    assert.equal(failingWatch.closeSpy.mock.calls.length, 1)
    w2.start()
    assert.equal(failingWatch.roots.length, 1)
  })

  test('real fs.watch default factory observes external write in temp dir and closes cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-tm-watch-'))
    const slugDir = join(dir, 'smoke-agent')
    mkdirSync(slugDir, {recursive: true})
    const {promise, resolve, reject} = Promise.withResolvers<string>()
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for real fs.watch event'))
    }, 4000)
    const seen: string[] = []
    const w = new WorkingTreeWatcher({
      rootDir: dir,
      debounceMs: 50,
      onExternalChange: slug => {
        seen.push(slug)
        resolve(slug)
        return Promise.resolve()
      },
    })
    try {
      w.start()
      await delay(60)
      writeFileSync(join(slugDir, 'TEAMMATE.md'), '---\nname: smoke-agent\n---\n')
      const first = await promise
      assert.equal(first, 'smoke-agent')
      assert.ok(seen.includes('smoke-agent'))
    } finally {
      clearTimeout(timer)
      w.close()
      rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 100})
    }
  }, 15000)
})
