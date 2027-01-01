import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import type {AgentLike, ToolRunContextLike} from '../../src/host/dshTypes'
import {StoreError} from '../../src/host/errors'
import {TeammateStore} from '../../src/host/store'
import type {DraftWriteSummary} from '../../src/host/storeDrafts'
import {
  deleteDraftTool,
  listDraftTool,
  rateTeammate,
  readDraftTool,
  runTeammate,
  writeDraftTool,
  type SpawnRequest,
  type ToolDeps,
  type ToolExecutorDeps,
  type ToolStoreFace,
} from '../../src/host/toolExec'
import {LIMITS} from '../../src/shared/constants'
import type {ChangeItemDto, DraftDetailDto, DraftMeta, SessionBinding, TaskInvocation, TeammateSummary} from '../../src/shared/types'

type ContextChangeItem = Extract<ChangeItemDto, {kind: 'context'}>

interface FakeHandle {
  childId: string
  name: string
  result: Promise<{stopReason?: string}>
}

function makeAgent(id: string): AgentLike {
  return {id, session: {id}, ctx: {}}
}

function makeExec(agentId: string | null = 'root-1'): ToolRunContextLike {
  const signal = new AbortController().signal
  return agentId === null ? {signal} : {agent: makeAgent(agentId), signal}
}

function makeBinding(partial: Partial<SessionBinding> = {}): SessionBinding {
  return {sessionId: 'root-1', tmSlug: 'alpha', kind: 'training', purpose: 'train', title: 'Train session', activeDraftId: 'draft-1', acceptedVersions: [], createdAt: 1, lastActivityAt: 2, ...partial}
}

function makeSummary(slug: string, partial: Partial<TeammateSummary> = {}): TeammateSummary {
  return {
    slug,
    title: `Title of ${slug}`,
    summary: 'Summary',
    hue: 'mist',
    version: '0.1.0',
    tags: [],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: null,
    ratedCount: 0,
    taskCount: 0,
    updatedAt: 1,
    ...partial,
  }
}

function makeInv(partial: Partial<TaskInvocation> = {}): TaskInvocation {
  return {
    id: 'inv-1',
    tmSlug: 'alpha',
    tmVersion: '0.1.0',
    rootSessionId: 'root-1',
    childSessionId: 'child-1',
    childAgentName: 'agent-1',
    segment: 1,
    startEventIndex: 0,
    endEventIndex: 5,
    taskSummary: 'Task summary',
    startedAt: 10,
    endedAt: 50,
    status: 'completed',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: 50,
    ...partial,
  }
}

function makeWriteSummary(partial: Partial<DraftWriteSummary> = {}): DraftWriteSummary {
  return {draftId: 'draft-1', title: 'Style pass', tmSlug: 'alpha', changedLabels: ['Context style'], itemCount: 1, added: 3, removed: 1, paths: ['context/style.md'], ...partial}
}

function makeContextItem(partial: Partial<ContextChangeItem> = {}): ContextChangeItem {
  return {
    changeKey: 'ctx:style',
    kind: 'context',
    op: 'modify',
    title: 'Context style',
    subPath: 'context/style.md',
    stats: {added: 2, removed: 1},
    overlap: false,
    baseText: 'old',
    currentText: 'new',
    lines: [],
    blockSlug: 'style',
    order: 10,
    ...partial,
  }
}

function makeDraftMeta(partial: Partial<DraftMeta> = {}): DraftMeta {
  return {
    id: 'draft-1',
    kind: 'train',
    tmSlug: 'alpha',
    title: 'Style pass',
    sourceSessionId: 'root-1',
    sourceSessionTitle: 'Train session',
    baseVersion: '0.1.0',
    createdAt: 10,
    updatedAt: 20,
    ...partial,
  }
}

function makeDraftDetail(items: DraftDetailDto['items']): DraftDetailDto {
  return {
    meta: makeDraftMeta(),
    currentVersion: '0.1.0',
    memberTitle: 'Alpha',
    memberHue: 'mist',
    items,
    fileDiffs: [],
    stats: {itemCount: items.length, added: 2, removed: 1, overlapCount: 0},
    suggestedVersion: '0.2.0',
  }
}

function deferred<T>() {
  let resolveInner: (value: T) => void = () => {
    throw new Error('not initialized')
  }
  let rejectInner: (reason?: unknown) => void = () => {
    throw new Error('not initialized')
  }
  const promise = new Promise<T>((res, rej) => {
    resolveInner = res
    rejectInner = rej
  })
  return {
    promise,
    resolve: (value: T) => {
      resolveInner(value)
    },
    reject: (reason: unknown) => {
      rejectInner(reason)
    },
  }
}

const flush = (): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

interface HarnessOptions {
  store?: Partial<ToolStoreFace>
  spawnImpl?: (req: SpawnRequest) => Promise<FakeHandle>
  deps?: Partial<ToolDeps>
  bindings?: Map<string, SessionBinding>
  modes?: Map<string, string>
  activeSlugs?: string[]
  summaries?: Map<string, TeammateSummary>
  unrated?: TaskInvocation[]
}

function makeHarness(opts: HarnessOptions = {}) {
  const active = new Set(opts.activeSlugs ?? ['alpha'])
  const bindings = opts.bindings ?? new Map<string, SessionBinding>()
  const modes = opts.modes ?? new Map<string, string>()
  const summaries = opts.summaries ?? new Map<string, TeammateSummary>([['alpha', makeSummary('alpha')]])
  const invMap = new Map<string, TaskInvocation>()
  const savedSequence: TaskInvocation[] = []
  const spawnedReqs: SpawnRequest[] = []
  const spawnedCbs: Array<[string, AbortController, string, string]> = []
  const settledCbs: Array<[string, unknown]> = []
  const rateCalls: Array<[string, number, string | undefined, string]> = []
  const writeCalls: Array<[string, string, string, string | undefined, string | undefined]> = []
  const deleteCalls: Array<[string, string, string | undefined]> = []
  const listCalls: string[] = []
  const readCalls: Array<[string, string]> = []
  const findRootCalls: string[] = []
  const deferredResult = deferred<{stopReason?: string}>()
  const versions = new Map<string, string>([['alpha', '0.1.0']])
  let draftDetail: DraftDetailDto | null = makeDraftDetail([makeContextItem()])
  let readResult = {path: 'context/style.md', content: 'Draft target content'}
  let writeSummary = makeWriteSummary()
  let deleteSummary = makeWriteSummary({changedLabels: [], itemCount: 0, paths: []})

  const store: ToolStoreFace = {
    hasActiveTeammate: slug => active.has(slug),
    getSessionBindingCached: sid => bindings.get(sid) ?? null,
    getSessionModeCached: sid => modes.get(sid) ?? 'auto',
    getTeammateSummaryCached: slug => summaries.get(slug) ?? null,
    getUnratedSettledForRoot: rid => (opts.unrated ?? []).filter(inv => inv.rootSessionId === rid),
    getActiveVersion: slug => {
      const v = versions.get(slug)
      return v === undefined ? Promise.reject(new StoreError('tm/not-found', `No active version for ${slug}`)) : Promise.resolve(v)
    },
    saveInvocation: inv => {
      invMap.set(inv.id, inv)
      savedSequence.push(inv)
      return Promise.resolve()
    },
    getInvocation: id => Promise.resolve(invMap.get(id) ?? null),
    rateByAgent: (invocationId, score, comment, rootSessionId) => {
      rateCalls.push([invocationId, score, comment, rootSessionId])
      const cur = invMap.get(invocationId)
      if (cur === undefined) return Promise.reject(new StoreError('tm/not-found', `Missing ${invocationId}`))
      const next: TaskInvocation = {...cur, agentScore: score, agentComment: comment ?? null, updatedAt: cur.updatedAt + 1}
      invMap.set(invocationId, next)
      return Promise.resolve({invocation: next, userScoreKept: cur.userScore !== null})
    },
    findInvocationsByRoot: rid => {
      findRootCalls.push(rid)
      return Promise.resolve([...invMap.values()].filter(inv => inv.rootSessionId === rid))
    },
    writeDraftForSession: (sessionId, path, content, reason, draftTitle) => {
      writeCalls.push([sessionId, path, content, reason, draftTitle])
      return Promise.resolve(writeSummary)
    },
    deleteDraftForSession: (sessionId, path, reason) => {
      deleteCalls.push([sessionId, path, reason])
      return Promise.resolve(deleteSummary)
    },
    listActiveDraftForSession: sessionId => {
      listCalls.push(sessionId)
      return Promise.resolve(draftDetail)
    },
    readDraftPathForSession: (sessionId, relPath) => {
      readCalls.push([sessionId, relPath])
      return Promise.resolve(readResult)
    },
  }

  const defaultSpawn = (req: SpawnRequest): Promise<FakeHandle> => {
    spawnedReqs.push(req)
    return Promise.resolve({childId: req.childId, name: 'agent-spawned', result: deferredResult.promise})
  }

  const deps: ToolDeps = {
    store: {...store, ...opts.store},
    spawnChild: opts.spawnImpl ?? defaultSpawn,
    onSpawned: (childId, controller, tmSlug, version) => {
      spawnedCbs.push([childId, controller, tmSlug, version])
    },
    onSpawnSettled: (childId, error) => {
      settledCbs.push([childId, error])
    },
    rateSettleWaitMs: 30,
    ratePollMs: 5,
    ...opts.deps,
  }

  return {
    deps,
    store: deps.store,
    bindings,
    modes,
    active,
    summaries,
    versions,
    invMap,
    savedSequence,
    spawnedReqs,
    spawnedCbs,
    settledCbs,
    rateCalls,
    writeCalls,
    deleteCalls,
    listCalls,
    readCalls,
    findRootCalls,
    deferredResult,
    setDraftDetail: (d: DraftDetailDto | null) => {
      draftDetail = d
    },
    setReadResult: (r: {path: string; content: string}) => {
      readResult = r
    },
    setWriteSummary: (s: DraftWriteSummary) => {
      writeSummary = s
    },
    setDeleteSummary: (s: DraftWriteSummary) => {
      deleteSummary = s
    },
    seedInv: (inv: TaskInvocation) => {
      invMap.set(inv.id, inv)
    },
  }
}

describe('runTeammate', () => {
  test('rejects invalid args, unknown fields, and missing agent', async () => {
    const h = makeHarness()
    const typed: ToolExecutorDeps = h.deps
    expect(typed.store).toBe(h.store)
    await expect(runTeammate(null, makeExec(), h.deps)).rejects.toBeInstanceOf(StoreError)
    await expect(runTeammate({teammate: 'alpha', prompt: 'go', extra: 1}, makeExec(), h.deps)).rejects.toThrow('Unexpected field')
    await expect(runTeammate({prompt: 'go'}, makeExec(), h.deps)).rejects.toThrow('Field teammate')
    await expect(runTeammate({teammate: 'alpha', prompt: '  '}, makeExec(), h.deps)).rejects.toThrow('Field prompt')
    await expect(runTeammate({teammate: 'alpha', prompt: 'go', label: 5}, makeExec(), h.deps)).rejects.toThrow('Field label')
    await expect(runTeammate({teammate: 'alpha', prompt: 'go'}, makeExec(null), h.deps)).rejects.toThrow('active agent session')
  })

  test('denies training, archived-training, and mode off with clear reason', async () => {
    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(runTeammate({teammate: 'alpha', prompt: 'go'}, makeExec(), training.deps)).rejects.toThrow('training')

    const archived = makeHarness({activeSlugs: [], bindings: new Map([['root-1', makeBinding({tmSlug: 'archived-tm'})]])})
    await expect(runTeammate({teammate: 'alpha', prompt: 'go'}, makeExec(), archived.deps)).rejects.toThrow('archived-training')

    const off = makeHarness({modes: new Map([['root-1', 'off']])})
    await expect(runTeammate({teammate: 'alpha', prompt: 'go'}, makeExec(), off.deps)).rejects.toThrow('mode off')
  })

  test('enforces specific mode slug pin and missing active teammate', async () => {
    const h = makeHarness({modes: new Map([['root-1', 'alpha']]), activeSlugs: ['alpha', 'beta']})
    await expect(runTeammate({teammate: 'beta', prompt: 'go'}, makeExec(), h.deps)).rejects.toThrow('pinned to teammate')
    const ok = await runTeammate({teammate: 'alpha', prompt: 'go'}, makeExec(), h.deps)
    expect(ok).toContain('alpha@0.1.0')

    const missing = makeHarness({activeSlugs: []})
    await expect(runTeammate({teammate: 'ghost', prompt: 'go'}, makeExec(), missing.deps)).rejects.toThrow('Active teammate not found: ghost')
  })

  test('persists segment 1 before spawn, spawns with dedicated signal and agentOptions, returns handles and settles on result', async () => {
    const longTitle = 'Very long teammate title that is definitely longer than forty characters'
    const summaries = new Map([['alpha', makeSummary('alpha', {title: longTitle, model: 'kimi-coding/k3.2-flash', reasoningEffort: 'high'})]])
    let sawPersistedBeforeSpawn = false
    const h = makeHarness({
      summaries,
      spawnImpl: req => {
        sawPersistedBeforeSpawn = h.savedSequence.length === 1
        h.spawnedReqs.push(req)
        return Promise.resolve({childId: req.childId, name: 'agent-77', result: h.deferredResult.promise})
      },
      deps: {uuidFn: () => 'uuid-fixed-1', now: () => 1234},
    })
    const exec = makeExec('root-9')
    h.bindings.set('root-9', makeBinding({sessionId: 'root-9', kind: 'chat'}))
    const out = await runTeammate({teammate: 'alpha', prompt: 'Do work safely '.repeat(30)}, exec, h.deps)
    expect(sawPersistedBeforeSpawn).toBe(true)
    expect(h.invMap.size).toBe(1)
    const inv = [...h.invMap.values()][0]
    if (inv === undefined) throw new Error('expected invocation')
    expect(inv.id).toBe('inv-uuid-fixed-1')
    expect(inv.status).toBe('running')
    expect(inv.segment).toBe(1)
    expect(inv.startEventIndex).toBe(0)
    expect(inv.rootSessionId).toBe('root-9')
    expect(inv.childSessionId).toBe('uuid-fixed-1')
    expect(inv.taskSummary.length).toBe(200)
    expect(inv.startedAt).toBe(1234)
    expect(h.spawnedReqs.length).toBe(1)
    const req = h.spawnedReqs[0]
    if (req === undefined) throw new Error('expected spawn request')
    expect(req.label.length).toBe(40)
    expect(req.label).toBe(longTitle.slice(0, 40))
    expect(req.agentOptions).toEqual({model: 'kimi-coding/k3.2-flash', reasoningEffort: 'high'})
    expect(req.parent.id).toBe('root-9')
    expect(req.signal).toBeInstanceOf(AbortSignal)
    expect(req.signal).not.toBe(exec.signal)
    expect(h.spawnedCbs.length).toBe(1)
    const cb = h.spawnedCbs[0]
    if (cb === undefined) throw new Error('expected onSpawned call')
    expect(cb[0]).toBe('uuid-fixed-1')
    expect(cb[1].signal).toBe(req.signal)
    expect(cb[2]).toBe('alpha')
    expect(cb[3]).toBe('0.1.0')
    expect(out).toContain('inv-uuid-fixed-1')
    expect(out).toContain('uuid-fixed-1')
    expect(out).toContain('agent-77')
    expect(out).toContain('send_message')
    expect(out).toContain('teammate_rate')
    expect(h.settledCbs.length).toBe(0)
    h.deferredResult.resolve({stopReason: 'completed'})
    await flush()
    expect(h.settledCbs.length).toBe(1)
    expect(h.settledCbs[0]?.[0]).toBe('uuid-fixed-1')
    expect(h.settledCbs[0]?.[1]).toBeUndefined()
  })

  test('defaults uuidFn/now, explicit label, and omits agentOptions when summary null or empty model/effort', async () => {
    const summaries = new Map<string, TeammateSummary>([['alpha', makeSummary('alpha', {model: '', reasoningEffort: ''})]])
    const h = makeHarness({summaries})
    await runTeammate({teammate: 'alpha', prompt: 'short task', label: 'Custom Label'}, makeExec(), h.deps)
    const req = h.spawnedReqs.at(0)
    if (req === undefined) throw new Error('expected spawn request')
    expect(req.label).toBe('Custom Label')
    expect('agentOptions' in req).toBe(false)
    expect(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(req.childId)).toBe(true)
    const inv = h.savedSequence.at(0)
    expect(inv?.id).toBe(`inv-${req.childId}`)
    expect(typeof inv?.startedAt).toBe('number')
    h.deferredResult.resolve({stopReason: 'completed'})
    await flush()

    const nullSummary = makeHarness({summaries: new Map(), activeSlugs: ['alpha']})
    const out2 = await runTeammate({teammate: 'alpha', prompt: 'task2', label: ''}, makeExec(), nullSummary.deps)
    expect(nullSummary.spawnedReqs.at(0)?.label).toBe('alpha')
    expect('agentOptions' in (nullSummary.spawnedReqs.at(0) ?? {})).toBe(false)
    expect(out2).toContain('agent-spawned')
    nullSummary.deferredResult.resolve({stopReason: 'completed'})
    await flush()
  })

  test('builds agentOptions for model-only and reasoningEffort-only and whitespace label fallback', async () => {
    const modelOnly = makeHarness({summaries: new Map([['alpha', makeSummary('alpha', {model: 'plain-model', reasoningEffort: null})]])})
    await runTeammate({teammate: 'alpha', prompt: 'p', label: '   '}, makeExec(), modelOnly.deps)
    expect(modelOnly.spawnedReqs.at(0)?.agentOptions).toEqual({model: 'plain-model'})
    expect(modelOnly.spawnedReqs.at(0)?.label).toBe('Title of alpha')

    const effortOnly = makeHarness({summaries: new Map([['alpha', makeSummary('alpha', {model: null, reasoningEffort: 'low'})]])})
    await runTeammate({teammate: 'alpha', prompt: 'p'}, makeExec(), effortOnly.deps)
    expect(effortOnly.spawnedReqs.at(0)?.agentOptions).toEqual({reasoningEffort: 'low'})
  })

  test('notifies onSpawnSettled with error when result rejects and swallows callback errors in catch', async () => {
    const h = makeHarness()
    const boom = new Error('child crashed')
    h.deferredResult.reject(boom)
    await runTeammate({teammate: 'alpha', prompt: 'p'}, makeExec(), h.deps)
    await flush()
    expect(h.settledCbs.length).toBe(1)
    expect(h.settledCbs[0]?.[1]).toBe(boom)

    let calls = 0
    const throwingCb = makeHarness({
      deps: {
        onSpawnSettled: () => {
          calls += 1
          throw new Error('callback boom')
        },
      },
    })
    throwingCb.deferredResult.resolve({stopReason: 'completed'})
    await runTeammate({teammate: 'alpha', prompt: 'p'}, makeExec(), throwingCb.deps)
    await flush()
    expect(calls).toBe(1)
  })

  test('marks invocation error and rethrows Error on spawn failure (Error and non-Error throwables)', async () => {
    const spawnError = new Error('spawn failed hard')
    const h = makeHarness({spawnImpl: () => Promise.reject(spawnError), deps: {uuidFn: () => 'child-err-1', now: () => 777}})
    await expect(runTeammate({teammate: 'alpha', prompt: 'do it'}, makeExec(), h.deps)).rejects.toBe(spawnError)
    expect(h.spawnedCbs.length).toBe(0)
    const stored = await h.store.getInvocation('inv-child-err-1')
    expect(stored?.status).toBe('error')
    expect(stored?.endedAt).toBe(777)

    const nonError = makeHarness({spawnImpl: () => Promise.reject('plain string failure'), deps: {uuidFn: () => 'child-err-2'}})
    await expect(runTeammate({teammate: 'alpha', prompt: 'do it'}, makeExec(), nonError.deps)).rejects.toThrow('plain string failure')
    const stored2 = await nonError.store.getInvocation('inv-child-err-2')
    expect(stored2?.status).toBe('error')
  })
})

describe('rateTeammate', () => {
  test('validates score/keys/comment and agent presence', async () => {
    const h = makeHarness()
    await expect(rateTeammate([], makeExec(), h.deps)).rejects.toBeInstanceOf(StoreError)
    await expect(rateTeammate({score: 8, unknown: true}, makeExec(), h.deps)).rejects.toThrow('Unexpected field')
    for (const bad of [0, 11, 10.5, 0.5, '8', null]) {
      await expect(rateTeammate({score: bad}, makeExec(), h.deps)).rejects.toThrow('Score must be a number from 1 to 10')
    }
    await expect(rateTeammate({score: 8, comment: 'x'.repeat(501)}, makeExec(), h.deps)).rejects.toThrow('comment')
    await expect(rateTeammate({score: 8}, makeExec(null), h.deps)).rejects.toThrow('active agent session')
  })

  test('denies rate under off mode, training, and archived-training policies', async () => {
    const off = makeHarness({modes: new Map([['root-1', 'off']])})
    await expect(rateTeammate({score: 7, invocationId: 'inv-x'}, makeExec(), off.deps)).rejects.toThrow('teammate_rate is disabled')
    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(rateTeammate({score: 7, invocationId: 'inv-x'}, makeExec(), training.deps)).rejects.toThrow('teammate_rate is disabled')
    const archived = makeHarness({activeSlugs: [], bindings: new Map([['root-1', makeBinding({tmSlug: 'gone-tm'})]])})
    await expect(rateTeammate({score: 7, invocationId: 'inv-x'}, makeExec(), archived.deps)).rejects.toThrow('teammate_rate is disabled')
  })

  test('lists unrated settled candidates when neither invocationId nor child provided', async () => {
    const empty = makeHarness({unrated: []})
    await expect(rateTeammate({score: 6}, makeExec(), empty.deps)).rejects.toThrow('no unrated settled segments')
    await expect(rateTeammate({score: 6, invocationId: '  ', child: ''}, makeExec(), empty.deps)).rejects.toThrow('Provide invocationId or child')

    const candidates = [
      makeInv({id: 'inv-a', childAgentName: 'agent-alpha', segment: 2, rootSessionId: 'root-1'}),
      makeInv({id: 'inv-b', childAgentName: null, childSessionId: null, segment: 1, rootSessionId: 'root-1'}),
      makeInv({id: 'inv-other-root', rootSessionId: 'root-2'}),
    ]
    const h = makeHarness({unrated: candidates})
    try {
      await rateTeammate({score: 6}, makeExec(), h.deps)
      throw new Error('should have failed')
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unexpected non-error'
      expect(msg).toContain('inv-a')
      expect(msg).toContain('agent-alpha')
      expect(msg).toContain('inv-b')
      expect(msg).not.toContain('inv-other-root')
    }
    expect(h.rateCalls.length).toBe(0)
  })

  test('waits for just-finished segment via settleChildNow when child no longer running and rates score 10', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-race-1', status: 'running', endedAt: null, childSessionId: 'child-race', childAgentName: 'agent-race'}))
    const settleCalls: string[] = []
    const deps: ToolDeps = {
      ...h.deps,
      rateSettleWaitMs: 500,
      ratePollMs: 5,
      isSessionRunning: () => false,
      settleChildNow: async cid => {
        settleCalls.push(cid)
        await h.store.saveInvocation({...makeInv({id: 'inv-race-1', childSessionId: cid}), status: 'completed', endedAt: 120})
      },
    }
    const out = await rateTeammate({score: 10, comment: 'concise and accurate', invocationId: 'inv-race-1'}, makeExec(), deps)
    expect(out).toContain('score 10')
    expect(settleCalls).toEqual(['child-race'])
    const saved = await h.store.getInvocation('inv-race-1')
    expect(saved?.agentScore).toBe(10)
    expect(saved?.status).toBe('completed')
  })

  test('retries polling when isSessionRunning throws and tolerates settleChildNow rejection before late settle', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-flaky-1', status: 'running', endedAt: null, childSessionId: 'child-flaky'}))
    let runningChecks = 0
    let settleAttempts = 0
    const deps: ToolDeps = {
      ...h.deps,
      rateSettleWaitMs: 100,
      ratePollMs: 2,
      isSessionRunning: () => {
        runningChecks += 1
        if (runningChecks === 1) throw new Error('running probe boom')
        return false
      },
      settleChildNow: () => {
        settleAttempts += 1
        return Promise.reject(new Error('settle boom'))
      },
    }
    const origGet = h.deps.store.getInvocation.bind(h.deps.store)
    let reads = 0
    deps.store = {
      ...h.deps.store,
      getInvocation: id => {
        reads += 1
        if (reads === 1) return origGet(id)
        if (reads === 2) return Promise.reject(new Error('transient read failure'))
        if (reads >= 5) return Promise.resolve(makeInv({id: 'inv-flaky-1', status: 'completed', endedAt: 200}))
        return origGet(id)
      },
    }
    const out = await rateTeammate({score: 9, invocationId: 'inv-flaky-1'}, makeExec(), deps)
    expect(out).toContain('score 9')
    expect(runningChecks).toBe(2)
    expect(settleAttempts).toBe(1)
  })

  test('never force-settles genuinely running child and times out cleanly with default and custom sleep', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-busy-1', status: 'running', endedAt: null, childSessionId: 'child-busy'}))
    let settleCalls = 0
    const depsCustomSleep: ToolDeps = {
      ...h.deps,
      rateSettleWaitMs: 25,
      ratePollMs: 10,
      isSessionRunning: () => true,
      settleChildNow: async () => {
        settleCalls += 1
      },
      sleepFn: () => Promise.resolve(),
    }
    await expect(rateTeammate({score: 8, invocationId: 'inv-busy-1'}, makeExec(), depsCustomSleep)).rejects.toThrow('still running')
    expect(settleCalls).toBe(0)
    await expect(
      rateTeammate({score: 8, invocationId: 'inv-busy-1'}, makeExec(), {
        store: depsCustomSleep.store,
        spawnChild: depsCustomSleep.spawnChild,
        onSpawned: depsCustomSleep.onSpawned,
        onSpawnSettled: depsCustomSleep.onSpawnSettled,
        isSessionRunning: () => true,
        rateSettleWaitMs: 3,
        ratePollMs: 1,
      }),
    ).rejects.toThrow('still running')
  })

  test('skips proactive settle for null childSessionId or missing hooks and times out childRef path with original error', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-null-child', status: 'running', endedAt: null, childSessionId: null}))
    let settleCalled = 0
    await expect(
      rateTeammate({score: 8, invocationId: 'inv-null-child'}, makeExec(), {
        ...h.deps,
        rateSettleWaitMs: 12,
        ratePollMs: 4,
        isSessionRunning: () => false,
        settleChildNow: async () => {
          settleCalled += 1
        },
      }),
    ).rejects.toThrow('still running')
    expect(settleCalled).toBe(0)
    await expect(rateTeammate({score: 8, invocationId: 'inv-null-child'}, makeExec(), h.deps)).rejects.toThrow('still running')
  })

  test('waits on childRef running-only segments and resolves latest settled once they finish', async () => {
    const hOnlyRun = makeHarness()
    hOnlyRun.seedInv(makeInv({id: 'inv-c-live1', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 1, status: 'running', endedAt: null}))
    hOnlyRun.seedInv(makeInv({id: 'inv-c-live2', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 3, status: 'running', endedAt: null}))
    hOnlyRun.seedInv(makeInv({id: 'inv-c-live2-low', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 2, status: 'running', endedAt: null}))
    hOnlyRun.seedInv(makeInv({id: 'inv-c-foreign', rootSessionId: 'root-2', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 9, status: 'running', endedAt: null}))
    const readIds: string[] = []
    let findCalls = 0
    hOnlyRun.deps = {
      ...hOnlyRun.deps,
      rateSettleWaitMs: 60,
      ratePollMs: 3,
      sleepFn: async () => {
        await hOnlyRun.store.saveInvocation({...makeInv({id: 'inv-c-live1', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 1}), status: 'completed', endedAt: 800})
        await hOnlyRun.store.saveInvocation({...makeInv({id: 'inv-c-live2', childSessionId: 'child-multi', childAgentName: 'agent-multi', segment: 3}), status: 'completed', endedAt: 900})
      },
    }
    const origGet = hOnlyRun.deps.store.getInvocation.bind(hOnlyRun.deps.store)
    hOnlyRun.deps.store = {
      ...hOnlyRun.deps.store,
      getInvocation: id => {
        readIds.push(id)
        return origGet(id)
      },
      findInvocationsByRoot: rid => {
        findCalls += 1
        return Promise.resolve([...hOnlyRun.invMap.values()].filter(i => i.rootSessionId === rid))
      },
    }
    const out = await rateTeammate({score: 8, child: 'agent-multi'}, makeExec(), hOnlyRun.deps)
    expect(out).toContain('inv-c-live2')
    expect(readIds).toEqual(['inv-c-live2', 'inv-c-live2'])
    expect(findCalls).toBe(2)
  })

  test('invId fallback does not return invocation that belongs to another root after wait', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-swap', rootSessionId: 'root-1', status: 'running', endedAt: null}))
    const origGet = h.deps.store.getInvocation.bind(h.deps.store)
    let calls = 0
    await expect(
      rateTeammate({score: 8, invocationId: 'inv-swap'}, makeExec(), {
        ...h.deps,
        rateSettleWaitMs: 10,
        ratePollMs: 2,
        store: {
          ...h.deps.store,
          getInvocation: id => {
            calls += 1
            if (calls === 1) return origGet(id)
            return Promise.resolve(makeInv({id: 'inv-swap', rootSessionId: 'other-root', status: 'completed'}))
          },
        },
      }),
    ).rejects.toThrow('still running')
  })

  test('resolves by invocationId with existence, ownership, and settled checks and preserves user score note', async () => {
    const h = makeHarness()
    await expect(rateTeammate({score: 7, invocationId: 'missing'}, makeExec(), h.deps)).rejects.toThrow('Invocation not found: missing')

    h.seedInv(makeInv({id: 'inv-foreign', rootSessionId: 'other-root'}))
    await expect(rateTeammate({score: 7, invocationId: 'inv-foreign'}, makeExec(), h.deps)).rejects.toThrow('does not belong to this session')

    h.seedInv(makeInv({id: 'inv-run', status: 'running', endedAt: null}))
    await expect(rateTeammate({score: 7, invocationId: 'inv-run'}, makeExec(), h.deps)).rejects.toThrow('still running')
    expect(h.rateCalls.length).toBe(0)

    h.seedInv(makeInv({id: 'inv-ok', segment: 3, status: 'completed', userScore: 9, userComment: 'user liked'}))
    const out = await rateTeammate({score: 6, comment: 'solid', invocationId: 'inv-ok'}, makeExec(), h.deps)
    expect(out).toContain('inv-ok')
    expect(out).toContain('segment 3')
    expect(out).toContain('score 6')
    expect(out).toContain('User score 9 is kept')
    expect(h.rateCalls).toEqual([['inv-ok', 6, 'solid', 'root-1']])
    const after = await h.store.getInvocation('inv-ok')
    expect(after?.agentScore).toBe(6)
    expect(after?.userScore).toBe(9)

    h.seedInv(makeInv({id: 'inv-nouser', segment: 1, status: 'error', userScore: null}))
    const out2 = await rateTeammate({score: 8, invocationId: 'inv-nouser', child: 'ignored-because-invId-wins'}, makeExec(), h.deps)
    expect(out2).not.toContain('is kept')
    expect(h.rateCalls.at(-1)).toEqual(['inv-nouser', 8, undefined, 'root-1'])
  })

  test('resolves by child agent name or childSessionId picking max endedAt settled and ignoring other roots', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-old', childSessionId: 'child-9', childAgentName: 'agent-nine', segment: 1, endedAt: 100, status: 'completed'}))
    h.seedInv(makeInv({id: 'inv-new', childSessionId: 'child-9', childAgentName: 'agent-nine', segment: 2, endedAt: 500, status: 'completed'}))
    h.seedInv(makeInv({id: 'inv-mid', childSessionId: 'child-9', childAgentName: 'agent-nine', segment: 3, endedAt: null, status: 'error'}))
    h.seedInv(makeInv({id: 'inv-live', childSessionId: 'child-9', childAgentName: 'agent-nine', segment: 4, endedAt: null, status: 'running'}))
    h.seedInv(makeInv({id: 'inv-tie', childSessionId: 'child-tie', childAgentName: 'agent-tie', segment: 1, endedAt: 500, status: 'completed'}))
    h.seedInv(makeInv({id: 'inv-tie-high-seg', childSessionId: 'child-tie', childAgentName: 'agent-tie', segment: 5, endedAt: 500, status: 'completed'}))
    const foreign = makeInv({id: 'inv-injected-foreign', rootSessionId: 'root-2', childSessionId: 'child-9', childAgentName: 'agent-nine', endedAt: 88888})
    h.deps.store = {
      ...h.deps.store,
      findInvocationsByRoot: rid => {
        h.findRootCalls.push(rid)
        return Promise.resolve([...h.invMap.values(), foreign])
      },
    }

    const out = await rateTeammate({score: 9, child: 'agent-nine', comment: 'great'}, makeExec(), h.deps)
    expect(out).toContain('inv-new')
    expect(h.findRootCalls).toEqual(['root-1'])

    const outBySessionId = await rateTeammate({score: 5, child: 'child-9'}, makeExec(), h.deps)
    expect(outBySessionId).toContain('inv-new')

    h.seedInv(makeInv({id: 'inv-nullend-1', childSessionId: 'child-nullend', childAgentName: 'agent-nullend', segment: 1, endedAt: null, status: 'completed'}))
    h.seedInv(makeInv({id: 'inv-nullend-2', childSessionId: 'child-nullend', childAgentName: 'agent-nullend', segment: 2, endedAt: 400, status: 'completed'}))
    const outNullEnd = await rateTeammate({score: 6, child: 'agent-nullend'}, makeExec(), h.deps)
    expect(outNullEnd).toContain('inv-nullend-2')
    const outTie = await rateTeammate({score: 7, child: 'agent-tie'}, makeExec(), h.deps)
    expect(outTie).toContain('inv-tie-high-seg')
  })

  test('child resolution handles no match, still-running-only child, and safe resolveChildSessionId fallback', async () => {
    const h = makeHarness()
    h.seedInv(makeInv({id: 'inv-live-only', childSessionId: 'child-live', childAgentName: 'agent-live', status: 'running', endedAt: null}))

    await expect(rateTeammate({score: 8, child: 'nobody-here'}, makeExec(), h.deps)).rejects.toThrow('No teammate segment of this session matches child')
    try {
      await rateTeammate({score: 8, child: 'nobody-here'}, makeExec(), h.deps)
      throw new Error('expected failure')
    } catch (err) {
      expect(err instanceof Error ? err.message : '').toContain('agent-live (child-live)')
    }

    const emptyRoot = makeHarness()
    await expect(rateTeammate({score: 8, child: 'nobody'}, makeExec(), emptyRoot.deps)).rejects.toThrow('matches child "nobody"')

    await expect(rateTeammate({score: 8, child: 'agent-live'}, makeExec(), h.deps)).rejects.toThrow('still running')

    const hResolved = makeHarness({deps: {resolveChildSessionId: (caller, name) => Promise.resolve(caller.session.id === 'root-1' && name === 'catalog-agent-name' ? 'child-42' : '')}})
    hResolved.seedInv(makeInv({id: 'inv-c42', childSessionId: 'child-42', childAgentName: null, status: 'completed', endedAt: 300}))
    const outResolved = await rateTeammate({score: 8, child: 'catalog-agent-name'}, makeExec(), hResolved.deps)
    expect(outResolved).toContain('inv-c42')

    const hNull = makeHarness({deps: {resolveChildSessionId: () => Promise.resolve(null)}})
    await expect(rateTeammate({score: 8, child: 'no-match-null'}, makeExec(), hNull.deps)).rejects.toThrow('No teammate segment')
    const hUndef = makeHarness({deps: {resolveChildSessionId: () => Promise.resolve(undefined)}})
    await expect(rateTeammate({score: 8, child: 'no-match-undef'}, makeExec(), hUndef.deps)).rejects.toThrow('No teammate segment')
    const hEmptyStr = makeHarness({deps: {resolveChildSessionId: () => Promise.resolve('')}})
    await expect(rateTeammate({score: 8, child: 'no-match-empty'}, makeExec(), hEmptyStr.deps)).rejects.toThrow('No teammate segment')

    const hThrow = makeHarness({deps: {resolveChildSessionId: () => Promise.reject(new Error('resolveName unavailable'))}})
    hThrow.seedInv(makeInv({id: 'inv-direct', childSessionId: 'child-direct', childAgentName: 'direct-name', status: 'completed', endedAt: 100}))
    const outFallback = await rateTeammate({score: 7, child: 'direct-name'}, makeExec(), hThrow.deps)
    expect(outFallback).toContain('inv-direct')
  })
})

describe('draft executors', () => {
  test('all 4 draft tools enforce training role and agent presence', async () => {
    const normal = makeHarness({bindings: new Map([['root-1', makeBinding({kind: 'chat'})]]), modes: new Map([['root-1', 'auto']])})
    await expect(writeDraftTool({path: 'context/a.md', content: 'x'}, makeExec(), normal.deps)).rejects.toThrow('Draft tools')
    await expect(deleteDraftTool({path: 'context/a.md'}, makeExec(), normal.deps)).rejects.toThrow('Draft tools')
    await expect(listDraftTool({}, makeExec(), normal.deps)).rejects.toThrow('Draft tools')
    await expect(readDraftTool({path: 'context/a.md'}, makeExec(), normal.deps)).rejects.toThrow('Draft tools')

    const noBinding = makeHarness()
    await expect(writeDraftTool({path: 'context/a.md', content: 'x'}, makeExec(), noBinding.deps)).rejects.toThrow('training session binding')
    await expect(listDraftTool({}, makeExec(), noBinding.deps)).rejects.toThrow('training session binding')

    const archived = makeHarness({activeSlugs: [], bindings: new Map([['root-1', makeBinding({tmSlug: 'archived-slug'})]])})
    await expect(writeDraftTool({path: 'context/a.md', content: 'x'}, makeExec(), archived.deps)).rejects.toThrow('archived-training')
    await expect(deleteDraftTool({path: 'context/a.md'}, makeExec(), archived.deps)).rejects.toThrow('archived-training')
    await expect(listDraftTool({}, makeExec(), archived.deps)).rejects.toThrow('archived-training')
    await expect(readDraftTool({path: 'context/a.md'}, makeExec(), archived.deps)).rejects.toThrow('archived-training')

    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(writeDraftTool({path: 'context/a.md', content: 'x'}, makeExec(null), training.deps)).rejects.toThrow('active agent session')
    await expect(deleteDraftTool({path: 'context/a.md'}, makeExec(null), training.deps)).rejects.toThrow('active agent session')
    await expect(listDraftTool({}, makeExec(null), training.deps)).rejects.toThrow('active agent session')
    await expect(readDraftTool({path: 'context/a.md'}, makeExec(null), training.deps)).rejects.toThrow('active agent session')
  })

  test('writeDraftTool validates fields/size and formats summary including empty labels/paths and empty content', async () => {
    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(writeDraftTool({path: 'context/a.md', content: 'x', bad: 1}, makeExec(), training.deps)).rejects.toThrow('Unexpected field')
    await expect(writeDraftTool({content: 'x'}, makeExec(), training.deps)).rejects.toThrow('Field path')
    await expect(writeDraftTool({path: 'context/a.md', content: 42}, makeExec(), training.deps)).rejects.toThrow('Field content must be a string')
    const huge = 'a'.repeat(LIMITS.maxFileBytes + 1)
    await expect(writeDraftTool({path: 'context/a.md', content: huge}, makeExec(), training.deps)).rejects.toThrow('exceeds')
    expect(training.writeCalls.length).toBe(0)

    const out = await writeDraftTool({path: 'context/style.md', content: 'Be concise', reason: 'clarity', draftTitle: 'Pass 1'}, makeExec(), training.deps)
    expect(out).toContain('draft-1')
    expect(out).toContain('Style pass')
    expect(out).toContain('Context style')
    expect(out).toContain('context/style.md')
    expect(out).toContain('(+3/-1)')
    expect(training.writeCalls).toEqual([['root-1', 'context/style.md', 'Be concise', 'clarity', 'Pass 1']])

    training.setWriteSummary(makeWriteSummary({changedLabels: [], paths: [], itemCount: 0}))
    const out2 = await writeDraftTool({path: 'context/empty.md', content: ''}, makeExec(), training.deps)
    expect(out2).toContain('[none]')
    expect(out2).toContain('files [none]')
    expect(training.writeCalls.at(-1)).toEqual(['root-1', 'context/empty.md', '', undefined, undefined])
  })

  test('deleteDraftTool requires active draft and formats summary', async () => {
    const noActive = makeHarness({bindings: new Map([['root-1', makeBinding({activeDraftId: null})]])})
    await expect(deleteDraftTool({path: 'context/a.md'}, makeExec(), noActive.deps)).rejects.toThrow('No active draft')
    expect(noActive.deleteCalls.length).toBe(0)

    const training = makeHarness({bindings: new Map([['root-1', makeBinding({activeDraftId: 'd-9'})]])})
    await expect(deleteDraftTool({path: ''}, makeExec(), training.deps)).rejects.toThrow('Field path')
    const out = await deleteDraftTool({path: 'context/old.md', reason: 'obsolete'}, makeExec(), training.deps)
    expect(out).toContain('draft-1')
    expect(out).toContain('[none]')
    expect(training.deleteCalls).toEqual([['root-1', 'context/old.md', 'obsolete']])
    training.setDeleteSummary(makeWriteSummary({changedLabels: ['Old context']}))
    const out2 = await deleteDraftTool({path: 'context/old2.md'}, makeExec(), training.deps)
    expect(out2).toContain('Old context')
    expect(training.deleteCalls.at(-1)).toEqual(['root-1', 'context/old2.md', undefined])
  })

  test('listDraftTool returns message when null and compact JSON items with orderChange variants when present', async () => {
    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(listDraftTool({extra: true}, makeExec(), training.deps)).rejects.toThrow('Unexpected field')
    training.setDraftDetail(null)
    const noneOut = await listDraftTool({}, makeExec(), training.deps)
    expect(noneOut).toContain('No active draft')

    training.setDraftDetail(makeDraftDetail([makeContextItem(), makeContextItem({changeKey: 'ctx:order', title: 'Reorder', overlap: true, orderChange: {from: 2, to: 1}, subPath: null})]))
    const out = await listDraftTool({}, makeExec(), training.deps)
    expect(training.listCalls).toEqual(['root-1', 'root-1'])
    const parsed = JSON.parse(out) as {
      draftId: string
      suggestedVersion: string
      items: Array<{changeKey: string; kind: string; title: string; op: string; subPath: string | null; orderChange: {from: number; to: number} | null; overlap: boolean}>
    }
    expect(parsed.draftId).toBe('draft-1')
    expect(parsed.suggestedVersion).toBe('0.2.0')
    expect(parsed.items.length).toBe(2)
    expect(parsed.items[0]?.orderChange).toBeNull()
    expect(parsed.items[1]?.orderChange).toEqual({from: 2, to: 1})
    expect(parsed.items[1]?.overlap).toBe(true)
  })

  test('readDraftTool validates path and returns target draft text', async () => {
    const training = makeHarness({bindings: new Map([['root-1', makeBinding()]])})
    await expect(readDraftTool({}, makeExec(), training.deps)).rejects.toThrow('Field path')
    training.setReadResult({path: 'prompts/10-identity.md', content: '# Identity\nDraft text here'})
    const out = await readDraftTool({path: 'identity'}, makeExec(), training.deps)
    expect(out).toBe('# Identity\nDraft text here')
    expect(training.readCalls).toEqual([['root-1', 'identity']])
  })
})

describe('real TeammateStore integration with ToolStoreFace', () => {
  const tempDirs: string[] = []
  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await rm(dir, {recursive: true, force: true})
    }
  })

  test('TeammateStore satisfies ToolStoreFace and runs full run/rate/draft flow', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tm-tool-exec-'))
    tempDirs.push(dir)
    const realStore = new TeammateStore(dir, {now: () => 1000})
    await realStore.init()
    try {
      const toolStore: ToolStoreFace = realStore
      const tm = await realStore.createQuick({title: 'Research Helper', summary: 'Researches topics', model: 'kimi-coding/k3.2-flash', reasoningEffort: 'medium'})
      const slug = tm.slug
      await realStore.registerSession({sessionId: 'chat-root', tmSlug: slug, kind: 'chat', title: 'Chat root'})
      let spawnSawInvocation = false
      const spawnedSignals: AbortSignal[] = []
      const onSpawnedIds: string[] = []
      let finishChild: (v: {stopReason?: string}) => void = () => {
        throw new Error('not set')
      }
      const childResult = new Promise<{stopReason?: string}>(res => {
        finishChild = res
      })
      const settled: Array<[string, unknown]> = []
      const deps: ToolDeps = {
        store: toolStore,
        spawnChild: async req => {
          const inv = await realStore.getInvocation(`inv-${req.childId}`)
          spawnSawInvocation = inv !== null && inv.status === 'running' && inv.tmVersion === '0.1.0'
          spawnedSignals.push(req.signal)
          return {childId: req.childId, name: 'agent-live-1', result: childResult}
        },
        onSpawned: childId => {
          onSpawnedIds.push(childId)
        },
        onSpawnSettled: (childId, error) => {
          settled.push([childId, error])
        },
        uuidFn: () => '11111111-2222-3333-4444-555555555555',
      }
      const exec = makeExec('chat-root')
      const runOut = await runTeammate({teammate: slug, prompt: 'Research dsh plugins'}, exec, deps)
      expect(spawnSawInvocation).toBe(true)
      expect(spawnedSignals[0]).not.toBe(exec.signal)
      expect(onSpawnedIds).toEqual(['11111111-2222-3333-4444-555555555555'])
      expect(runOut).toContain('agent-live-1')
      finishChild({stopReason: 'completed'})
      await flush()
      expect(settled.length).toBe(1)

      const invId = 'inv-11111111-2222-3333-4444-555555555555'
      await expect(rateTeammate({score: 8, invocationId: invId}, exec, {...deps, rateSettleWaitMs: 30, ratePollMs: 5})).rejects.toThrow('still running')
      await realStore.settleInvocationSegment({invocationId: invId, status: 'completed'})
      await realStore.recordUserScore({invocationId: invId, score: 9, comment: 'user choice'})
      const rateOut = await rateTeammate({score: 7, comment: 'agent thought good', child: '11111111-2222-3333-4444-555555555555'}, exec, deps)
      expect(rateOut).toContain(invId)
      expect(rateOut).toContain('User score 9 is kept')
      const afterRate = await realStore.getInvocation(invId)
      expect(afterRate?.userScore).toBe(9)
      expect(afterRate?.agentScore).toBe(7)

      await realStore.setSessionMode({sessionId: 'chat-root', mode: slug})
      await expect(runTeammate({teammate: 'other-tm', prompt: 'x'}, exec, deps)).rejects.toThrow('pinned to teammate')
      await realStore.setSessionMode({sessionId: 'chat-root', mode: 'off'})
      await expect(runTeammate({teammate: slug, prompt: 'x'}, exec, deps)).rejects.toThrow('mode off')
      await expect(rateTeammate({score: 5, invocationId: invId}, exec, deps)).rejects.toThrow('disabled')

      await realStore.registerSession({sessionId: 'train-root', tmSlug: slug, kind: 'training', purpose: 'train', title: 'Train Root'})
      const trainExec = makeExec('train-root')
      await expect(runTeammate({teammate: slug, prompt: 'x'}, trainExec, deps)).rejects.toThrow('training')
      await expect(rateTeammate({score: 5, invocationId: invId}, trainExec, deps)).rejects.toThrow('disabled')
      const beforeWrite = await listDraftTool({}, trainExec, deps)
      expect(beforeWrite).toContain('No active draft')
      const writeOut = await writeDraftTool({path: 'context/tone.md', content: 'Use plain language', reason: 'tone', draftTitle: 'Tone draft'}, trainExec, deps)
      expect(writeOut).toContain('Tone draft')
      const listOut = await listDraftTool({}, trainExec, deps)
      expect(listOut).toContain('tone.md')
      const readOut = await readDraftTool({path: 'context/tone.md'}, trainExec, deps)
      expect(readOut).toBe('Use plain language')
      const delOut = await deleteDraftTool({path: 'context/tone.md', reason: 'drop'}, trainExec, deps)
      expect(typeof delOut).toBe('string')
      expect(delOut.length).toBeGreaterThan(0)
    } finally {
      realStore.dispose()
    }
  })
})
