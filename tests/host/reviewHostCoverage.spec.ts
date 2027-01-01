import {spyOn} from 'bun:test'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {Coordinator, type CoordinatorDeps, type AgentCtxLike} from '../../src/host/coordinator'
import type {SessionEventLike} from '../../src/host/dshTypes'
import {SegmentTracker, type SegmentStoreFace} from '../../src/host/segments'
import {TeammateStore} from '../../src/host/store'
import {pathsFor} from '../../src/host/storeCore'
import {writeDraftPath} from '../../src/host/storeDrafts'
import {refreshMemberSummaryInModel} from '../../src/host/storeRecords'
import type {DraftSummary, TaskInvocation} from '../../src/shared/types'
const tempRoots: string[] = []
const openStores: TeammateStore[] = []
const openCoords: Coordinator[] = []
const openTrackers: SegmentTracker[] = []

afterEach(async () => {
  for (const t of openTrackers.splice(0)) t.dispose()
  for (const c of openCoords.splice(0)) await c.dispose()
  for (const s of openStores.splice(0)) s.dispose()
  for (const r of tempRoots.splice(0)) await rm(r, {recursive: true, force: true})
})

async function makeStore(): Promise<{store: TeammateStore; root: string}> {
  const root = await mkdtemp(join(tmpdir(), 'tm-rev-cov-'))
  tempRoots.push(root)
  const store = new TeammateStore(root)
  openStores.push(store)
  await store.init()
  return {store, root}
}

function mkInv(id: string, childId: string | null, status: TaskInvocation['status'] = 'completed'): TaskInvocation {
  return {
    id,
    tmSlug: 'alpha',
    tmVersion: '0.1.0',
    rootSessionId: 'r1',
    childSessionId: childId,
    childAgentName: 'agent-1',
    segment: 1,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: 'task',
    startedAt: 100,
    endedAt: status === 'running' ? null : 200,
    status,
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: 200,
  }
}

describe('host review coverage extras', () => {
  test('store getWorkingTreeDir, recordChildEpochVersion and getActiveVersion fallback without committed meta', async () => {
    const {store, root} = await makeStore()
    expect(store.getWorkingTreeDir('alpha')).toContain(join('teammates', 'alpha'))
    store.recordChildEpochVersion('child-ep', 'alpha', '0.2.0')
    expect(store.getChildBindingCached('child-ep')).toEqual({tmSlug: 'alpha', lastVersion: '0.2.0'})
    const q = await store.createQuick({title: 'Fallback Target', summary: 's'})
    const p = pathsFor(store.getContext())
    await rm(p.versionMetaFile(q.slug, q.version), {force: true})
    expect(await store.getActiveVersion(q.slug)).toBe(q.version)
    await expect(store.getActiveVersion('missing-slug-xyz')).rejects.toThrow()
    expect(root).not.toBe('')
  })

  test('refreshMemberSummaryInModel removes summaries and draftSummaries for deleted member only', async () => {
    const {store} = await makeStore()
    const ctx = store.getContext()
    const mkSum = (id: string, tmSlug: string): DraftSummary => ({
      id,
      kind: 'train',
      tmSlug,
      memberTitle: tmSlug,
      memberHue: 'mist',
      title: id,
      baseVersion: '0.1.0',
      currentVersion: '0.1.0',
      sourceSessionId: null,
      sourceSessionTitle: null,
      updatedAt: 1,
      changeSummary: [],
      itemCount: 0,
      added: 0,
      removed: 0,
      overlapCount: 0,
    })
    ctx.readModel.draftSummaries.set('d-ghost', mkSum('d-ghost', 'ghost-slug'))
    ctx.readModel.draftSummaries.set('d-keep', mkSum('d-keep', 'keep-slug'))
    await refreshMemberSummaryInModel(ctx, 'ghost-slug')
    expect(ctx.readModel.draftSummaries.has('d-ghost')).toBe(false)
    expect(ctx.readModel.draftSummaries.has('d-keep')).toBe(true)
    expect(ctx.readModel.teammates.has('ghost-slug')).toBe(false)
  })

  test('draft lock retries when activeDraftId changes concurrently inside session lock and exhausts cleanly', async () => {
    const {store} = await makeStore()
    const q = await store.createQuick({title: 'Race Target', summary: 's'})
    await store.registerSession({sessionId: 'sess-race', tmSlug: q.slug, kind: 'training', purpose: 'train', title: 'Train'})
    const ctx = store.getContext()
    const orig = ctx.mutex.runExclusive.bind(ctx.mutex)
    let flips = 0
    const spy = spyOn(ctx.mutex, 'runExclusive').mockImplementation(<T>(key: string, fn: () => Promise<T>): Promise<T> => {
      if (key.startsWith('session:')) {
        const cur = ctx.readModel.sessionBindings.get('sess-race')
        if (cur !== undefined) {
          flips += 1
          ctx.readModel.sessionBindings.set('sess-race', {...cur, activeDraftId: `other-draft-${String(flips)}`})
        }
      }
      return orig(key, fn)
    })
    try {
      await expect(writeDraftPath(ctx, 'sess-race', 'context/a.md', 'text')).rejects.toThrow('Concurrent draft state changes')
      expect(flips).toBeGreaterThanOrEqual(5)
    } finally {
      spy.mockRestore()
    }
  })

  test('SegmentTracker rememberFollowUpSeq evicts oldest seq entry above maxTrackedChildren cap', async () => {
    const latest = new Map<string, TaskInvocation>()
    const appended: string[] = []
    let seqCounter = 0
    const fakeStore: SegmentStoreFace = {
      getChildBindingCached: cid => (latest.has(cid) ? {tmSlug: 'alpha', lastVersion: '0.1.0'} : null),
      getLatestSegmentByChildCached: cid => latest.get(cid),
      appendChildSegment: async input => {
        seqCounter += 1
        appended.push(input.childSessionId)
        const inv = {...mkInv(`seg-${String(seqCounter)}`, input.childSessionId, 'running'), segment: input.segment ?? 2}
        latest.set(input.childSessionId, inv)
        return inv
      },
      settleInvocationSegment: async () => mkInv('x', 'c'),
      finishInvocationSegment: async req => mkInv(req.invocationId, 'c'),
    }
    for (const cid of ['c-a', 'c-b', 'c-c']) latest.set(cid, mkInv(`init-${cid}`, cid, 'completed'))
    const tracker = new SegmentTracker({store: fakeStore, maxTrackedChildren: 2, readEvents: async () => []})
    openTrackers.push(tracker)
    const evFor = (seq: number): SessionEventLike => ({seq, time: seq, type: 'user/message', data: {source: {kind: 'user'}, content: [{type: 'text', text: `follow ${seq}`}]}})
    const t2 = new SegmentTracker({store: fakeStore, maxTrackedChildren: 2, readEvents: async () => [evFor(101), evFor(102), evFor(103)]})
    openTrackers.push(t2)
    await t2.handleSessionEvent({id: 'c-a'}, evFor(101))
    latest.set('c-a', mkInv('done-a', 'c-a', 'completed'))
    await t2.handleSessionEvent({id: 'c-b'}, evFor(102))
    latest.set('c-b', mkInv('done-b', 'c-b', 'completed'))
    await t2.handleSessionEvent({id: 'c-c'}, evFor(103))
    expect(appended).toEqual(['c-a', 'c-b', 'c-c'])
  })

  function fakeAgentCtx() {
    const restricts: unknown[] = []
    const guards: unknown[] = []
    const sections: unknown[] = []
    const sp = {
      section: (s: unknown) => {
        sections.push(s)
        return () => {}
      },
      context: () => () => {},
    }
    const tools = {
      register: () => () => {},
      restrict: (r: unknown) => {
        restricts.push(r)
        return () => {}
      },
      guard: (g: unknown) => {
        guards.push(g)
        return () => {}
      },
    }
    return {ctx: {systemPrompt: sp, tools} as unknown as AgentCtxLike, raw: {systemPrompt: sp, tools}, restricts, guards, sections}
  }

  test('coordinator inner child catch applies fail-closed mode slot and dispose awaits active spawn disposers (resolve and reject)', async () => {
    const errors: unknown[] = []
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const rootTools = {register: () => () => {}, restrict: () => () => {}, guard: () => () => {}}
    const rootSp = {section: () => () => {}, context: () => () => {}}
    const storeFake = {
      getChildBindingCached: (cid: string) => (cid === 'child-throw' ? {tmSlug: 'alpha', lastVersion: '0.1.0'} : null),
      getLatestSegmentByChildCached: () => void 0,
      getVersionTreeDir: () => '/fake/tree',
      getSessionBindingCached: () => null,
      getSessionModeCached: () => 'auto',
      hasActiveTeammate: () => true,
      listTeammateSummariesCached: () => [],
      getActiveDraftSummaryCached: () => null,
      recordChildEpochVersion: () => {
        throw new Error('epoch record boom')
      },
    } as unknown as CoordinatorDeps['store']
    const deps = {
      ctx: {
        get: () => void 0,
        on: (ev: string, cb: (...a: unknown[]) => unknown) => {
          handlers.set(ev, cb)
          return () => {}
        },
        emit: () => {},
      },
      store: storeFake,
      systemPrompt: rootSp,
      tools: rootTools,
      onError: (e: unknown) => {
        errors.push(e)
      },
    } as unknown as CoordinatorDeps
    const coord = new Coordinator(deps)
    openCoords.push(coord)
    await coord.init()
    const ch = fakeAgentCtx()
    await coord.handleAgentCreated({agent: {id: 'child-throw', session: {id: 'child-throw', header: {}}, ctx: ch.raw}})
    expect(errors).toHaveLength(1)
    expect(ch.restricts.length).toBe(1)

    const toolDeps = coord.buildToolDeps()
    let disposedOk = 0
    toolDeps.onSpawned('sp-ok', new AbortController(), 'alpha', '0.1.0', async () => {
      disposedOk += 1
    })
    toolDeps.onSpawned('sp-rej', new AbortController(), 'alpha', '0.1.0', async () => {
      throw new Error('dispose reject')
    })
    toolDeps.onSpawned('sp-none', new AbortController(), 'alpha', '0.1.0')
    await coord.dispose()
    expect(disposedOk).toBe(1)
  })

  test('spawnViaSubagents handle dispose calls activation.dispose when present and omitted safely when absent', async () => {
    const makeCoord = (withDispose: boolean) => {
      let called = 0
      const sp = {
        startActivation: async () => ({
          childId: 'c-sp',
          name: 'agent-1',
          result: Promise.resolve({stopReason: 'completed'}),
          ...(withDispose
            ? {
                dispose: async () => {
                  called += 1
                },
              }
            : {}),
        }),
      }
      const deps = {
        ctx: {get: () => void 0, on: () => () => {}, emit: () => {}},
        store: {
          listTeammateSummariesCached: () => [],
          getActiveDraftSummaryCached: () => null,
          getVersionTreeDir: () => '/v',
          getChildBindingCached: () => null,
          getLatestSegmentByChildCached: () => void 0,
          getSessionBindingCached: () => null,
          getSessionModeCached: () => 'auto',
          hasActiveTeammate: () => true,
        } as unknown as CoordinatorDeps['store'],
        systemPrompt: {section: () => () => {}, context: () => () => {}},
        tools: {register: () => () => {}, restrict: () => () => {}, guard: () => () => {}},
        subagents: sp,
      } as unknown as CoordinatorDeps
      const c = new Coordinator(deps)
      openCoords.push(c)
      return {c, calledFn: () => called}
    }
    for (const withD of [true, false]) {
      const {c, calledFn} = makeCoord(withD)
      const parent = {id: 'p1', session: {id: 'p1'}} as never
      const handle = await c.spawnChild({tmSlug: 'alpha', version: '0.1.0', childId: 'c-sp', label: 'L', prompt: 'do', parent, signal: new AbortController().signal})
      expect(handle.childId).toBe('c-sp')
      if (handle.dispose !== undefined) await handle.dispose()
      expect(calledFn()).toBe(withD ? 1 : 0)
    }
  })
})
