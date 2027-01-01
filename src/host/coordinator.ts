import type {DraftSummary, SessionBinding, TeammateSummary} from '../shared/types'
import {applyChildRegistrationPlan, buildChildRegistrationPlan, makeCompositeDisposer, type ChildCtxLike} from './childInject'
import type {
  AgentLike,
  AgentsFace,
  SessionQueryFace,
  SessionsHostFace,
  SkillsFace,
  StartActivationInput,
  StartActivationOptionsLike,
  SubagentActivationLike,
  SubagentsFace,
  SystemPromptFace,
  ToolsFace,
} from './dshTypes'
import {readTreeFromDir, type CapabilityTree} from './fsTree'
import {liveContextFor, policyTextFor, sessionIdOf, type LiveContextArgs} from './prompts'
import {resolveSessionRole, type ResolvedRole} from './role'
import {SegmentTracker, type SegmentStoreFace, type TimerHandle} from './segments'
import type {SpawnActivationHandle, SpawnRequest, ToolDeps, ToolStoreFace} from './toolExec'
import {createTeamToolDefinitions, modeRestrictFilterForRole, policyGuardDenial} from './tools'

export interface AgentCtxLike {
  systemPrompt: SystemPromptFace
  tools: ToolsFace
  skills?: SkillsFace
}

export interface CoordinatorHostLike {
  get(name: string): unknown
  on(event: string, cb: (...args: unknown[]) => unknown, opts?: unknown): unknown
  emit?(event: string, ...args: unknown[]): unknown
}

export interface CoordinatorStoreFace extends ToolStoreFace, SegmentStoreFace {
  listTeammateSummariesCached(): TeammateSummary[]
  getActiveDraftSummaryCached(sessionId: string): DraftSummary | null
  getVersionTreeDir(slug: string, version: string): string
  getWorkingTreeDir?(slug: string): string
  getActiveTree?(slug: string): Promise<CapabilityTree>
  recordChildEpochVersion?(childSessionId: string, tmSlug: string, version: string): void
  recordDraftWarning?(slug: string, warning: string): void
}

export interface CoordinatorDeps {
  ctx: CoordinatorHostLike
  store: CoordinatorStoreFace
  systemPrompt: SystemPromptFace
  tools: ToolsFace
  skillsRoot?: SkillsFace
  agents?: AgentsFace
  subagents?: SubagentsFace
  sessions?: SessionsHostFace
  sessionQuery?: SessionQueryFace
  getLiveAgent?: (sessionId: string) => AgentLike | undefined
  emitToolsChange?: () => void
  spawnChild?: (req: SpawnRequest) => Promise<SpawnActivationHandle>
  resolveChildSessionId?: (caller: AgentLike, name: string) => Promise<string | null | undefined>
  readSnapshotTree?: (slug: string, version: string) => Promise<CapabilityTree>
  readExternalFile?: (path: string) => Promise<Uint8Array | null>
  existsExternal?: (path: string, kind: 'file' | 'dir') => Promise<boolean>
  onError?: (err: unknown) => void
  setTimeoutFn?: (cb: () => void, ms: number) => TimerHandle
  clearTimeoutFn?: (handle: TimerHandle) => void
  turnSettleMs?: number
  now?: () => number
  uuidFn?: () => string
  segments?: SegmentTracker
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function safeDispose(d: () => void): void {
  try {
    d()
  } catch (err) {
    void err
  }
}

function agentRecordOf(payload: unknown): Record<string, unknown> | null {
  const outer = asRecord(payload)
  if (outer === null) return null
  return asRecord(outer.agent) ?? outer
}

function sessionIdOfAgentRecord(rec: Record<string, unknown> | null): string | null {
  if (rec === null) return null
  const session = asRecord(rec.session)
  const sid = session?.id
  if (typeof sid === 'string') return sid
  return typeof rec.id === 'string' ? rec.id : null
}

function narrowAgent(value: unknown): AgentLike | null {
  const rec = agentRecordOf(value)
  if (rec === null) return null
  const session = asRecord(rec.session)
  if (session === null || typeof session.id !== 'string') return null
  if (asRecord(rec.ctx) === null) return null
  const header = asRecord(session.header)
  return {
    id: typeof rec.id === 'string' ? rec.id : session.id,
    session: {
      id: session.id,
      ...(header !== null ? {header: {...(typeof header.origin === 'string' ? {origin: header.origin} : {}), ...(typeof header.cwd === 'string' ? {cwd: header.cwd} : {})}} : {}),
    },
    ctx: rec.ctx,
    ...(typeof rec.status === 'string' ? {status: rec.status} : {}),
  }
}

function getScopedService(ctx: unknown, name: string): unknown {
  const rec = asRecord(ctx)
  if (rec === null) return undefined
  try {
    if (typeof rec.get === 'function') return (ctx as {get: (n: string) => unknown}).get(name)
  } catch (err) {
    void err
    return undefined
  }
  return rec[name]
}

function narrowAgentCtx(value: unknown): AgentCtxLike | null {
  const sp = asRecord(getScopedService(value, 'systemPrompt'))
  if (sp === null || typeof sp.section !== 'function' || typeof sp.context !== 'function') return null
  const tl = asRecord(getScopedService(value, 'tools'))
  if (tl === null || typeof tl.restrict !== 'function' || typeof tl.guard !== 'function') return null
  const out: AgentCtxLike = {systemPrompt: sp as unknown as SystemPromptFace, tools: tl as unknown as ToolsFace}
  const rawSkills: unknown = getScopedService(value, 'skills')
  if (rawSkills !== undefined) {
    const sk = asRecord(rawSkills)
    if (sk === null || typeof sk.register !== 'function') return null
    out.skills = sk as unknown as SkillsFace
  }
  return out
}

function agentOptionsForSpawn(raw?: {model?: string; reasoningEffort?: string}): StartActivationOptionsLike | undefined {
  if (raw === undefined) return
  const opts: StartActivationOptionsLike = {}
  if (raw.model !== undefined && raw.model !== '') {
    const slash = raw.model.indexOf('/')
    if (slash > 0) {
      opts.provider = raw.model.slice(0, slash)
      opts.model = raw.model.slice(slash + 1)
    } else {
      opts.model = raw.model
    }
  }
  if (raw.reasoningEffort !== undefined) opts.reasoningEffort = raw.reasoningEffort
  return Object.keys(opts).length === 0 ? undefined : opts
}

export class Coordinator {
  readonly segments: SegmentTracker
  private readonly deps: CoordinatorDeps
  private readonly rootDisposers: Array<() => void> = []
  private readonly childDisposers = new Map<string, () => void>()
  private readonly childCleanupSet = new Set<() => void>()
  private readonly modeSlots = new Map<string, () => void>()
  private readonly activeSpawns = new Map<string, {controller: AbortController; tmSlug: string; version: string; dispose?: () => Promise<void>}>()
  private readonly activeChildRuns = new Set<string>()
  private initialized = false
  private disposed = false

  constructor(deps: CoordinatorDeps) {
    this.deps = deps
    this.segments =
      deps.segments ??
      new SegmentTracker({
        store: deps.store,
        sessionQuery: deps.sessionQuery,
        readEvents: deps.sessionQuery === undefined ? id => Promise.resolve(deps.sessions?.get(id)?.events ?? []) : undefined,
        isAgentRunning: id => this.activeChildRuns.has(id) || this.liveAgent(id)?.status === 'running',
        setTimeoutFn: deps.setTimeoutFn,
        clearTimeoutFn: deps.clearTimeoutFn,
        turnSettleMs: deps.turnSettleMs,
      })
  }

  init(): Promise<void> {
    if (this.initialized || this.disposed) return Promise.resolve()
    this.initialized = true
    this.rootDisposers.push(
      this.deps.systemPrompt.section({name: 'dsh-teammate:policy', order: 140, interpolate: false, text: asm => policyTextFor(this.roleForSession(sessionIdOf(asm)))}),
      this.deps.systemPrompt.context({name: 'dsh-teammate:live', order: 140, interpolate: false, text: asm => liveContextFor(this.liveContextArgs(sessionIdOf(asm) ?? ''))}),
    )
    const toolDeps = this.buildToolDeps()
    for (const def of createTeamToolDefinitions(toolDeps)) {
      this.rootDisposers.push(this.deps.tools.register(def))
    }
    this.onHost('agent/created', payload => this.handleAgentCreated(payload))
    this.onHost('agent/disposed', payload => {
      this.handleAgentDisposed(payload)
    })
    this.onHost('subagent/start', info => {
      const rec = asRecord(info)
      if (rec === null || typeof rec.id !== 'string') return
      this.activeChildRuns.add(rec.id)
    })
    this.onHost('subagent/end', info => {
      const rec = asRecord(info)
      if (rec === null || typeof rec.id !== 'string') return
      this.activeChildRuns.delete(rec.id)
      const stop = typeof rec.stopReason === 'string' ? rec.stopReason : undefined
      this.fireAndForget(this.segments.handleSubagentEnd(rec.id, stop))
    })
    this.onHost('session/event', (session, event) => {
      this.fireAndForget(this.segments.handleSessionEvent(session, event))
    })
    return Promise.resolve()
  }

  buildToolDeps(): ToolDeps {
    return {
      store: this.deps.store,
      spawnChild: req => this.spawnChild(req),
      onSpawned: (childId, controller, tmSlug, version, dispose) => {
        this.activeSpawns.set(childId, {controller, tmSlug, version, ...(dispose !== undefined ? {dispose} : {})})
      },
      onSpawnSettled: (childId, error) => {
        this.activeSpawns.delete(childId)
        this.fireAndForget(this.segments.handleSpawnSettled(childId, error))
      },
      resolveChildSessionId: this.deps.resolveChildSessionId ?? ((caller, name) => this.resolveSubagentName(caller, name)),
      isSessionRunning: id => this.activeChildRuns.has(id) || this.liveAgent(id)?.status === 'running',
      settleChildNow: childId => this.segments.handleSubagentEnd(childId),
      ...(this.deps.now !== undefined ? {now: this.deps.now} : {}),
      ...(this.deps.uuidFn !== undefined ? {uuidFn: this.deps.uuidFn} : {}),
    }
  }

  spawnChild(req: SpawnRequest): Promise<SpawnActivationHandle> {
    if (this.deps.spawnChild !== undefined) return this.deps.spawnChild(req)
    return this.spawnViaSubagents(req)
  }

  onModeChanged(sessionId: string): void {
    this.refreshAgentTools(sessionId)
  }

  refreshAgentTools(sessionId: string): void {
    if (this.disposed) return
    const live = this.liveAgent(sessionId)
    const agent = live === undefined ? null : narrowAgent(live)
    const ctx = agent === null ? null : narrowAgentCtx(agent.ctx)
    if (agent === null || ctx === null) {
      this.clearModeSlot(sessionId)
      this.emitToolsChange()
      return
    }
    const isSubagent = agent.session.header?.origin === 'subagent'
    this.applyModeSlot(sessionId, ctx, isSubagent)
    this.emitToolsChange()
  }

  async handleAgentCreated(payload: unknown): Promise<void> {
    if (this.disposed) return
    try {
      const rec = agentRecordOf(payload)
      const sessionId = sessionIdOfAgentRecord(rec)
      if (rec === null || sessionId === null) return
      const agent = narrowAgent(rec)
      const ctx = narrowAgentCtx(rec.ctx)
      if (agent === null || ctx === null) return
      this.cleanupChild(sessionId)
      const binding = this.deps.store.getChildBindingCached(sessionId)
      if (binding !== null) {
        try {
          const latestSeg = this.deps.store.getLatestSegmentByChildCached(sessionId)
          const freshSpawn = latestSeg?.segment === 1 && latestSeg.status === 'running'
          let version = binding.lastVersion
          if (!freshSpawn) {
            try {
              version = await this.deps.store.getActiveVersion(binding.tmSlug)
            } catch (err) {
              void err
            }
          }
          this.deps.store.recordChildEpochVersion?.(sessionId, binding.tmSlug, version)
          await this.injectTmChild(sessionId, agent.session.header?.cwd, ctx, {tmSlug: binding.tmSlug, lastVersion: version})
        } catch (err) {
          this.deps.onError?.(err)
          this.applyModeSlot(sessionId, ctx, true)
        }
        return
      }
      this.applyModeSlot(sessionId, ctx, agent.session.header?.origin === 'subagent')
    } catch (err) {
      this.deps.onError?.(err)
    }
  }

  handleAgentDisposed(payload: unknown): void {
    const sessionId = sessionIdOfAgentRecord(agentRecordOf(payload))
    if (sessionId === null) return
    this.cleanupChild(sessionId)
    this.clearModeSlot(sessionId)
    this.activeSpawns.delete(sessionId)
    this.activeChildRuns.delete(sessionId)
  }

  dispose(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    this.disposed = true
    const pending: Promise<void>[] = []
    for (const entry of this.activeSpawns.values()) {
      entry.controller.abort()
      if (entry.dispose !== undefined) {
        const disp = entry.dispose
        pending.push(
          Promise.resolve()
            .then(() => disp())
            .then(
              () => {},
              () => {},
            ),
        )
      }
    }
    this.activeSpawns.clear()
    this.activeChildRuns.clear()
    for (const d of [...this.childCleanupSet]) safeDispose(d)
    this.childCleanupSet.clear()
    this.childDisposers.clear()
    for (const d of [...this.modeSlots.values()]) safeDispose(d)
    this.modeSlots.clear()
    for (const d of this.rootDisposers.splice(0)) safeDispose(d)
    this.segments.dispose()
    return Promise.allSettled(pending).then(() => {})
  }

  private onHost(event: string, cb: (...args: unknown[]) => unknown): void {
    const ret = this.deps.ctx.on(event, cb, {global: true})
    if (typeof ret === 'function') this.rootDisposers.push(ret as () => void)
  }

  private roleForSession(sessionId: string | undefined): ResolvedRole {
    const id = sessionId ?? ''
    return resolveSessionRole(this.deps.store.getSessionBindingCached(id), this.deps.store.getSessionModeCached(id), slug => this.deps.store.hasActiveTeammate(slug))
  }

  private liveContextArgs(id: string): LiveContextArgs {
    const role = this.roleForSession(id)
    const binding: SessionBinding | null = this.deps.store.getSessionBindingCached(id)
    const slug = role.kind === 'normal' && role.mode !== 'off' && role.mode !== 'auto' ? role.mode : null
    const selectedSummary = slug === null ? null : this.deps.store.getTeammateSummaryCached(slug)
    return {
      role,
      binding,
      teammates: this.deps.store.listTeammateSummariesCached(),
      selectedSummary,
      draft: this.deps.store.getActiveDraftSummaryCached(id),
      unratedSettled: this.deps.store.getUnratedSettledForRoot(id),
    }
  }

  private applyModeSlot(sessionId: string, ctx: AgentCtxLike, isSubagent: boolean): void {
    this.clearModeSlot(sessionId)
    const disposers: Array<() => void> = []
    const filter = modeRestrictFilterForRole(this.roleForSession(sessionId), isSubagent)
    if (filter !== null) disposers.push(ctx.tools.restrict(filter))
    disposers.push(ctx.tools.guard(exec => policyGuardDenial(exec.name, this.roleForSession(sessionId), isSubagent)))
    this.modeSlots.set(sessionId, makeCompositeDisposer(disposers))
  }

  private clearModeSlot(sessionId: string): void {
    const prev = this.modeSlots.get(sessionId)
    if (prev === undefined) return
    this.modeSlots.delete(sessionId)
    safeDispose(prev)
  }

  private cleanupChild(sessionId: string): void {
    const d = this.childDisposers.get(sessionId)
    if (d === undefined) return
    this.childDisposers.delete(sessionId)
    this.childCleanupSet.delete(d)
    safeDispose(d)
  }

  private async injectTmChild(sessionId: string, cwd: string | undefined, ctx: ChildCtxLike, binding: {tmSlug: string; lastVersion: string}): Promise<void> {
    let versionTreeDir = this.deps.store.getVersionTreeDir(binding.tmSlug, binding.lastVersion)
    let tree: CapabilityTree | null = null
    try {
      tree = await this.readSnapshotTree(binding.tmSlug, binding.lastVersion, versionTreeDir)
    } catch (err) {
      void err
    }
    if (this.disposed) return
    if (tree === null || !Object.hasOwn(tree, 'TEAMMATE.md')) {
      let working: CapabilityTree | null = null
      try {
        working = this.deps.store.getActiveTree !== undefined ? await this.deps.store.getActiveTree(binding.tmSlug) : null
      } catch (err) {
        void err
      }
      if (working !== null && Object.hasOwn(working, 'TEAMMATE.md')) {
        tree = working
        if (this.deps.store.getWorkingTreeDir !== undefined) versionTreeDir = this.deps.store.getWorkingTreeDir(binding.tmSlug)
        const msg = `Snapshot ${binding.tmSlug}@${binding.lastVersion} missing; injected working tree for child epoch`
        this.deps.store.recordDraftWarning?.(binding.tmSlug, msg)
        this.deps.onError?.(new Error(msg))
      } else {
        this.deps.store.recordDraftWarning?.(binding.tmSlug, `Snapshot and working tree unavailable for ${binding.tmSlug}; child tool access restricted`)
        this.applyModeSlot(sessionId, ctx, true)
        this.deps.onError?.(new Error(`Cannot load teammate package tree for ${binding.tmSlug}`))
        return
      }
    }
    const plan = await buildChildRegistrationPlan({
      slug: binding.tmSlug,
      version: binding.lastVersion,
      versionTreeDir,
      tree,
      cwd,
      readExternalFile: this.deps.readExternalFile,
      ...(this.deps.existsExternal !== undefined ? {existsExternal: this.deps.existsExternal} : {}),
    })
    if (this.isDisposedNow()) return
    const disposePlan = applyChildRegistrationPlan(ctx, plan)
    this.childDisposers.set(sessionId, disposePlan)
    this.childCleanupSet.add(disposePlan)
  }

  private readSnapshotTree(slug: string, version: string, versionTreeDir: string): Promise<CapabilityTree> {
    if (this.deps.readSnapshotTree !== undefined) return this.deps.readSnapshotTree(slug, version)
    return readTreeFromDir(versionTreeDir)
  }

  private async spawnViaSubagents(req: SpawnRequest): Promise<SpawnActivationHandle> {
    const sub = this.deps.subagents
    if (sub === undefined) throw new Error('Subagent runtime service is unavailable')
    const agentOptions = agentOptionsForSpawn(req.agentOptions)
    const spec: StartActivationInput = {
      provider: 'spawn',
      parent: req.parent,
      childId: req.childId,
      label: req.label,
      prompt: [{type: 'text', text: req.prompt}],
      delivery: 'parent',
      signal: req.signal,
      ...(agentOptions !== undefined ? {agentOptions} : {}),
    }
    const act: SubagentActivationLike = await sub.startActivation(spec)
    const actDispose = act.dispose
    return {childId: act.childId, name: act.name, result: act.result.then(r => ({stopReason: r.stopReason})), ...(actDispose !== undefined ? {dispose: () => actDispose.call(act)} : {})}
  }

  private async resolveSubagentName(caller: AgentLike, name: string): Promise<string | null> {
    const sub = this.deps.subagents
    if (sub === undefined) return null
    const fn = (sub as unknown as Record<string, unknown>).resolveName
    if (typeof fn !== 'function') return null
    const call = fn as (this: unknown, caller: unknown, name: string, signal: AbortSignal) => unknown
    try {
      const value = await call.call(sub, caller, name, AbortSignal.timeout(5000))
      return typeof value === 'string' && value !== '' ? value : null
    } catch (err) {
      void err
      return null
    }
  }

  private isDisposedNow(): boolean {
    return this.disposed
  }

  private liveAgent(sessionId: string): AgentLike | undefined {
    if (this.deps.getLiveAgent !== undefined) return this.deps.getLiveAgent(sessionId)
    if (this.deps.agents !== undefined) return this.deps.agents.get(sessionId)
    const fromCtx = this.deps.ctx.get('agents')
    const rec = asRecord(fromCtx)
    const getRaw = rec?.get
    if (typeof getRaw === 'function') {
      const getFn = getRaw as (this: unknown, id: string) => unknown
      const found = narrowAgent(getFn.call(fromCtx, sessionId))
      if (found === null) return
      return found
    }
  }

  private emitToolsChange(): void {
    if (this.deps.emitToolsChange !== undefined) {
      this.deps.emitToolsChange()
      return
    }
    this.deps.ctx.emit?.('tools/change')
  }

  private fireAndForget(task: Promise<unknown>): void {
    void task.catch((err: unknown) => {
      this.deps.onError?.(err)
    })
  }
}
