import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {Coordinator, type AgentCtxLike, type CoordinatorHostLike, type CoordinatorStoreFace} from '../../src/host/coordinator'
import type {
  AgentLike,
  SessionEventLike,
  SkillRegistrationLike,
  StartActivationInput,
  SubagentsFace,
  SystemPromptSectionInput,
  ToolDefinitionLike,
  ToolGuardExecutionLike,
  ToolRestrictionLike,
} from '../../src/host/dshTypes'
import {mapTurnEndStatus} from '../../src/host/metrics'
import type {SegmentTracker} from '../../src/host/segments'
import {TeammateStore} from '../../src/host/store'
import {buildSettledInvocation, type SettleOptions} from '../../src/host/storeInvocations'
import {rateTeammate} from '../../src/host/toolExec'
import {ALL_TM_TOOLS, DRAFT_TOOLS, NATIVE_SUBAGENT_TOOLS, RUNTIME_TM_TOOLS} from '../../src/shared/constants'
import type {DraftSummary, SessionBinding, TaskInvocation, TeammateSummary} from '../../src/shared/types'

const tempDirs: string[] = []

afterEach(async () => {
  for (const d of tempDirs.splice(0)) await rm(d, {recursive: true, force: true})
})

function mkSummary(slug: string, version = '0.1.0'): TeammateSummary {
  return {
    slug,
    title: `Title ${slug}`,
    summary: `Summary for ${slug}`,
    hue: 'mist',
    version,
    tags: ['code'],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: null,
    ratedCount: 0,
    taskCount: 0,
    updatedAt: 100,
  }
}

function mkDraft(id: string, tmSlug: string): DraftSummary {
  return {
    id,
    kind: 'train',
    tmSlug,
    memberTitle: `Title ${tmSlug}`,
    memberHue: 'mist',
    title: 'Draft one',
    baseVersion: '0.1.0',
    currentVersion: null,
    sourceSessionId: null,
    sourceSessionTitle: null,
    updatedAt: 10,
    changeSummary: [],
    itemCount: 1,
    added: 2,
    removed: 1,
    overlapCount: 0,
  }
}

function mkBinding(sessionId: string, tmSlug: string, kind: 'training' | 'chat' = 'training', purpose: 'train' | 'create' = 'train'): SessionBinding {
  return {sessionId, tmSlug, kind, purpose, title: `Session ${sessionId}`, activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 1}
}

function mkInv(childSessionId: string, segment: number, overrides: Partial<TaskInvocation> = {}): TaskInvocation {
  const now = Date.now()
  return {
    id: `inv-${childSessionId}-${segment}`,
    tmSlug: 'reviewer',
    tmVersion: '0.1.0',
    rootSessionId: 'root-1',
    childSessionId,
    childAgentName: 'agent-1',
    segment,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: 'task summary',
    startedAt: now,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: now,
    ...overrides,
  }
}

function makeFakeStore(rootDir = '/fake-root') {
  const modes = new Map<string, string>(),
    bindings = new Map<string, SessionBinding>(),
    summaries = new Map<string, TeammateSummary>(),
    activeSlugs = new Set<string>()
  const childBindings = new Map<string, {tmSlug: string; lastVersion: string}>()
  const latestByChild = new Map<string, TaskInvocation>(),
    invs = new Map<string, TaskInvocation>(),
    drafts = new Map<string, DraftSummary>()
  let segSeq = 0
  const putInv = (inv: TaskInvocation): TaskInvocation => {
    invs.set(inv.id, inv)
    const c = inv.childSessionId
    if (c !== null) {
      childBindings.set(c, {tmSlug: inv.tmSlug, lastVersion: inv.tmVersion})
      const prev = latestByChild.get(c)
      if (prev === undefined || inv.segment >= prev.segment) latestByChild.set(c, inv)
    }
    return inv
  }

  const settle = (id: string, opts: SettleOptions): TaskInvocation => {
    const found = invs.get(id)
    if (found === undefined) throw new Error(`inv missing ${id}`)
    return putInv(buildSettledInvocation(found, opts, Date.now()))
  }

  const store: CoordinatorStoreFace = {
    hasActiveTeammate: slug => activeSlugs.has(slug),
    getSessionBindingCached: id => bindings.get(id) ?? null,
    getSessionModeCached: id => modes.get(id) ?? 'auto',
    getTeammateSummaryCached: slug => summaries.get(slug) ?? null,
    getUnratedSettledForRoot: rootId => [...invs.values()].filter(i => i.rootSessionId === rootId && i.status !== 'running' && i.agentScore === null && i.userScore === null),
    getActiveVersion: slug => Promise.resolve(summaries.get(slug)?.version ?? '0.1.0'),
    saveInvocation: async inv => {
      putInv(inv)
    },
    getInvocation: id => Promise.resolve(invs.get(id) ?? null),
    rateByAgent: (id, score, comment) => {
      const cur = invs.get(id)
      if (cur === undefined) return Promise.reject(new Error('no inv'))
      const next = putInv({...cur, agentScore: score, agentComment: comment ?? null})
      return Promise.resolve({invocation: next, userScoreKept: next.userScore !== null})
    },
    findInvocationsByRoot: rootId => Promise.resolve([...invs.values()].filter(i => i.rootSessionId === rootId)),
    writeDraftForSession: () => Promise.reject(new Error('draft write not stubbed')),
    deleteDraftForSession: () => Promise.reject(new Error('draft delete not stubbed')),
    listActiveDraftForSession: () => Promise.resolve(null),
    readDraftPathForSession: (_id, p) => Promise.resolve({path: p, content: ''}),
    getChildBindingCached: id => childBindings.get(id) ?? null,
    getLatestSegmentByChildCached: id => latestByChild.get(id),
    appendChildSegment: input => {
      segSeq += 1
      const latest = latestByChild.get(input.childSessionId)
      const inv = mkInv(input.childSessionId, input.segment ?? (latest?.segment ?? 0) + 1, {
        id: `inv-seg-${segSeq}`,
        tmSlug: input.tmSlug,
        tmVersion: input.tmVersion,
        rootSessionId: input.rootSessionId,
        startEventIndex: input.startEventIndex ?? 0,
        taskSummary: input.taskSummary,
        childAgentName: input.childAgentName ?? null,
      })
      return Promise.resolve(putInv(inv))
    },
    settleInvocationSegment: req => Promise.resolve(settle(req.invocationId, req)),
    finishInvocationSegment: req =>
      Promise.resolve(
        settle(req.invocationId, {
          ...(req.events !== undefined ? {events: req.events} : {}),
          ...(req.endEventIndex !== undefined ? {endEventIndex: req.endEventIndex} : {}),
          status: mapTurnEndStatus(req.reasonKind),
        }),
      ),
    listTeammateSummariesCached: () => [...summaries.values()],
    getActiveDraftSummaryCached: id => {
      const draftId = bindings.get(id)?.activeDraftId ?? null
      return draftId === null ? null : (drafts.get(draftId) ?? null)
    },
    getVersionTreeDir: (slug, version) => join(rootDir, 'versions', slug, version, 'tree'),
  }

  return {store, modes, bindings, summaries, activeSlugs, childBindings, invs, drafts}
}

function makePusher<T>(arr: T[], makeD: () => () => void): (item: T) => () => void {
  return item => {
    arr.push(item)
    return makeD()
  }
}

function makeCtxRecorder() {
  const sections: SystemPromptSectionInput[] = []
  const contexts: SystemPromptSectionInput[] = []
  const skills: SkillRegistrationLike[] = []
  const restricts: ToolRestrictionLike[] = []
  const guards: Array<(exec: ToolGuardExecutionLike) => string | undefined> = []
  const registered: ToolDefinitionLike[] = []
  let disposed = 0
  let throwOnDispose = false
  const mkDisposer = (): (() => void) => () => {
    disposed += 1
    if (throwOnDispose) throw new Error('disposer failed')
  }
  const ctx: AgentCtxLike = {
    systemPrompt: {section: makePusher(sections, mkDisposer), context: makePusher(contexts, mkDisposer)},
    tools: {register: makePusher(registered, mkDisposer), restrict: makePusher(restricts, mkDisposer), guard: makePusher(guards, mkDisposer)},
    skills: {register: makePusher(skills, mkDisposer)},
  }
  return {
    ctx,
    sections,
    contexts,
    skills,
    restricts,
    guards,
    registered,
    disposedCount: () => disposed,
    setThrow: (v: boolean) => {
      throwOnDispose = v
    },
  }
}

function makeHostBus(opts: {returnDisposer?: boolean; withEmit?: boolean} = {}) {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const onCalls: Array<{event: string; opts: unknown}> = [],
    emitted: Array<{event: string; args: unknown[]}> = []
  const services: Record<string, unknown> = {}
  const bus: CoordinatorHostLike = {
    get: name => services[name],
    on: (event, cb, o) => {
      onCalls.push({event, opts: o})
      const list = handlers.get(event) ?? []
      list.push(cb)
      handlers.set(event, list)
      if (opts.returnDisposer === false) return
      return () => {
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter(h => h !== cb),
        )
      }
    },
    ...(opts.withEmit === false
      ? {}
      : {
          emit: (event: string, ...args: unknown[]) => {
            emitted.push({event, args})
          },
        }),
  }
  const fire = async (event: string, ...args: unknown[]): Promise<void> => {
    const list = handlers.get(event) ?? []
    await Promise.all(
      list.map(async h => {
        await h(...args)
      }),
    )
  }
  return {bus, handlers, onCalls, emitted, services, fire}
}

function mkLiveAgent(id: string, ctx: unknown, opts: {origin?: string; status?: string; cwd?: string} = {}): AgentLike {
  const hasHeader = opts.origin !== undefined || opts.cwd !== undefined
  return {
    id,
    session: {id, ...(hasHeader ? {header: {...(opts.origin !== undefined ? {origin: opts.origin} : {}), ...(opts.cwd !== undefined ? {cwd: opts.cwd} : {})}} : {})},
    ctx,
    ...(opts.status !== undefined ? {status: opts.status} : {}),
  }
}

function asSubagents(obj: unknown): SubagentsFace {
  return obj as SubagentsFace
}

describe('Coordinator init, synchronous prompt providers and root tools', () => {
  test('registers policy section, live context and 6 tools once with interpolate false and sync read-model callbacks', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    fs.summaries.set('reviewer', mkSummary('reviewer', '1.0.0'))
    fs.activeSlugs.add('reviewer')
    fs.bindings.set('train-s', {...mkBinding('train-s', 'reviewer', 'training', 'train'), activeDraftId: 'draft-1'})
    fs.drafts.set('draft-1', mkDraft('draft-1', 'reviewer'))
    fs.bindings.set('create-s', mkBinding('create-s', '', 'training', 'create'))
    fs.bindings.set('arch-s', mkBinding('arch-s', 'gone-tm', 'training', 'train'))
    fs.modes.set('off-s', 'off')
    fs.modes.set('auto-s', 'auto')
    fs.modes.set('pin-s', 'reviewer')
    fs.modes.set('ghost-s', 'ghost')
    fs.activeSlugs.add('ghost')

    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await coord.init()
    await coord.init()
    expect(rootPrompts.sections).toHaveLength(1)
    expect(rootPrompts.contexts).toHaveLength(1)
    expect(rootPrompts.registered.map(t => t.name)).toEqual(ALL_TM_TOOLS)
    expect(bus.onCalls.map(c => c.event)).toEqual(['agent/created', 'agent/disposed', 'subagent/start', 'subagent/end', 'session/event'])
    for (const c of bus.onCalls) expect(c.opts).toEqual({global: true})
    const sec = rootPrompts.sections[0]
    const ctxIn = rootPrompts.contexts[0]
    expect(sec.interpolate).toBe(false)
    expect(ctxIn.interpolate).toBe(false)
    expect(sec.order).toBe(140)
    expect(ctxIn.order).toBe(140)
    expect(typeof sec.text).toBe('function')
    const secText = (asm?: {session?: {id: string}; agent?: unknown}): string => (typeof sec.text === 'function' ? sec.text(asm) : sec.text)
    const ctxText = (asm?: {session?: {id: string}; agent?: unknown}): string => (typeof ctxIn.text === 'function' ? ctxIn.text(asm) : ctxIn.text)

    expect(secText({session: {id: 'train-s'}})).toContain('TeamMate training mode')
    expect(ctxText({session: {id: 'train-s'}})).toContain('Draft one')
    expect(ctxText({session: {id: 'create-s'}})).toContain('Guided creation interview')
    expect(ctxText({session: {id: 'arch-s'}})).toContain('Archived training')
    expect(secText({session: {id: 'arch-s'}})).toContain('Archived training')
    expect(secText({session: {id: 'off-s'}})).toBe('')
    expect(ctxText({session: {id: 'off-s'}})).toBe('')
    expect(secText({session: {id: 'auto-s'}})).toContain('auto mode')
    expect(ctxText({session: {id: 'auto-s'}})).toContain('reviewer')
    expect(secText({agent: {session: {id: 'pin-s'}}})).toContain('reviewer')
    expect(ctxText({agent: {session: {id: 'pin-s'}}})).toContain('Selected teammate card')
    expect(secText({session: {id: 'ghost-s'}})).toContain('ghost')
    expect(secText()).toContain('auto mode')
    expect(ctxText()).toContain('reviewer')
    await coord.dispose()
    await coord.init()
    expect(rootPrompts.sections).toHaveLength(1)
    expect(bus.handlers.get('agent/created') ?? []).toHaveLength(0)
  })

  test('default SegmentTracker in Coordinator uses sessions fallback readEvents and isAgentRunning via liveAgent', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const childCtx = makeCtxRecorder()
    fs.childBindings.set('c-sess', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const seed = mkInv('c-sess', 1, {startEventIndex: 0})
    await fs.store.saveInvocation(seed)
    const turnEnd = {type: 'turn/end', seq: 11, time: 110, data: {reason: {kind: 'completed'}}}
    const log: SessionEventLike[] = [{seq: 10, time: 100, type: 'turn/start', data: {turn: 1}}, turnEnd]
    const liveChild = mkLiveAgent('c-sess', childCtx.ctx, {status: 'idle'})
    const timers: Array<() => void> = []
    const coord = new Coordinator({
      ctx: bus.bus,
      store: fs.store,
      systemPrompt: rootPrompts.ctx.systemPrompt,
      tools: rootPrompts.ctx.tools,
      sessions: {get: id => (id === 'c-sess' ? {...liveChild.session, events: log} : undefined)},
      agents: {get: id => (id === 'c-sess' ? liveChild : undefined)},
      setTimeoutFn: cb => {
        timers.push(cb)
        return timers.length as unknown as ReturnType<typeof setTimeout>
      },
      clearTimeoutFn: () => {},
      readSnapshotTree: async () => ({'TEAMMATE.md': new TextEncoder().encode('---\nname: reviewer\ntitle: R\nsummary: S\nversion: 0.1.0\n---\nbody')}),
    })
    await coord.init()
    await bus.fire('session/event', {id: 'c-sess'}, turnEnd)
    expect(timers).toHaveLength(1)
    timers[0]()
    await new Promise(r => setTimeout(r, 15))
    const done = await fs.store.getInvocation(seed.id)
    expect(done?.status).toBe('completed')
    expect(done?.metrics?.turns).toBe(1)
    expect(log).toHaveLength(2)
    await coord.dispose()
  })
})

describe('Coordinator ToolDeps, spawnChild launcher and resolveChildSessionId', () => {
  function spawnReq(parent: AgentLike, agentOptions?: {model?: string; reasoningEffort?: string}) {
    return {
      tmSlug: 'reviewer',
      version: '0.1.0',
      childId: 'child-spawn-1',
      label: 'Reviewer',
      prompt: 'review this diff',
      parent,
      signal: new AbortController().signal,
      ...(agentOptions !== undefined ? {agentOptions} : {}),
    }
  }

  const defaultActivation = async (spec: StartActivationInput): Promise<{childId: string; name: string; result: Promise<{stopReason?: string}>}> => ({
    childId: spec.childId ?? '',
    name: 'agent-auto',
    result: Promise.resolve({stopReason: 'completed'}),
  })

  test('spawnViaSubagents maps StartActivationInput, agentOptions branches, prompt blocks and result stopReason', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const specs: StartActivationInput[] = []
    let resultPayload: {stopReason?: string} = {stopReason: 'completed'}
    const subagents = asSubagents({
      startActivation: async (spec: StartActivationInput) => {
        specs.push(spec)
        return {childId: spec.childId ?? '', name: 'agent-auto', messageId: 'm-1', result: Promise.resolve(resultPayload), dispose: async () => {}}
      },
    })
    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools, subagents})
    const parent = mkLiveAgent('root-p', {})

    const h1 = await coord.spawnChild(spawnReq(parent, {model: 'kimi-coding/k3.2-flash', reasoningEffort: 'high'}))
    expect(h1.childId).toBe('child-spawn-1')
    expect(h1.name).toBe('agent-auto')
    expect(await h1.result).toEqual({stopReason: 'completed'})
    expect(specs[0].provider).toBe('spawn')
    expect(specs[0].prompt).toEqual([{type: 'text', text: 'review this diff'}])
    expect(specs[0].delivery).toBe('parent')
    expect(specs[0].signal).toBeDefined()
    expect(Object.hasOwn(specs[0], 'name')).toBe(false)
    expect(specs[0].agentOptions).toEqual({provider: 'kimi-coding', model: 'k3.2-flash', reasoningEffort: 'high'})

    resultPayload = {}
    const h2 = await coord.spawnChild(spawnReq(parent, {model: 'plain-model'}))
    expect(await h2.result).toEqual({stopReason: undefined})
    expect(specs[1].agentOptions).toEqual({model: 'plain-model'})

    await coord.spawnChild(spawnReq(parent))
    expect(Object.hasOwn(specs[2], 'agentOptions')).toBe(false)
    await coord.spawnChild(spawnReq(parent, {model: ''}))
    expect(Object.hasOwn(specs[3], 'agentOptions')).toBe(false)
    await coord.spawnChild(spawnReq(parent, {reasoningEffort: 'low'}))
    expect(specs[4].agentOptions).toEqual({reasoningEffort: 'low'})
    await coord.dispose()

    const noSub = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await expect(noSub.spawnChild(spawnReq(parent))).rejects.toThrow('Subagent runtime service is unavailable')
    await noSub.dispose()
  })

  test('buildToolDeps binds createTeamToolDefinitions through runTeammate end-to-end including onSpawned/onSpawnSettled', async () => {
    const fs = makeFakeStore()
    fs.modes.set('root-1', 'auto')
    fs.activeSlugs.add('reviewer')
    fs.summaries.set('reviewer', {...mkSummary('reviewer', '1.2.0'), model: 'plain-m', reasoningEffort: 'medium'})
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const seenSpecs: StartActivationInput[] = []
    const subagents = asSubagents({
      startActivation: async (spec: StartActivationInput) => {
        seenSpecs.push(spec)
        return {childId: spec.childId ?? '', name: 'agent-9', result: new Promise(() => {})}
      },
    })
    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools, subagents, uuidFn: () => 'fixed-uuid-1', now: () => 123456})
    await coord.init()
    const td = coord.buildToolDeps()
    expect(td.now?.()).toBe(123456)
    expect(td.uuidFn?.()).toBe('fixed-uuid-1')
    const runTool = rootPrompts.registered.find(t => t.name === 'teammate_run')
    if (runTool === undefined) throw new Error('missing run tool')
    const parent = mkLiveAgent('root-1', {})
    const out = await runTool.execute({teammate: 'reviewer', prompt: 'do task'}, {agent: parent, signal: new AbortController().signal})
    expect(out).toContain('fixed-uuid-1')
    expect(seenSpecs).toHaveLength(1)
    expect(seenSpecs[0].agentOptions).toEqual({model: 'plain-m', reasoningEffort: 'medium'})
    expect(fs.store.getChildBindingCached('fixed-uuid-1')).toEqual({tmSlug: 'reviewer', lastVersion: '1.2.0'})

    td.onSpawnSettled('fixed-uuid-1', undefined)
    await new Promise(r => setTimeout(r, 10))
    const inv = await fs.store.getInvocation('inv-fixed-uuid-1')
    expect(inv?.status).toBe('completed')
    await coord.dispose()

    const custom = new Coordinator({
      ctx: bus.bus,
      store: fs.store,
      systemPrompt: rootPrompts.ctx.systemPrompt,
      tools: rootPrompts.ctx.tools,
      spawnChild: async req => ({childId: req.childId, name: 'custom-name', result: Promise.resolve({})}),
    })
    const ctd = custom.buildToolDeps()
    expect(ctd.now).toBeUndefined()
    expect(ctd.uuidFn).toBeUndefined()
    const ch = await custom.spawnChild({...spawnReq(parent), childId: 'custom-c'})
    expect(ch.name).toBe('custom-name')
    await custom.dispose()
  })

  test('active spawn controllers abort on dispose unless removed by agent/disposed or onSpawnSettled', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await coord.init()
    const td = coord.buildToolDeps()
    const ac1 = new AbortController()
    const ac2 = new AbortController()
    td.onSpawned('c-a', ac1, 'reviewer', '0.1.0')
    td.onSpawned('c-b', ac2, 'reviewer', '0.1.0')
    await bus.fire('agent/disposed', {agent: {id: 'c-a', session: {id: 'c-a'}}})
    await bus.fire('subagent/start', {id: 'c-b'})
    await bus.fire('subagent/start', {id: 123})
    await bus.fire('subagent/start', null)
    await coord.dispose()
    expect(ac1.signal.aborted).toBe(false)
    expect(ac2.signal.aborted).toBe(true)

    const coord2 = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    const td2 = coord2.buildToolDeps()
    const ac3 = new AbortController()
    td2.onSpawned('c-c', ac3, 'reviewer', '0.1.0')
    td2.onSpawnSettled('c-c', undefined)
    await new Promise(r => setTimeout(r, 5))
    await coord2.dispose()
    expect(ac3.signal.aborted).toBe(false)
  })

  test('resolveSubagentName default and override handle strings, empty, non-string, missing and throwing resolveName', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const base = {ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools}
    const caller = mkLiveAgent('caller', {})

    const cNoSub = new Coordinator(base)
    expect(await cNoSub.buildToolDeps().resolveChildSessionId?.(caller, 'a')).toBeNull()

    const cNoFn = new Coordinator({...base, subagents: asSubagents({startActivation: defaultActivation})})
    expect(await cNoFn.buildToolDeps().resolveChildSessionId?.(caller, 'a')).toBeNull()

    let lastSignal: AbortSignal | undefined
    const cOk = new Coordinator({
      ...base,
      subagents: asSubagents({
        startActivation: defaultActivation,
        resolveName: async (...args: unknown[]) => {
          lastSignal = args[2] as AbortSignal
          return 'child-session-9'
        },
      }),
    })
    expect(await cOk.buildToolDeps().resolveChildSessionId?.(caller, 'name')).toBe('child-session-9')
    expect(lastSignal).toBeInstanceOf(AbortSignal)

    const mkWithResolve = (fn: () => Promise<unknown>): Coordinator => new Coordinator({...base, subagents: asSubagents({startActivation: defaultActivation, resolveName: fn})})
    expect(
      await mkWithResolve(async () => '')
        .buildToolDeps()
        .resolveChildSessionId?.(caller, 'n'),
    ).toBeNull()
    expect(
      await mkWithResolve(async () => 42)
        .buildToolDeps()
        .resolveChildSessionId?.(caller, 'n'),
    ).toBeNull()
    expect(
      await mkWithResolve(async () => {
        throw new Error('unknown name')
      })
        .buildToolDeps()
        .resolveChildSessionId?.(caller, 'n'),
    ).toBeNull()
    expect(await new Coordinator({...base, resolveChildSessionId: async () => 'custom-id'}).buildToolDeps().resolveChildSessionId?.(caller, 'n')).toBe('custom-id')
  })
})

describe('Coordinator per-session tool policy, refreshAgentTools and host events', () => {
  test('applies role restrict and guard on non-child agents, handles re-entry, disposal and live guard role reads', async () => {
    const fs = makeFakeStore()
    fs.activeSlugs.add('reviewer')
    fs.bindings.set('train-r', mkBinding('train-r', 'reviewer', 'training', 'train'))
    fs.modes.set('off-r', 'off')
    fs.modes.set('auto-r', 'auto')
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await coord.init()

    const trainCtx = makeCtxRecorder()
    await bus.fire('agent/created', {agent: mkLiveAgent('train-r', trainCtx.ctx), source: 'spawn'})
    expect(trainCtx.restricts).toHaveLength(1)
    expect(trainCtx.restricts[0].deny).toEqual(expect.arrayContaining([...RUNTIME_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS]))
    expect(trainCtx.restricts[0].allow).toBeUndefined()
    expect(trainCtx.guards[0]({name: 'teammate_run'})).toBeDefined()
    expect(trainCtx.guards[0]({name: 'run_code'})).toBeUndefined()
    expect(trainCtx.guards[0]({name: 'send_message'})).toBeUndefined()

    const offCtx = makeCtxRecorder()
    await coord.handleAgentCreated({agent: mkLiveAgent('off-r', offCtx.ctx)})
    expect(offCtx.restricts[0].deny).toEqual(ALL_TM_TOOLS)
    expect(offCtx.restricts[0].deny).not.toContain('subagent')
    expect(offCtx.guards[0]({name: 'subagent'})).toBeUndefined()
    expect(offCtx.guards[0]({name: 'teammate_draft_read'})).toBeDefined()

    const autoSubCtx = makeCtxRecorder()
    await coord.handleAgentCreated(mkLiveAgent('auto-r', autoSubCtx.ctx, {origin: 'subagent'}))
    expect(autoSubCtx.restricts[0].deny).toEqual(expect.arrayContaining([...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS]))
    expect(autoSubCtx.guards[0]({name: 'subagent'})).toBeDefined()

    await coord.handleAgentCreated(mkLiveAgent('auto-r', autoSubCtx.ctx))
    expect(autoSubCtx.restricts).toHaveLength(2)
    expect(autoSubCtx.disposedCount()).toBe(2)
    expect(autoSubCtx.guards[1]({name: 'teammate_run'})).toBeUndefined()
    fs.modes.set('auto-r', 'off')
    expect(autoSubCtx.guards[1]({name: 'teammate_run'})).toBeDefined()
    expect(autoSubCtx.guards[1]({name: 'web_fetch'})).toBeUndefined()

    await bus.fire('agent/disposed', {agent: {session: {id: 'train-r'}}})
    expect(trainCtx.disposedCount()).toBe(2)
    await bus.fire('agent/disposed', {agent: {id: 'never-seen'}})
    await bus.fire('agent/disposed', null)
    await bus.fire('agent/disposed', {})
    await coord.dispose()
    expect(offCtx.disposedCount()).toBe(2)
    expect(autoSubCtx.disposedCount()).toBe(4)
  })

  test('handleAgentCreated guards malformed payloads and ctx facades without throwing', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const coord = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await coord.init()
    const noSection = {context: () => {}}
    const noTools = {restrict: () => {}}
    const baseCtx = {systemPrompt: {section: () => {}, context: () => {}}, tools: {restrict: () => {}, guard: () => {}}}
    for (const p of [
      null,
      42,
      {},
      {agent: 123},
      {id: 'only-id'},
      {id: 's1', session: {}},
      {id: 's2', session: {id: 's2'}, ctx: null},
      {id: 's3', session: {id: 's3'}, ctx: {}},
      {id: 's4', session: {id: 's4'}, ctx: {...baseCtx, tools: noTools}},
      {id: 's5', session: {id: 's5'}, ctx: {...baseCtx, systemPrompt: noSection}},
      {id: 's6', session: {id: 's6'}, ctx: {...baseCtx, skills: {}}},
      {id: 's7', session: {id: 's7'}, ctx: {...baseCtx, skills: 42}},
    ]) {
      await coord.handleAgentCreated(p)
    }
    await coord.dispose()
  })

  test('refreshAgentTools swaps per-session slot via getLiveAgent, handles absent live agent and emits tools/change', async () => {
    const fs = makeFakeStore()
    fs.modes.set('s-mode', 'off')
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const liveRec = makeCtxRecorder()
    let live: AgentLike | undefined = mkLiveAgent('s-mode', liveRec.ctx)
    let emitCount = 0
    const coord = new Coordinator({
      ctx: bus.bus,
      store: fs.store,
      systemPrompt: rootPrompts.ctx.systemPrompt,
      tools: rootPrompts.ctx.tools,
      getLiveAgent: id => (id === 's-mode' ? live : undefined),
      emitToolsChange: () => {
        emitCount += 1
      },
    })
    await coord.init()
    await coord.handleAgentCreated(mkLiveAgent('s-mode', liveRec.ctx))
    expect(liveRec.restricts[0].deny).toEqual(ALL_TM_TOOLS)

    fs.modes.set('s-mode', 'auto')
    coord.refreshAgentTools('s-mode')
    expect(liveRec.restricts).toHaveLength(2)
    expect(liveRec.restricts[1].deny).toEqual([...DRAFT_TOOLS, 'plugin_manager'])
    expect(liveRec.disposedCount()).toBe(2)
    expect(emitCount).toBe(1)

    live = undefined
    coord.onModeChanged('s-mode')
    expect(liveRec.disposedCount()).toBe(4)
    expect(emitCount).toBe(2)
    coord.refreshAgentTools('s-mode')
    expect(emitCount).toBe(3)

    live = {id: 's-mode', session: {id: 's-mode'}, ctx: {bad: true}} as unknown as AgentLike
    coord.refreshAgentTools('s-mode')
    expect(emitCount).toBe(4)

    await coord.dispose()
    coord.refreshAgentTools('s-mode')
    expect(emitCount).toBe(4)
  })

  test('refreshAgentTools default liveAgent resolution via agents face and ctx.get(agents), plus default emit', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const agentRec = makeCtxRecorder()
    const live = mkLiveAgent('via-agents', agentRec.ctx, {origin: 'subagent', status: 'running', cwd: '/tmp'})
    const agentsFace = {get: (id: string) => (id === 'via-agents' ? live : undefined)}
    const c1 = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools, agents: agentsFace})
    c1.refreshAgentTools('via-agents')
    expect(agentRec.restricts).toHaveLength(1)
    expect(agentRec.restricts[0].deny).toContain('subagent')
    expect(bus.emitted.map(e => e.event)).toContain('tools/change')
    c1.refreshAgentTools('missing')
    await c1.dispose()

    const ctxAgents = {get: (id: string) => (id === 'ctx-a' ? {id: 'ctx-a', session: {id: 'ctx-a', header: {}}, ctx: agentRec.ctx, status: 'idle'} : id === 'ctx-bad' ? 42 : undefined)}
    bus.services.agents = ctxAgents
    const c2 = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    c2.refreshAgentTools('ctx-a')
    expect(agentRec.restricts).toHaveLength(2)
    c2.refreshAgentTools('ctx-none')
    c2.refreshAgentTools('ctx-bad')
    await c2.dispose()

    bus.services.agents = null
    const c3 = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    c3.refreshAgentTools('anything')
    await c3.dispose()
    bus.services.agents = {}
    const c4 = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    c4.refreshAgentTools('anything')
    await c4.dispose()

    const busNoEmit = makeHostBus({withEmit: false, returnDisposer: false})
    const c5 = new Coordinator({ctx: busNoEmit.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools})
    await c5.init()
    c5.refreshAgentTools('nobody')
    await c5.dispose()
  })

  test('safeDispose isolates throwing disposers and host event errors flow into onError via fireAndForget', async () => {
    const fs = makeFakeStore()
    const rootPrompts = makeCtxRecorder()
    rootPrompts.setThrow(true)
    const bus = makeHostBus()
    const errors: unknown[] = []
    const failingSegments = {
      handleSubagentEnd: () => Promise.reject(new Error('sub end fail')),
      handleSpawnSettled: () => Promise.reject(new Error('spawn settled fail')),
      handleSessionEvent: () => Promise.reject(new Error('session event fail')),
      dispose: () => {},
    } as unknown as SegmentTracker
    const coord = new Coordinator({
      ctx: bus.bus,
      store: fs.store,
      systemPrompt: rootPrompts.ctx.systemPrompt,
      tools: rootPrompts.ctx.tools,
      segments: failingSegments,
      onError: err => {
        errors.push(err)
      },
    })
    await coord.init()
    await bus.fire('subagent/end', {id: 'x1', stopReason: 'completed'})
    await bus.fire('subagent/end', {id: 'x1'})
    await bus.fire('subagent/end', null)
    await bus.fire('subagent/end', {id: 99})
    await bus.fire('session/event', {id: 'x1'}, {seq: 1, type: 'user/message'})
    await bus.fire('subagent/end', {id: 'x1', stopReason: 5})
    coord.buildToolDeps().onSpawnSettled('x1', new Error('tool err'))
    await new Promise(r => setTimeout(r, 15))
    expect(errors.length).toBeGreaterThanOrEqual(4)
    await coord.dispose()

    const noOnError = new Coordinator({ctx: bus.bus, store: fs.store, systemPrompt: rootPrompts.ctx.systemPrompt, tools: rootPrompts.ctx.tools, segments: failingSegments})
    await noOnError.init()
    await bus.fire('session/event', {id: 'x1'}, {seq: 2, type: 'user/message'})
    noOnError.buildToolDeps().onSpawnSettled('x2')
    await new Promise(r => setTimeout(r, 15))
    await noOnError.dispose()
  })
})

describe('Coordinator with real TeammateStore end-to-end', () => {
  test('real store mode change, run/rate tools, real fs child snapshot injection and clean dispose', async () => {
    const rootDir = await mkdtemp(join(tmpdir(), 'tm-coord-real-'))
    tempDirs.push(rootDir)
    let coordRef: Coordinator | null = null
    const store = new TeammateStore(rootDir, {
      onModeChange: sid => {
        coordRef?.onModeChanged(sid)
      },
    })
    await store.init()
    const created = await store.createQuick({title: 'Reviewer Pro', summary: 'Finds bugs', model: 'prov/mod-x'})
    const rootPrompts = makeCtxRecorder()
    const bus = makeHostBus()
    const specs: StartActivationInput[] = []
    let finishChild: ((v: {stopReason?: string}) => void) | undefined
    const childRec = makeCtxRecorder()
    const rootLiveRec = makeCtxRecorder()
    const childAgent: AgentLike = {id: '', session: {id: '', header: {origin: 'subagent', cwd: rootDir}}, ctx: childRec.ctx}
    const subagents = asSubagents({
      startActivation: async (spec: StartActivationInput) => {
        specs.push(spec)
        childAgent.id = spec.childId ?? ''
        childAgent.session.id = spec.childId ?? ''
        await bus.fire('agent/created', {agent: childAgent, source: 'spawn'})
        return {
          childId: spec.childId ?? '',
          name: 'real-agent',
          result: new Promise<{stopReason?: string}>(resolve => {
            finishChild = resolve
          }),
        }
      },
    })
    const realStoreFace: CoordinatorStoreFace = store
    const coord = new Coordinator({
      ctx: bus.bus,
      store: realStoreFace,
      systemPrompt: rootPrompts.ctx.systemPrompt,
      tools: rootPrompts.ctx.tools,
      subagents,
      getLiveAgent: id => (id === 'root-live' ? mkLiveAgent('root-live', rootLiveRec.ctx) : undefined),
    })
    coordRef = coord
    await coord.init()

    const rootAgent = mkLiveAgent('root-live', rootLiveRec.ctx)
    const runTool = rootPrompts.registered.find(t => t.name === 'teammate_run')
    const rateTool = rootPrompts.registered.find(t => t.name === 'teammate_rate')
    if (runTool === undefined || rateTool === undefined) throw new Error('missing tm tools')
    const runOut = await runTool.execute({teammate: created.slug, prompt: 'inspect module'}, {agent: rootAgent, signal: new AbortController().signal})
    expect(runOut).toContain(created.version)
    expect(childRec.restricts).toHaveLength(1)
    expect(childRec.restricts[0].deny).toContain('teammate_run')
    expect(childRec.restricts[0].deny).toContain('subagent')
    expect(childRec.restricts[0].deny).not.toContain('run_code')
    expect(childRec.sections.some(s => s.name.includes('block:identity'))).toBe(true)

    await store.setSessionMode({sessionId: 'root-live', mode: 'off'})
    expect(rootLiveRec.restricts).toHaveLength(1)
    expect(rootLiveRec.restricts[0].deny).toEqual(ALL_TM_TOOLS)

    if (finishChild !== undefined) finishChild({stopReason: 'completed'})
    await new Promise(r => setTimeout(r, 20))
    const tasks = await store.findInvocationsByChild(childAgent.session.id)
    expect(tasks).toHaveLength(1)
    expect(tasks[0].status).toBe('completed')

    await store.setSessionMode({sessionId: 'root-live', mode: 'auto'})
    const rateOut = await rateTool.execute({score: 8, comment: 'clean review', invocationId: tasks[0].id}, {agent: rootAgent, signal: new AbortController().signal})
    expect(rateOut).toContain('8')
    expect((await store.getInvocation(tasks[0].id))?.agentScore).toBe(8)

    await coord.dispose()
    expect(childRec.disposedCount()).toBeGreaterThan(0)
    const afterDisposeCount = rootLiveRec.disposedCount()
    await coord.dispose()
    expect(rootLiveRec.disposedCount()).toBe(afterDisposeCount)

    const root2 = makeCtxRecorder()
    const coord2 = new Coordinator({ctx: bus.bus, store, systemPrompt: root2.ctx.systemPrompt, tools: root2.ctx.tools, subagents})
    await coord2.init()
    expect(root2.registered).toHaveLength(6)
    await coord2.dispose()
    store.dispose()
    expect(specs).toHaveLength(1)
  })
})

test('teammate_rate immediately after subagent/end bridge settles and records 10 instead of failing still running', async () => {
  const fs = makeFakeStore()
  fs.modes.set('root-1', 'auto')
  const childId = 'child-race-e2e'
  const invId = `inv-${childId}`
  await fs.store.saveInvocation({
    id: invId,
    tmSlug: 'reviewer',
    tmVersion: '0.1.0',
    rootSessionId: 'root-1',
    childSessionId: childId,
    childAgentName: 'agent-1',
    segment: 1,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: 'review snippet',
    startedAt: Date.now() - 100,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: Date.now() - 100,
  })
  const rootPrompts = makeCtxRecorder()
  const bus = makeHostBus()
  const coord = new Coordinator({
    ctx: bus.bus,
    store: fs.store,
    systemPrompt: rootPrompts.ctx.systemPrompt,
    tools: rootPrompts.ctx.tools,
    sessionQuery: {
      readSession: async () => {
        await new Promise(r => setTimeout(r, 40))
        return {events: []}
      },
    },
  })
  await coord.init()
  try {
    await bus.fire('subagent/start', {id: childId})
    const td = coord.buildToolDeps()
    expect(td.isSessionRunning?.(childId)).toBe(true)
    await bus.fire('subagent/end', {id: childId, stopReason: 'completed'})
    expect(fs.invs.get(invId)?.status).toBe('running')
    expect(td.isSessionRunning?.(childId)).toBe(false)
    expect(td.isSessionRunning?.('never-seen-child')).toBe(false)
    const parent = mkLiveAgent('root-1', {})
    const out = await rateTeammate({score: 10, comment: 'accurate single-sentence review', invocationId: invId}, {agent: parent, signal: new AbortController().signal}, td)
    expect(out).toContain('score 10')
    const after = await fs.store.getInvocation(invId)
    expect(after?.status).toBe('completed')
    expect(after?.agentScore).toBe(10)
    expect(after?.agentComment).toBe('accurate single-sentence review')
  } finally {
    await coord.dispose()
  }
})
