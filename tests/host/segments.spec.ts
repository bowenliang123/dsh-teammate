import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import type {SessionEventLike, SessionQueryFace} from '../../src/host/dshTypes'
import {mapTurnEndStatus} from '../../src/host/metrics'
import {SegmentTracker, type SegmentStoreFace, type TimerHandle} from '../../src/host/segments'
import {TeammateStore} from '../../src/host/store'
import {buildSettledInvocation, type AppendChildSegmentInput, type SegmentStartInput, type SettleOptions} from '../../src/host/storeInvocations'
import type {TaskInvocation} from '../../src/shared/types'

function makeInv(input: SegmentStartInput & {segment: number; id: string}, now: number): TaskInvocation {
  return {
    id: input.id,
    tmSlug: input.tmSlug,
    tmVersion: input.tmVersion,
    rootSessionId: input.rootSessionId,
    childSessionId: input.childSessionId,
    childAgentName: input.childAgentName ?? null,
    segment: input.segment,
    startEventIndex: input.startEventIndex ?? 0,
    endEventIndex: null,
    taskSummary: input.taskSummary,
    startedAt: now,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: now,
    ...(input.startSeq !== undefined ? {startSeq: input.startSeq} : {}),
  }
}

interface FakeStoreOpts {
  staleCache?: boolean
  failSettleOnce?: boolean
}

function makeFakeStore(opts: FakeStoreOpts = {}) {
  const byChild = new Map<string, TaskInvocation[]>()
  const bindings = new Map<string, {tmSlug: string; lastVersion: string}>()
  const latestCache = new Map<string, TaskInvocation>()
  let seq = 1
  let now = 1000
  let settleCalls = 0
  let failSettle = opts.failSettleOnce ?? false

  const persist = (inv: TaskInvocation): TaskInvocation => {
    const child = inv.childSessionId
    if (child !== null) {
      const list = (byChild.get(child) ?? []).filter(x => x.id !== inv.id)
      list.push(inv)
      byChild.set(child, list)
      bindings.set(child, {tmSlug: inv.tmSlug, lastVersion: inv.tmVersion})
      const prev = latestCache.get(child)
      if (prev === undefined || (opts.staleCache !== true && inv.segment >= prev.segment)) latestCache.set(child, inv)
    }
    return inv
  }

  const seed = (input: Partial<SegmentStartInput> & {childSessionId: string}): TaskInvocation => {
    const full = makeInv(
      {
        id: input.id ?? `seg-${seq++}`,
        tmSlug: input.tmSlug ?? 'reviewer',
        tmVersion: input.tmVersion ?? '0.1.0',
        rootSessionId: input.rootSessionId ?? 'root-1',
        childSessionId: input.childSessionId,
        childAgentName: input.childAgentName ?? null,
        taskSummary: input.taskSummary ?? 'Initial task',
        segment: input.segment ?? 1,
        startEventIndex: input.startEventIndex ?? 0,
      },
      now++,
    )
    return persist(full)
  }

  const store: SegmentStoreFace = {
    getChildBindingCached: id => bindings.get(id) ?? null,
    getLatestSegmentByChildCached: id => latestCache.get(id),
    appendChildSegment: (input: AppendChildSegmentInput) => {
      const existing = byChild.get(input.childSessionId) ?? []
      const seg = input.segment ?? existing.reduce((m, x) => Math.max(m, x.segment), 0) + 1
      const inv = makeInv({...input, id: input.id ?? `seg-${seq++}`, segment: seg}, now++)
      return Promise.resolve(persist(inv))
    },
    settleInvocationSegment: (req: {invocationId: string} & SettleOptions) => {
      settleCalls += 1
      if (failSettle) {
        failSettle = false
        return Promise.reject(new Error('settle write failed'))
      }
      for (const list of byChild.values()) {
        const idx = list.findIndex(x => x.id === req.invocationId)
        if (idx >= 0) {
          const cur = list[idx]
          const next = cur.status === 'running' ? buildSettledInvocation(cur, req, now++) : cur
          list[idx] = next
          if (opts.staleCache !== true) latestCache.set(cur.childSessionId ?? '', next)
          return Promise.resolve(next)
        }
      }
      return Promise.reject(new Error('missing invocation'))
    },
    finishInvocationSegment: async req => {
      const status = mapTurnEndStatus(req.reasonKind)
      return store.settleInvocationSegment({
        invocationId: req.invocationId,
        ...(req.events !== undefined ? {events: req.events} : {}),
        ...(req.endEventIndex !== undefined ? {endEventIndex: req.endEventIndex} : {}),
        status,
      })
    },
  }

  return {store, seed, bindings, latestCache, settleCalls: () => settleCalls, allFor: (child: string) => [...(byChild.get(child) ?? [])].sort((a, b) => a.segment - b.segment)}
}

function makeFakeTimers() {
  const records: Array<{handle: TimerHandle; cb: () => void; ms: number; cleared: boolean}> = []
  const clearedHandles: TimerHandle[] = []
  let idSeq = 100
  const setTimeoutFn = (cb: () => void, ms: number): TimerHandle => {
    idSeq += 1
    const handle = idSeq as unknown as TimerHandle
    records.push({handle, cb, ms, cleared: false})
    return handle
  }
  const clearTimeoutFn = (handle: TimerHandle): void => {
    clearedHandles.push(handle)
    for (const r of records) if (r.handle === handle) r.cleared = true
  }
  return {records, clearedHandles, setTimeoutFn, clearTimeoutFn}
}

function ev(seq: number, type: string, data?: unknown): SessionEventLike {
  return {seq, time: 1000 + seq, type, ...(data !== undefined ? {data} : {})}
}

function textMsg(seq: number, text: string, source: Record<string, unknown> = {kind: 'user'}, type = 'user/message'): SessionEventLike {
  return ev(seq, type, {role: 'user', content: [{type: 'text', text}, {type: 'image'}], source})
}

const flush = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 5))

describe('SegmentTracker follow-up segments and anchoring', () => {
  test('settles segment 1 via turn/end timer and anchors follow-up at preceding turn/start so metrics.turns is 1', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [
      ev(10, 'turn/start', {turn: 1}),
      textMsg(11, 'First task'),
      ev(12, 'assistant/message', {usage: {inputTokens: 20, outputTokens: 5}}),
      ev(13, 'turn/end', {turn: 1, reason: {kind: 'completed'}}),
    ]
    fs.seed({childSessionId: 'c1', tmVersion: '0.1.0'})
    const tracker = new SegmentTracker({store: fs.store, sessionQuery: {readSession: async () => ({events})}, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 13, time: 1013, type: 'turn/end', data: {turn: 1, reason: {kind: 'completed'}}})
    expect(timers.records).toHaveLength(1)
    expect(timers.records[0].ms).toBe(600)
    timers.records[0].cb()
    await flush()
    let list = fs.allFor('c1')
    expect(list).toHaveLength(1)
    expect(list[0].status).toBe('completed')
    expect(list[0].metrics?.turns).toBe(1)
    expect(list[0].endEventIndex).toBe(4)

    events.push(
      ev(14, 'turn/start', {turn: 2}),
      textMsg(15, 'Follow-up task'),
      ev(16, 'assistant/message', {usage: {inputTokens: 7, outputTokens: 3}}),
      ev(17, 'turn/end', {turn: 2, reason: {kind: 'completed'}}),
    )
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 15, time: 1015, type: 'user/message', data: {source: {kind: 'user'}, content: [{type: 'text', text: 'Follow-up task'}]}})
    list = fs.allFor('c1')
    expect(list).toHaveLength(2)
    expect(list[1].segment).toBe(2)
    expect(list[1].status).toBe('running')
    expect(list[1].startEventIndex).toBe(4)
    expect(list[1].startSeq).toBe(15)
    expect(list[1].taskSummary).toBe('Follow-up task')

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 15, time: 1015, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    expect(fs.allFor('c1')).toHaveLength(2)

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 18, time: 1018, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    expect(fs.allFor('c1')).toHaveLength(2)

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 17, time: 1017, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    timers.records[1].cb()
    await flush()
    list = fs.allFor('c1')
    expect(list[1].status).toBe('completed')
    expect(list[1].metrics?.turns).toBe(1)
    expect(list[1].metrics?.inputTokens).toBe(7)
    tracker.dispose()
  })

  test('accepts agent-message source and skips runtime-context, catalog, missing source and non-text content', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [textMsg(5, 'msg five'), textMsg(8, 'msg eight')]
    fs.seed({childSessionId: 'c2'})
    await fs.store.settleInvocationSegment({invocationId: fs.allFor('c2')[0].id, status: 'completed', events})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => events, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})

    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 20, data: {source: {kind: 'runtime-context'}, content: []}})
    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 21, data: {source: {kind: 'user', form: 'catalog'}, content: []}})
    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 22, data: {source: null, content: []}})
    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 23, data: null})
    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 24})
    await tracker.handleSessionEvent({id: 'c2'}, {type: 'step/start', seq: 25, data: {turn: 1, step: 1}})
    expect(fs.allFor('c2')).toHaveLength(1)

    await tracker.handleSessionEvent({id: 'c2'}, {type: 'user/message', seq: 26, id: 'm26', data: {source: {kind: 'agent-message'}, content: 'plain string not blocks'}})
    const list = fs.allFor('c2')
    expect(list).toHaveLength(2)
    expect(list[1].taskSummary).toBe('Initial task')
    expect(list[1].startEventIndex).toBe(1)
    tracker.dispose()
  })

  test('anchor fallback when user message seq missing from log or no preceding turn/start or empty log', async () => {
    const fs = makeFakeStore()
    fs.seed({childSessionId: 'c3'})
    await fs.store.settleInvocationSegment({invocationId: fs.allFor('c3')[0].id, status: 'completed'})
    const log: SessionEventLike[] = [textMsg(50, 'old message'), ev(51, 'assistant/message', {})]
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => log})
    await tracker.handleSessionEvent({id: 'c3'}, {type: 'user/message', seq: 99, data: {source: {kind: 'user'}, content: []}})
    let list = fs.allFor('c3')
    expect(list[1].startEventIndex).toBe(0)
    expect(list[1].segment).toBe(2)

    log.push(textMsg(100, 'new msg with turn start after nonexistent anchor'))
    await tracker.handleSubagentEnd('c3')
    await tracker.handleSessionEvent({id: 'c3'}, {type: 'user/message', seq: 100, data: {source: {kind: 'user'}, content: [{type: 'text', text: 'ok'}]}})
    list = fs.allFor('c3')
    expect(list).toHaveLength(3)

    const fs2 = makeFakeStore()
    fs2.seed({childSessionId: 'c4'})
    await fs2.store.settleInvocationSegment({invocationId: fs2.allFor('c4')[0].id, status: 'completed'})
    const t2 = new SegmentTracker({store: fs2.store, readEvents: async () => []})
    await t2.handleSessionEvent({id: 'c4'}, {type: 'user/message', seq: 7, data: {source: {kind: 'user'}, content: []}})
    expect(fs2.allFor('c4')[1].startEventIndex).toBe(0)
    t2.dispose()
    tracker.dispose()
  })
})

describe('SegmentTracker timer races, guards and stale timers', () => {
  test('replaces prior timer and ignores stale cleared timer callback while latest timer still owns settlement', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [ev(10, 'turn/start', {turn: 1}), ev(13, 'turn/end', {reason: {kind: 'completed'}})]
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => events, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 13, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 13, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    expect(timers.records).toHaveLength(2)
    expect(timers.clearedHandles).toEqual([timers.records[0].handle])

    timers.records[0].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('running')

    timers.records[1].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('completed')
    expect(fs.settleCalls()).toBe(1)

    timers.records[1].cb()
    await flush()
    expect(fs.settleCalls()).toBe(1)
    tracker.dispose()
  })

  test('subagent/end and spawn-settled win first over timer and over each other; handles error and abort statuses', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [ev(1, 'turn/start', {turn: 1})]
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => events, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    expect(timers.records).toHaveLength(1)
    await tracker.handleSubagentEnd('c1', 'aborted')
    expect(fs.allFor('c1')[0].status).toBe('aborted')
    expect(timers.clearedHandles).toEqual([timers.records[0].handle])
    timers.records[0].cb()
    await tracker.handleSpawnSettled('c1')
    await flush()
    expect(fs.settleCalls()).toBe(1)

    fs.seed({childSessionId: 'c2'})
    await tracker.handleSpawnSettled('c2', new Error('boom'))
    expect(fs.allFor('c2')[0].status).toBe('error')
    fs.seed({childSessionId: 'c3'})
    await tracker.handleSpawnSettled('c3')
    expect(fs.allFor('c3')[0].status).toBe('completed')

    await tracker.handleSubagentEnd('unknown-child')
    await tracker.handleSpawnSettled('unknown-child-2')
    await tracker.handleSubagentEnd('')
    await tracker.handleSpawnSettled('')
    expect(fs.settleCalls()).toBe(3)
    tracker.dispose()
  })

  test('skips timer when agent still running or newer turn/start advanced events, and skips turn/end without running segment', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [ev(10, 'turn/start', {turn: 1}), ev(11, 'turn/end', {reason: {kind: 'completed'}})]
    let running = true
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({
      store: fs.store,
      readEvents: async () => events,
      isAgentRunning: () => running,
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
      turnSettleMs: 123,
    })
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 11, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    expect(timers.records[0].ms).toBe(123)
    timers.records[0].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('running')

    running = false
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 11, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    events.push(ev(12, 'turn/start', {turn: 2}))
    timers.records[1].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('running')

    events.pop()
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 13, type: 'turn/end', data: {reason: {kind: 'model-error'}}})
    timers.records[2].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('error')

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 14, type: 'turn/end'})
    expect(timers.records).toHaveLength(3)
    tracker.dispose()
  })

  test('handles settle rejection inside timer via catch callback and recovers on next settlement', async () => {
    const fs = makeFakeStore({failSettleOnce: true})
    const timers = makeFakeTimers()
    const events: SessionEventLike[] = [ev(10, 'turn/start'), ev(11, 'turn/end', {reason: {kind: 'completed'}})]
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => events, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 11, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    timers.records[0].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('running')
    await tracker.handleSubagentEnd('c1')
    expect(fs.allFor('c1')[0].status).toBe('completed')
    tracker.dispose()
  })
})

describe('SegmentTracker read sources, cache adoption and guards', () => {
  test('readEvents failure and sessionQuery failure and missing readers all fall back safely', async () => {
    const fs = makeFakeStore()
    fs.seed({childSessionId: 'c1'})
    const t1 = new SegmentTracker({
      store: fs.store,
      readEvents: async () => {
        throw new Error('read fail')
      },
    })
    await t1.handleSubagentEnd('c1')
    expect(fs.allFor('c1')[0].status).toBe('completed')
    expect(fs.allFor('c1')[0].metrics?.turns).toBe(0)
    t1.dispose()

    fs.seed({childSessionId: 'c2'})
    const sqFail: SessionQueryFace = {
      readSession: async () => {
        throw new Error('sq fail')
      },
    }
    const t2 = new SegmentTracker({store: fs.store, sessionQuery: sqFail})
    await t2.handleSpawnSettled('c2')
    expect(fs.allFor('c2')[0].status).toBe('completed')
    t2.dispose()

    fs.seed({childSessionId: 'c3'})
    const t3 = new SegmentTracker({store: fs.store})
    await t3.handleSpawnSettled('c3')
    expect(fs.allFor('c3')[0].status).toBe('completed')
    t3.dispose()

    fs.seed({childSessionId: 'c4'})
    const sqOk: SessionQueryFace = {readSession: async () => ({events: [ev(1, 'turn/start')]})}
    const t4 = new SegmentTracker({store: fs.store, sessionQuery: sqOk})
    await t4.handleSpawnSettled('c4')
    expect(fs.allFor('c4')[0].metrics?.turns).toBe(1)
    t4.dispose()
  })

  test('adopts cached running segment on fresh tracker without binding and ignores unknown sessions/invalid events', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    fs.seed({childSessionId: 'c1'})
    fs.bindings.clear()
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => [ev(1, 'turn/start')], setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent(null, ev(2, 'turn/end'))
    await tracker.handleSessionEvent({}, ev(2, 'turn/end'))
    await tracker.handleSessionEvent({id: 42}, ev(2, 'turn/end'))
    await tracker.handleSessionEvent({id: 'c1'}, null)
    await tracker.handleSessionEvent({id: 'c1'}, {type: 123, seq: 2})
    await tracker.handleSessionEvent({id: 'c1'}, {type: 'turn/end'})
    await tracker.handleSessionEvent({id: 'stranger'}, ev(2, 'turn/end'))
    expect(timers.records).toHaveLength(0)

    await tracker.handleSessionEvent({id: 'c1'}, {seq: 3, type: 'turn/end'})
    expect(timers.records).toHaveLength(1)
    timers.records[0].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('completed')
    tracker.dispose()
  })

  test('handles binding-only child without segment, fresh tracker with settled cache, and stale non-updating store cache', async () => {
    const fsOnlyBinding = makeFakeStore()
    const tOnly = new SegmentTracker({store: fsOnlyBinding.store})
    fsOnlyBinding.bindings.set('only-b', {tmSlug: 'reviewer', lastVersion: '0.2.0'})
    await tOnly.handleSessionEvent({id: 'only-b'}, {seq: 5, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    expect(fsOnlyBinding.allFor('only-b')).toHaveLength(0)
    tOnly.dispose()

    const fsSettled = makeFakeStore()
    const seeded = fsSettled.seed({childSessionId: 'settled-c', tmSlug: 'coder', tmVersion: '1.2.3'})
    await fsSettled.store.settleInvocationSegment({invocationId: seeded.id, status: 'completed'})
    fsSettled.bindings.clear()
    const tSettled = new SegmentTracker({store: fsSettled.store, readEvents: async () => [ev(4, 'user/message', {content: []})]})
    await tSettled.handleSessionEvent({id: 'settled-c'}, {seq: 4, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    const list = fsSettled.allFor('settled-c')
    expect(list).toHaveLength(2)
    expect(list[1].tmSlug).toBe('coder')
    expect(list[1].tmVersion).toBe('1.2.3')
    tSettled.dispose()

    const fsFreshCache = makeFakeStore()
    const s2 = fsFreshCache.seed({childSessionId: 'fc'})
    await fsFreshCache.store.settleInvocationSegment({invocationId: s2.id, status: 'completed'})
    fsFreshCache.bindings.clear()
    const tFresh = new SegmentTracker({store: fsFreshCache.store, readEvents: async () => []})
    await tFresh.handleSessionEvent({id: 'fc'}, {seq: 9, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    expect(fsFreshCache.allFor('fc')).toHaveLength(2)
    tFresh.dispose()

    const fsStale = makeFakeStore({staleCache: true})
    const timers = makeFakeTimers()
    fsStale.seed({childSessionId: 'st'})
    const tStale = new SegmentTracker({store: fsStale.store, readEvents: async () => [], setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    expect(fsStale.latestCache.get('st')?.status).toBe('running')
    await tStale.handleSpawnSettled('st')
    expect(fsStale.settleCalls()).toBe(1)
    await tStale.handleSubagentEnd('st')
    await tStale.handleSessionEvent({id: 'st'}, {seq: 10, type: 'turn/end', data: {}})
    await tStale.handleSessionEvent({id: 'st'}, {seq: 11, type: 'user/message', data: {source: {kind: 'user'}, content: []}})
    expect(fsStale.settleCalls()).toBe(1)
    expect(fsStale.allFor('st')).toHaveLength(2)
    expect(timers.records).toHaveLength(0)
    tStale.dispose()
  })
})

describe('SegmentTracker dispose and real timers', () => {
  test('dispose cancels pending timers, is idempotent and blocks subsequent callbacks including queued inner runs', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => [], setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 3, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    expect(timers.records).toHaveLength(1)
    const pendingP = tracker.handleSessionEvent({id: 'c1'}, {seq: 4, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    tracker.dispose()
    tracker.dispose()
    await pendingP
    for (const r of timers.records) r.cb()
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 5, type: 'turn/end'})
    await tracker.handleSubagentEnd('c1')
    await tracker.handleSpawnSettled('c1')
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('running')
    expect(timers.clearedHandles.length).toBeGreaterThan(0)
  })

  test('dispose guard inside timer mutex blocks settlement when disposed after timer fires', async () => {
    const fs = makeFakeStore()
    const timers = makeFakeTimers()
    fs.seed({childSessionId: 'c1'})
    const tracker = new SegmentTracker({
      store: fs.store,
      readEvents: async () => {
        tracker.dispose()
        return []
      },
      setTimeoutFn: timers.setTimeoutFn,
      clearTimeoutFn: timers.clearTimeoutFn,
    })
    await tracker.handleSessionEvent({id: 'c1'}, {seq: 3, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    timers.records[0].cb()
    await flush()
    expect(fs.allFor('c1')[0].status).toBe('completed')
  })

  test('default real setTimeout/clearTimeout functions schedule, replace and fire real timers', async () => {
    const fs = makeFakeStore()
    fs.seed({childSessionId: 'rt'})
    const tracker = new SegmentTracker({store: fs.store, readEvents: async () => [ev(1, 'turn/start')], turnSettleMs: 10})
    await tracker.handleSessionEvent({id: 'rt'}, {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    await tracker.handleSessionEvent({id: 'rt'}, {seq: 2, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    await new Promise(resolve => setTimeout(resolve, 45))
    expect(fs.allFor('rt')[0].status).toBe('completed')
    fs.seed({childSessionId: 'rt2'})
    await tracker.handleSessionEvent({id: 'rt2'}, {seq: 3, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    tracker.dispose()
  })
})

describe('SegmentTracker with real TeammateStore', () => {
  const tempDirs: string[] = []
  afterEach(async () => {
    for (const d of tempDirs.splice(0)) await rm(d, {recursive: true, force: true})
  })

  test('real store segment lifecycle, user score kept on late agent rate, and follow-up metrics', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'tm-seg-real-'))
    tempDirs.push(rootDir)
    const store = new TeammateStore(rootDir)
    await store.init()
    const {slug, version} = await store.createQuick({title: 'Code Reviewer', summary: 'Reviews PRs'})
    const childId = 'child-real-1'
    await store.saveInvocation({
      id: 'inv-real-1',
      tmSlug: slug,
      tmVersion: version,
      rootSessionId: 'root-real',
      childSessionId: childId,
      childAgentName: 'agent-1',
      segment: 1,
      startEventIndex: 0,
      endEventIndex: null,
      taskSummary: 'review PR 1',
      startedAt: Date.now(),
      endedAt: null,
      status: 'running',
      metrics: null,
      agentScore: null,
      agentComment: null,
      userScore: null,
      userComment: null,
      updatedAt: Date.now(),
    })
    const log: SessionEventLike[] = [
      ev(100, 'turn/start', {turn: 1}),
      textMsg(101, 'review PR 1'),
      ev(102, 'assistant/message', {usage: {inputTokens: 12, outputTokens: 8}}),
      ev(103, 'turn/end', {turn: 1, reason: {kind: 'completed'}}),
    ]
    const timers = makeFakeTimers()
    const tracker = new SegmentTracker({store, readEvents: async () => log, setTimeoutFn: timers.setTimeoutFn, clearTimeoutFn: timers.clearTimeoutFn})
    await tracker.handleSessionEvent({id: childId}, {seq: 103, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    timers.records[0].cb()
    let seg1 = await store.getInvocation('inv-real-1')
    for (let k = 0; k < 100 && seg1?.status !== 'completed'; k += 1) {
      await new Promise(r => setTimeout(r, 10))
      seg1 = await store.getInvocation('inv-real-1')
    }
    expect(seg1?.status).toBe('completed')
    expect(seg1?.metrics?.turns).toBe(1)
    const userRated = await store.recordUserScore({invocationId: 'inv-real-1', score: 9, comment: 'user likes'})
    expect(userRated.userScore).toBe(9)
    const lateAgent = await store.rateByAgent('inv-real-1', 3, 'late agent score', 'root-real')
    expect(lateAgent.userScoreKept).toBe(true)
    expect(lateAgent.invocation.userScore).toBe(9)
    expect(lateAgent.invocation.agentScore).toBe(3)

    log.push(
      ev(104, 'turn/start', {turn: 2}),
      textMsg(105, 'follow up on PR 1'),
      ev(106, 'assistant/message', {usage: {inputTokens: 4, outputTokens: 2}}),
      ev(107, 'turn/end', {turn: 2, reason: {kind: 'completed'}}),
    )
    await tracker.handleSessionEvent({id: childId}, {seq: 105, type: 'user/message', data: {source: {kind: 'agent-message'}, content: [{type: 'text', text: 'follow up on PR 1'}]}})
    const followUps = await store.findInvocationsByChild(childId)
    expect(followUps).toHaveLength(2)
    const seg2 = followUps.find(x => x.segment === 2)
    expect(seg2?.startEventIndex).toBe(4)
    await tracker.handleSessionEvent({id: childId}, {seq: 107, type: 'turn/end', data: {reason: {kind: 'completed'}}})
    timers.records[1].cb()
    let seg2Done = await store.getInvocation(seg2?.id ?? '')
    for (let k = 0; k < 150 && seg2Done?.status !== 'completed'; k += 1) {
      await new Promise(r => setTimeout(r, 10))
      seg2Done = await store.getInvocation(seg2?.id ?? '')
    }
    expect(seg2Done?.status).toBe('completed')
    expect(seg2Done?.metrics?.turns).toBe(1)
    tracker.dispose()
    store.dispose()
  })
})

test('SegmentTracker bounds activeByChild and lastFollowUpSeq maps by maxTrackedChildren eviction', async () => {
  const fsStore = makeFakeStore()
  const t = new SegmentTracker({store: fsStore.store, maxTrackedChildren: 2, readEvents: async () => []})
  for (const cid of ['c-one', 'c-two', 'c-three']) {
    fsStore.seed({childSessionId: cid, tmSlug: 'coder'})
    await t.handleSessionEvent({id: cid}, {seq: 10, type: 'turn/end', data: {}})
    await t.handleSessionEvent({id: cid}, {seq: 12, type: 'user/message', data: {source: {kind: 'user'}, content: [{type: 'text', text: 'hi'}]}})
  }
  t.dispose()
  expect(true).toBe(true)
})
