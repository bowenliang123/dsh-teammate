import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import type {SessionEventLike} from '../../src/host/dshTypes'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson} from '../../src/host/fsTree'
import {effectiveScore} from '../../src/host/metrics'
import {KeyedMutex} from '../../src/host/mutex'
import {TeammateStore} from '../../src/host/store'
import {createReadModel, pathsFor, type StoreChangeEvent, type StoreContext} from '../../src/host/storeCore'
import {
  appendSegmentForChild,
  buildSettledInvocation,
  clampTaskLimit,
  createSegmentInvocation,
  finishInvocationRecord,
  listInvocationsFromDisk,
  listTasks,
  loadInvocation,
  matchesInvocationFilter,
  nextSegmentNumber,
  readWithPool,
  recordAgentScore,
  recordUserScore,
  saveInvocation,
  selectLatestSettledByEndedAt,
  selectLatestSettledBySegment,
  settleInvocationRecord,
  startSegmentRecord,
  validateScore,
} from '../../src/host/storeInvocations'
import type {TaskInvocation} from '../../src/shared/types'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) await rm(dir, {recursive: true, force: true})
})

async function makeCtx(opts?: {rand?: () => string; now?: () => number}): Promise<StoreContext & {events: StoreChangeEvent[]}> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-inv-'))
  tempDirs.push(dir)
  const events: StoreChangeEvent[] = []
  let seq = 1000
  let rseq = 0
  return {
    rootDir: dir,
    mutex: new KeyedMutex(),
    emit: ev => {
      events.push(ev)
    },
    readModel: createReadModel(),
    now:
      opts?.now ??
      (() => {
        seq += 10
        return seq
      }),
    rand:
      opts?.rand ??
      (() => {
        rseq += 1
        return `r-${String(rseq)}`
      }),
    events,
  }
}

async function expectCode(input: Promise<unknown> | (() => unknown), code: string): Promise<void> {
  let caught: unknown = null
  try {
    const p = typeof input === 'function' ? input() : input
    await p
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof StoreError, `Expected StoreError ${code}`)
  assert.equal(caught.code, code)
}

const makeInv = (over: Partial<TaskInvocation> = {}): TaskInvocation => ({
  id: 'inv-1',
  tmSlug: 'alpha',
  tmVersion: '0.1.0',
  rootSessionId: 'root-1',
  childSessionId: 'child-1',
  childAgentName: 'agent-a',
  segment: 1,
  startEventIndex: 0,
  endEventIndex: null,
  taskSummary: 'Task summary',
  startedAt: 100,
  endedAt: null,
  status: 'running',
  metrics: null,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 100,
  ...over,
})

describe('storeInvocations persistence, load and filters', () => {
  test('readWithPool preserves order, limits concurrency and propagates errors', async () => {
    expect(await readWithPool([], 4, async x => x)).toEqual([])
    let active = 0
    let peak = 0
    const out = await readWithPool([5, 1, 9, 3, 7, 2, 8, 4], 3, async n => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 5))
      active -= 1
      return n * 10
    })
    expect(out).toEqual([50, 10, 90, 30, 70, 20, 80, 40])
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
    await assert.rejects(
      () =>
        readWithPool([1, 2], 2, async n => {
          if (n === 2) throw new Error('pool boom')
          return n
        }),
      /pool boom/,
    )
  })

  test('validateScore and matchesInvocationFilter branches', () => {
    validateScore(1)
    validateScore(10)
    validateScore(7)
    validateScore(8.5)
    for (const bad of [0, 11, -2, 0.5, 10.5, Number.NaN, Infinity])
      assert.throws(() => {
        validateScore(bad)
      }, StoreError)
    const inv = makeInv({tmSlug: 'alpha', rootSessionId: 'r1', childSessionId: 'c1'})
    expect(matchesInvocationFilter(inv, undefined)).toBe(true)
    expect(matchesInvocationFilter(inv, {tmSlug: 'alpha', rootSessionId: 'r1', childSessionId: 'c1'})).toBe(true)
    expect(matchesInvocationFilter(inv, {tmSlug: 'beta'})).toBe(false)
    expect(matchesInvocationFilter(inv, {rootSessionId: 'other'})).toBe(false)
    expect(matchesInvocationFilter(inv, {childSessionId: 'other'})).toBe(false)
    expect(matchesInvocationFilter(makeInv({childSessionId: null}), {childSessionId: 'c1'})).toBe(false)
    expect(matchesInvocationFilter(inv, {rootSessionId: 'r1'})).toBe(true)
  })

  test('saveInvocation persists atomically, updates read model maps and loadInvocation finds cached/uncached/missing', async () => {
    const ctx = await makeCtx()
    const p = pathsFor(ctx)
    const saved = makeInv({id: 'inv-a', status: 'completed', endedAt: 500})
    await saveInvocation(ctx, saved)
    expect(ctx.events.at(-1)).toEqual({topics: ['tasks', 'teammates'], id: 'alpha'})
    expect(ctx.readModel.invocationSlugs.get('inv-a')).toBe('alpha')
    expect(ctx.readModel.childMap.get('child-1')).toEqual({tmSlug: 'alpha', lastVersion: '0.1.0'})
    expect(ctx.readModel.latestSegmentByChild.get('child-1')?.id).toBe('inv-a')
    expect(ctx.readModel.unratedSettled.get('root-1')?.map(x => x.id)).toEqual(['inv-a'])
    const cached = await loadInvocation(ctx, 'inv-a')
    expect(cached?.id).toBe('inv-a')
    const onDisk = makeInv({id: 'uncached-id', tmSlug: 'beta'})
    await atomicWriteJson(p.invocationFile('beta', 'uncached-id'), onDisk)
    await mkdir(join(p.invocationsRoot, 'Bad Dir'), {recursive: true})
    expect((await loadInvocation(ctx, 'uncached-id'))?.tmSlug).toBe('beta')
    ctx.readModel.invocationSlugs.set('uncached-id', 'alpha')
    expect((await loadInvocation(ctx, 'uncached-id'))?.tmSlug).toBe('beta')
    const badCached = makeInv({id: 'bad-cached-id', tmSlug: 'beta'})
    await atomicWriteJson(p.invocationFile('beta', 'bad-cached-id'), badCached)
    await atomicWriteJson(p.invocationFile('alpha', 'bad-cached-id'), {broken: true})
    ctx.readModel.invocationSlugs.set('bad-cached-id', 'alpha')
    expect((await loadInvocation(ctx, 'bad-cached-id'))?.tmSlug).toBe('beta')
    await atomicWriteJson(p.invocationFile('alpha', 'corrupt-only'), {broken: true})
    ctx.readModel.invocationSlugs.set('corrupt-only', 'alpha')
    expect(await loadInvocation(ctx, 'corrupt-only')).toBe(null)
    expect(await loadInvocation(ctx, 'never-exists')).toBe(null)
    await expectCode(() => loadInvocation(ctx, '../x'), 'tm/invalid-request')
    await expectCode(() => saveInvocation(ctx, makeInv({tmSlug: 'BAD'})), 'tm/invalid-request')
  })

  test('listInvocationsFromDisk filters by tmSlug, root and child and skips invalid files', async () => {
    const ctx = await makeCtx()
    expect(await listInvocationsFromDisk(ctx)).toEqual([])
    expect(await listInvocationsFromDisk(ctx, {tmSlug: 'alpha'})).toEqual([])
    await saveInvocation(ctx, makeInv({id: 'i1', tmSlug: 'alpha', rootSessionId: 'r1', childSessionId: 'c1'}))
    await saveInvocation(ctx, makeInv({id: 'i2', tmSlug: 'alpha', rootSessionId: 'r2', childSessionId: null}))
    await saveInvocation(ctx, makeInv({id: 'i3', tmSlug: 'beta', rootSessionId: 'r1', childSessionId: 'c3'}))
    const p = pathsFor(ctx)
    await atomicWriteJson(join(p.invocationsRoot, 'alpha', 'broken.json'), {nope: 1})
    expect((await listInvocationsFromDisk(ctx)).map(i => i.id).sort()).toEqual(['i1', 'i2', 'i3'])
    expect((await listInvocationsFromDisk(ctx, {tmSlug: 'alpha'})).map(i => i.id).sort()).toEqual(['i1', 'i2'])
    expect((await listInvocationsFromDisk(ctx, {rootSessionId: 'r1'})).map(i => i.id).sort()).toEqual(['i1', 'i3'])
    expect((await listInvocationsFromDisk(ctx, {childSessionId: 'c1'})).map(i => i.id)).toEqual(['i1'])
    expect((await listInvocationsFromDisk(ctx, {tmSlug: 'alpha', rootSessionId: 'r1', childSessionId: 'c1'})).map(i => i.id)).toEqual(['i1'])
    expect(await listInvocationsFromDisk(ctx, {tmSlug: 'empty-slug'})).toEqual([])
    await expectCode(() => listInvocationsFromDisk(ctx, {tmSlug: 'BAD SLUG'}), 'tm/invalid-request')
  })
})

describe('storeInvocations scoring and listTasks', () => {
  test('agent and user score precedence, ownership checks and score validation', async () => {
    const ctx = await makeCtx()
    await saveInvocation(ctx, makeInv({id: 'sc-1', status: 'completed', endedAt: 300}))
    const a1 = await recordAgentScore(ctx, {invocationId: 'sc-1', score: 8, comment: 'good work', rootSessionId: 'root-1'})
    expect(a1.userScoreKept).toBe(false)
    expect(a1.invocation.agentScore).toBe(8)
    expect(a1.invocation.agentComment).toBe('good work')
    expect(a1.invocation.userScore).toBe(null)
    expect(a1.invocation.effectiveScore).toBe(8)
    expect(effectiveScore(a1.invocation)).toBe(8)
    expect(ctx.readModel.unratedSettled.get('root-1') ?? []).toEqual([])
    const u1 = await recordUserScore(ctx, {invocationId: 'sc-1', score: 4, comment: 'user disagrees'})
    expect(u1.userScore).toBe(4)
    expect(u1.userComment).toBe('user disagrees')
    expect(u1.agentScore).toBe(8)
    expect(u1.effectiveScore).toBe(4)
    const a2 = await recordAgentScore(ctx, {invocationId: 'sc-1', score: 10, rootSessionId: 'root-1'})
    expect(a2.userScoreKept).toBe(true)
    expect(a2.invocation.userScore).toBe(4)
    expect(a2.invocation.userComment).toBe('user disagrees')
    expect(a2.invocation.agentScore).toBe(10)
    expect(a2.invocation.agentComment).toBe(null)
    expect(a2.invocation.effectiveScore).toBe(4)
    const u2 = await recordUserScore(ctx, {invocationId: 'sc-1', score: 9})
    expect(u2.userComment).toBe(null)
    expect(u2.effectiveScore).toBe(9)
    const disk = await loadInvocation(ctx, 'sc-1')
    expect(disk?.userScore).toBe(9)
    expect(disk?.agentScore).toBe(10)
    await expectCode(() => recordAgentScore(ctx, {invocationId: 'sc-1', score: 7, rootSessionId: 'wrong-root'}), 'tm/invalid-request')
    await expectCode(() => recordAgentScore(ctx, {invocationId: 'missing-inv', score: 7}), 'tm/not-found')
    await expectCode(() => recordUserScore(ctx, {invocationId: 'missing-inv', score: 7}), 'tm/not-found')
    await expectCode(() => recordAgentScore(ctx, {invocationId: 'sc-1', score: 0}), 'tm/invalid-request')
    await expectCode(() => recordUserScore(ctx, {invocationId: 'sc-1', score: 11}), 'tm/invalid-request')
    await expectCode(() => recordUserScore(ctx, {invocationId: '../bad', score: 5}), 'tm/invalid-request')
    expect((await loadInvocation(ctx, 'sc-1'))?.userScore).toBe(9)
  })

  test('listTasks full-scope stats, versions not shrinking, cursor and limit', async () => {
    const ctx = await makeCtx()
    for (let i = 1; i <= 15; i += 1) {
      await saveInvocation(ctx, makeInv({id: `v1-${String(i).padStart(2, '0')}`, tmVersion: '0.1.0', userScore: i % 2 === 0 ? null : 6, startedAt: i * 10}))
    }
    await saveInvocation(ctx, makeInv({id: 'v2-a', tmVersion: '0.2.0', userScore: 10, startedAt: 500}))
    await saveInvocation(ctx, makeInv({id: 'v2-b', tmVersion: '0.2.0', userScore: 8, startedAt: 500}))
    await saveInvocation(ctx, makeInv({id: 'v10-a', tmVersion: '0.10.0', agentScore: 4, startedAt: 600}))
    await saveInvocation(ctx, makeInv({id: 'other-tm', tmSlug: 'beta', tmVersion: '9.9.9', userScore: 1, startedAt: 700}))
    const all = await listTasks(ctx, {tmSlug: 'alpha'})
    expect(all.total).toBe(18)
    expect(all.items.length).toBe(18)
    expect(all.stats.taskCount).toBe(18)
    expect(all.stats.versions).toEqual(['0.1.0', '0.2.0', '0.10.0'])
    const v2 = await listTasks(ctx, {tmSlug: 'alpha', version: '0.2.0', limit: 1})
    expect(v2.items.length).toBe(1)
    expect(v2.total).toBe(2)
    expect(v2.stats.taskCount).toBe(2)
    expect(v2.stats.ratedCount).toBe(2)
    expect(v2.stats.avg).toBe(9)
    expect(v2.stats.versions).toEqual(['0.1.0', '0.2.0', '0.10.0'])
    const cur = await listTasks(ctx, {tmSlug: 'alpha', beforeStartedAt: 50, limit: 100})
    expect(cur.items.length).toBe(4)
    expect(cur.items.every(i => i.startedAt < 50)).toBe(true)
    expect(cur.total).toBe(18)
    expect(cur.stats.taskCount).toBe(18)
    const noFilter = await listTasks(ctx, {})
    expect(noFilter.total).toBe(19)
    const empty = await listTasks(ctx, {tmSlug: 'empty-none'})
    expect(empty.items).toEqual([])
    expect(empty.total).toBe(0)
    expect(empty.stats.avg).toBe(null)
    expect(empty.stats.versions).toEqual([])
    expect(clampTaskLimit(undefined)).toBe(30)
    expect(clampTaskLimit(0)).toBe(1)
    expect(clampTaskLimit(-5)).toBe(1)
    expect(clampTaskLimit(2.9)).toBe(2)
    expect(clampTaskLimit(500)).toBe(100)
    expect((await listTasks(ctx, {tmSlug: 'alpha', limit: 0})).items.length).toBe(1)
  })
})

describe('storeInvocations segment lifecycle helpers', () => {
  test('createSegmentInvocation, startSegmentRecord, appendSegmentForChild and nextSegmentNumber', async () => {
    expect(nextSegmentNumber([])).toBe(1)
    expect(nextSegmentNumber([makeInv({segment: 1}), makeInv({segment: 3}), makeInv({segment: 2})])).toBe(4)
    const longText = 'x'.repeat(260)
    const created = createSegmentInvocation(1234, {id: 's-1', tmSlug: 'alpha', tmVersion: '0.1.0', rootSessionId: 'r1', childSessionId: 'c1', taskSummary: longText})
    expect(created.segment).toBe(1)
    expect(created.startEventIndex).toBe(0)
    expect(created.taskSummary.length).toBe(200)
    expect(created.status).toBe('running')
    expect(created.startSeq).toBe(undefined)
    const createdFull = createSegmentInvocation(1234, {
      id: 's-2',
      tmSlug: 'alpha',
      tmVersion: '0.2.0',
      rootSessionId: 'r1',
      childSessionId: null,
      childAgentName: 'kid',
      segment: 4,
      startEventIndex: null,
      taskSummary: 'short',
      startSeq: 10,
      parentSessionId: 'parent-1',
    })
    expect(createdFull.segment).toBe(4)
    expect(createdFull.startEventIndex).toBe(0)
    expect(createdFull.startSeq).toBe(10)
    expect(createdFull.parentSessionId).toBe('parent-1')
    const ctx = await makeCtx()
    const s1 = await startSegmentRecord(ctx, {
      id: 'seg-fixed',
      tmSlug: 'alpha',
      tmVersion: '0.1.0',
      rootSessionId: 'r1',
      childSessionId: 'c-9',
      childAgentName: 'named-kid',
      taskSummary: 'first task',
      startSeq: 1,
    })
    expect(s1.segment).toBe(1)
    expect((await loadInvocation(ctx, 'seg-fixed'))?.taskSummary).toBe('first task')
    const app1 = await appendSegmentForChild(ctx, {tmSlug: 'alpha', tmVersion: '0.2.0', rootSessionId: 'r1', childSessionId: 'brand-new-child', taskSummary: 'fresh'})
    expect(app1.segment).toBe(1)
    expect(app1.childAgentName).toBe(null)
    const app2 = await appendSegmentForChild(ctx, {tmSlug: 'alpha', tmVersion: '0.2.0', rootSessionId: 'r1', childSessionId: 'c-9', taskSummary: 'followup'})
    expect(app2.segment).toBe(2)
    expect(app2.childAgentName).toBe('named-kid')
    expect(app2.tmVersion).toBe('0.2.0')
    const app3 = await appendSegmentForChild(ctx, {
      tmSlug: 'alpha',
      tmVersion: '0.2.0',
      rootSessionId: 'r1',
      childSessionId: 'c-9',
      segment: 7,
      id: 'explicit-seg-id',
      childAgentName: 'override-kid',
      startEventIndex: 12,
      taskSummary: 'explicit',
    })
    expect(app3.id).toBe('explicit-seg-id')
    expect(app3.segment).toBe(7)
    expect(app3.childAgentName).toBe('override-kid')
    expect(app3.startEventIndex).toBe(12)
    const fixedCtx = await makeCtx({rand: () => '!!!'})
    const c1 = await appendSegmentForChild(fixedCtx, {tmSlug: 'alpha', tmVersion: '0.1.0', rootSessionId: 'r', childSessionId: 'cc', taskSummary: 'a'})
    const c2 = await appendSegmentForChild(fixedCtx, {tmSlug: 'alpha', tmVersion: '0.1.0', rootSessionId: 'r', childSessionId: 'cc', taskSummary: 'b'})
    expect(c1.id).toBe('inv-seg')
    expect(c2.id).toBe('inv-seg-2')
    expect(c2.segment).toBe(2)
  })

  test('settleInvocationRecord, buildSettledInvocation and finishInvocationRecord idempotence and metrics', async () => {
    const ctx = await makeCtx({now: () => 5000})
    const events: SessionEventLike[] = [
      {type: 'turn/start', seq: 1, time: 1, data: {turn: 1}},
      {type: 'user/message', seq: 2, time: 2, data: {source: {kind: 'user'}, content: [{type: 'text', text: 'hi'}]}},
      {type: 'turn/start', seq: 3, time: 3, data: {turn: 2}},
      {type: 'assistant/message', seq: 4, time: 4, data: {message: {content: [{type: 'text', text: 'reply'}]}, usage: {inputTokens: 20, outputTokens: 8}}},
      {type: 'tool/call', seq: 5, time: 5, data: {name: 'read', arguments: '{}'}},
    ]
    const running = makeInv({id: 'run-1', startEventIndex: 2, startedAt: 4500, status: 'running'})
    await saveInvocation(ctx, running)
    const eventsBeforeSettle = ctx.events.length
    const settled = await settleInvocationRecord(ctx, {invocationId: 'run-1', events, endedAt: 4900})
    expect(settled.status).toBe('completed')
    expect(settled.endedAt).toBe(4900)
    expect(settled.endEventIndex).toBe(events.length)
    expect(settled.metrics?.turns).toBe(1)
    expect(settled.metrics?.llmCalls).toBe(1)
    expect(settled.metrics?.inputTokens).toBe(20)
    expect(settled.metrics?.toolCalls).toBe(1)
    expect(ctx.events.length).toBe(eventsBeforeSettle + 1)
    expect(ctx.readModel.unratedSettled.get('root-1')?.map(i => i.id)).toEqual(['run-1'])
    const again = await settleInvocationRecord(ctx, {invocationId: 'run-1', events, endedAt: 9999})
    expect(again.endedAt).toBe(4900)
    expect(again.updatedAt).toBe(settled.updatedAt)
    expect(ctx.events.length).toBe(eventsBeforeSettle + 1)
    await expectCode(() => settleInvocationRecord(ctx, {invocationId: 'absent-seg'}), 'tm/not-found')
    await expectCode(() => settleInvocationRecord(ctx, {invocationId: '../bad'}), 'tm/invalid-request')
    const builtPlain = buildSettledInvocation(makeInv({status: 'running', metrics: null, startEventIndex: null}), {endEventIndex: 7, status: 'aborted'}, 7777)
    expect(builtPlain.status).toBe('aborted')
    expect(builtPlain.endedAt).toBe(7777)
    expect(builtPlain.endEventIndex).toBe(7)
    expect(builtPlain.metrics).toBe(null)
    const evList: SessionEventLike[] = [{type: 'turn/start', seq: 1, time: 1, data: {turn: 1}}]
    await saveInvocation(ctx, makeInv({id: 'run-2', status: 'running'}))
    await saveInvocation(ctx, makeInv({id: 'run-3', status: 'running'}))
    await saveInvocation(ctx, makeInv({id: 'run-4', status: 'running'}))
    const f1 = await finishInvocationRecord(ctx, {invocationId: 'run-2', events: evList, reasonKind: 'aborted'})
    expect(f1.status).toBe('aborted')
    expect(f1.metrics?.turns).toBe(1)
    const f2 = await finishInvocationRecord(ctx, {invocationId: 'run-3', reasonKind: 'completed', endEventIndex: 3})
    expect(f2.status).toBe('completed')
    expect(f2.endEventIndex).toBe(3)
    const f3 = await finishInvocationRecord(ctx, {invocationId: 'run-4', reasonKind: 'error-custom'})
    expect(f3.status).toBe('error')
    expect(f3.endEventIndex).toBe(null)
    await saveInvocation(ctx, makeInv({id: 'run-5', status: 'running'}))
    expect((await finishInvocationRecord(ctx, {invocationId: 'run-5'})).status).toBe('error')
  })

  test('selectLatestSettledBySegment and selectLatestSettledByEndedAt selection and sort ties', () => {
    const list: TaskInvocation[] = [
      makeInv({id: 'r-running', segment: 9, status: 'running', startedAt: 999, endedAt: 999}),
      makeInv({id: 'other-child', childSessionId: 'other', segment: 8, status: 'completed', startedAt: 888}),
      makeInv({id: 's1', segment: 1, status: 'completed', startedAt: 100, endedAt: 500}),
      makeInv({id: 's2a', segment: 2, status: 'completed', startedAt: 200, endedAt: 300}),
      makeInv({id: 's2b', segment: 2, status: 'completed', startedAt: 250, endedAt: 300}),
    ]
    expect(selectLatestSettledBySegment(list, 'child-1')?.id).toBe('s2b')
    expect(selectLatestSettledByEndedAt(list, 'child-1')?.id).toBe('s1')
    expect(selectLatestSettledBySegment([], 'child-1')).toBe(null)
    expect(selectLatestSettledByEndedAt([makeInv({status: 'running'})], 'child-1')).toBe(null)
    const tieSeg = [makeInv({id: 't2', segment: 2, endedAt: 400, startedAt: 10, status: 'completed'}), makeInv({id: 't3', segment: 3, endedAt: 400, startedAt: 5, status: 'completed'})]
    expect(selectLatestSettledByEndedAt(tieSeg, 'child-1')?.id).toBe('t3')
    expect(selectLatestSettledByEndedAt(list, 'child-1') !== null).toBe(true)
    const tieSegComp = [
      makeInv({id: 'a2', segment: 2, startedAt: 300, status: 'completed'}),
      makeInv({id: 'b3', segment: 3, startedAt: 200, status: 'completed'}),
      makeInv({id: 'c2', segment: 2, startedAt: 250, status: 'completed'}),
    ]
    expect(selectLatestSettledBySegment(tieSegComp, 'child-1')?.id).toBe('b3')
  })
})

describe('TeammateStore invocation, scoring, task and segment delegate methods', () => {
  test('store delegates for invocations, scoring, listTasks and segment lifecycle all work', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tm-store-inv-'))
    tempDirs.push(root)
    const store = new TeammateStore(root)
    await store.init()
    await store.saveInvocation(makeInv({id: 'sv-1', tmSlug: 'alpha', rootSessionId: 'root-a', childSessionId: 'ch-a', segment: 1, startedAt: 100, status: 'completed', endedAt: 500}))
    await store.saveInvocation(makeInv({id: 'sv-2', tmSlug: 'alpha', rootSessionId: 'root-a', childSessionId: 'ch-a', segment: 2, startedAt: 400, status: 'completed', endedAt: 450}))
    expect((await store.getInvocation('sv-1'))?.id).toBe('sv-1')
    expect(await store.getInvocation('missing-store-inv')).toBe(null)
    expect((await store.listInvocationsFromDisk({tmSlug: 'alpha'})).length).toBe(2)
    expect((await store.listInvocationsFromDisk()).length).toBe(2)
    expect((await store.findInvocationsByRoot('root-a')).length).toBe(2)
    expect((await store.findInvocationsByChild('ch-a')).length).toBe(2)
    expect((await store.findLatestSettledForChild('ch-a'))?.id).toBe('sv-2')
    expect((await store.findLatestRateableForChild('ch-a'))?.id).toBe('sv-1')
    await store.saveInvocation(makeInv({id: 'sv-3', tmSlug: 'alpha', rootSessionId: 'root-a', childSessionId: 'ch-a', segment: 3, startedAt: 600, status: 'running'}))
    const upd = makeInv({id: 'sv-3', tmSlug: 'alpha', rootSessionId: 'root-a', childSessionId: 'ch-a', segment: 3, startedAt: 600, taskSummary: 'updated summary', status: 'running'})
    await store.updateInvocation(upd)
    expect((await store.getInvocation('sv-3'))?.taskSummary).toBe('updated summary')
    const rs = await store.recordUserScore({invocationId: 'sv-1', score: 7, comment: 'nice'})
    expect(rs.userScore).toBe(7)
    const ag = await store.recordAgentScore({invocationId: 'sv-1', score: 9, rootSessionId: 'root-a'})
    expect(ag.userScoreKept).toBe(true)
    const rb = await store.rateByAgent('sv-1', 8, 'agent note', 'root-a')
    expect(rb.invocation.agentScore).toBe(8)
    expect(rb.invocation.userScore).toBe(7)
    const rated = await store.rateTask({invocationId: 'sv-2', score: 6, comment: 'user rate'})
    expect(rated.invocation.userScore).toBe(6)
    const tl = await store.listTasks({tmSlug: 'alpha', limit: 2})
    expect(tl.items.length).toBe(2)
    expect(tl.stats.taskCount).toBe(3)
    expect(tl.stats.versions).toEqual(['0.1.0'])
    const started = await store.startInvocationSegment({
      id: 'st-seg-1',
      tmSlug: 'beta',
      tmVersion: '0.1.0',
      rootSessionId: 'r-beta',
      childSessionId: 'ch-beta',
      childAgentName: 'beta-agent',
      taskSummary: 'segment one',
      startEventIndex: 0,
    })
    expect(started.status).toBe('running')
    expect(started.segment).toBe(1)
    const appended = await store.appendChildSegment({tmSlug: 'beta', tmVersion: '0.1.0', rootSessionId: 'r-beta', childSessionId: 'ch-beta', taskSummary: 'segment two'})
    expect(appended.segment).toBe(2)
    expect(appended.childAgentName).toBe('beta-agent')
    const settledSeg = await store.settleInvocationSegment({invocationId: started.id, status: 'completed', endedAt: Date.now()})
    expect(settledSeg.status).toBe('completed')
    const finishedSeg = await store.finishInvocationSegment({invocationId: appended.id, reasonKind: 'completed'})
    expect(finishedSeg.status).toBe('completed')
    expect(await store.findLatestSettledForChild('nobody-child')).toBe(null)
    expect(await store.findLatestRateableForChild('nobody-child')).toBe(null)
  })
})
test('listTasks beforeStartedAt and beforeId cursor paginates tied timestamps without skipping', async () => {
  const ctx = await makeCtx()
  for (const id of ['inv-a', 'inv-b', 'inv-c']) await saveInvocation(ctx, makeInv({id, tmSlug: 'alpha', startedAt: 2000, tmVersion: '0.1.0'}))
  await saveInvocation(ctx, makeInv({id: 'inv-old', tmSlug: 'alpha', startedAt: 1000, tmVersion: '0.1.0'}))
  const page1 = await listTasks(ctx, {tmSlug: 'alpha', limit: 2})
  expect(page1.items.map(i => i.id)).toEqual(['inv-c', 'inv-b'])
  const last1 = page1.items.at(1)
  if (last1 === undefined) throw new Error('expected item')
  const page2 = await listTasks(ctx, {tmSlug: 'alpha', limit: 2, beforeStartedAt: last1.startedAt, beforeId: last1.id})
  expect(page2.items.map(i => i.id)).toEqual(['inv-a', 'inv-old'])
  expect(page2.total).toBe(4)
  const legacy = await listTasks(ctx, {tmSlug: 'alpha', limit: 5, beforeStartedAt: 2000})
  expect(legacy.items.map(i => i.id)).toEqual(['inv-old'])
})
