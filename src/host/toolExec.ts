import {randomUUID} from 'node:crypto'
import {LIMITS} from '../shared/constants'
import type {DraftDetailDto, SessionBinding, TaskInvocation, TeammateSummary} from '../shared/types'
import type {AgentLike, ToolRunContextLike} from './dshTypes'
import {errorMessage, StoreError} from './errors'
import {resolveSessionRole, toolPolicyForRole, type ResolvedRole} from './role'
import type {DraftWriteSummary} from './storeDrafts'
import {asObject, assertAllowedKeys, optString, reqString, validateScore} from './validate'

export interface ToolStoreFace {
  hasActiveTeammate(slug: string): boolean
  getSessionBindingCached(sessionId: string): SessionBinding | null
  getSessionModeCached(sessionId: string): string
  getTeammateSummaryCached(slug: string): TeammateSummary | null
  getUnratedSettledForRoot(rootSessionId: string): TaskInvocation[]
  getActiveVersion(slug: string): Promise<string>
  saveInvocation(inv: TaskInvocation): Promise<void>
  getInvocation(id: string): Promise<TaskInvocation | null>
  rateByAgent(invocationId: string, score: number, comment: string | undefined, rootSessionId: string): Promise<{invocation: TaskInvocation; userScoreKept: boolean}>
  findInvocationsByRoot(rootSessionId: string): Promise<TaskInvocation[]>
  writeDraftForSession(sessionId: string, path: string, content: string, reason?: string, draftTitle?: string): Promise<DraftWriteSummary>
  deleteDraftForSession(sessionId: string, path: string, reason?: string): Promise<DraftWriteSummary>
  listActiveDraftForSession(sessionId: string): Promise<DraftDetailDto | null>
  readDraftPathForSession(sessionId: string, relPath: string): Promise<{path: string; content: string}>
}

export interface SpawnRequest {
  tmSlug: string
  version: string
  childId: string
  label: string
  prompt: string
  agentOptions?: {model?: string; reasoningEffort?: string}
  parent: AgentLike
  signal: AbortSignal
}

export interface SpawnActivationHandle {
  childId: string
  name: string
  result: Promise<{stopReason?: string}>
  dispose?: () => Promise<void>
}

export interface ToolExecutorDeps {
  store: ToolStoreFace
  spawnChild: (req: SpawnRequest) => Promise<SpawnActivationHandle>
  onSpawned: (childId: string, controller: AbortController, tmSlug: string, version: string, dispose?: () => Promise<void>) => void
  onSpawnSettled: (childId: string, error?: unknown) => void
  uuidFn?: () => string
  now?: () => number
  resolveChildSessionId?: (caller: AgentLike, name: string) => Promise<string | null | undefined>
  isSessionRunning?: (sessionId: string) => boolean
  settleChildNow?: (childId: string) => Promise<void>
  sleepFn?: (ms: number) => Promise<void>
  rateSettleWaitMs?: number
  ratePollMs?: number
}

export type ToolDeps = ToolExecutorDeps

function fail(code: string, message: string): never {
  throw new StoreError(code, message)
}

function defaultUuid(): string {
  return randomUUID()
}

function defaultNow(): number {
  return Date.now()
}

const RATE_SETTLE_WAIT_MS = 8000
const RATE_SETTLE_POLL_MS = 100

function defaultSleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

async function waitForSettledSegment(deps: ToolExecutorDeps, readCurrent: () => Promise<TaskInvocation | null>, childId: string | null): Promise<TaskInvocation | null> {
  const pollMs = Math.max(1, deps.ratePollMs ?? RATE_SETTLE_POLL_MS)
  const maxRounds = Math.max(1, Math.ceil((deps.rateSettleWaitMs ?? RATE_SETTLE_WAIT_MS) / pollMs))
  const sleepFn = deps.sleepFn ?? defaultSleep
  let triedSettle = false
  for (let round = 0; round <= maxRounds; round += 1) {
    let cur: TaskInvocation | null = null
    try {
      cur = await readCurrent()
    } catch (err) {
      void err
    }
    if (cur !== null && cur.status !== 'running') return cur
    if (round === maxRounds) break
    if (childId !== null && !triedSettle && deps.isSessionRunning !== undefined && deps.settleChildNow !== undefined) {
      let running = true
      try {
        running = deps.isSessionRunning(childId)
      } catch (err) {
        void err
      }
      if (!running) {
        triedSettle = true
        try {
          await deps.settleChildNow(childId)
        } catch (err) {
          void err
        }
        continue
      }
    }
    await sleepFn(pollMs)
  }
  return null
}

function pickLatestSettled(matched: readonly TaskInvocation[]): TaskInvocation | null {
  const settled = matched.filter(inv => inv.status !== 'running')
  if (settled.length === 0) return null
  let best = settled[0]
  for (const inv of settled) {
    const bestEnd = best.endedAt ?? 0
    const invEnd = inv.endedAt ?? 0
    if (invEnd > bestEnd || (invEnd === bestEnd && inv.segment > best.segment)) {
      best = inv
    }
  }
  return best
}

function nonEmptyOrUndefined(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string' || value === '') return
  return value
}

function agentOptionsFor(summary: TeammateSummary | null): {model?: string; reasoningEffort?: string} | undefined {
  const model = nonEmptyOrUndefined(summary?.model)
  const reasoningEffort = nonEmptyOrUndefined(summary?.reasoningEffort)
  if (model === undefined && reasoningEffort === undefined) return
  return {...(model !== undefined ? {model} : {}), ...(reasoningEffort !== undefined ? {reasoningEffort} : {})}
}

function requireAgent(exec: ToolRunContextLike): AgentLike {
  const agent = exec.agent
  if (agent === undefined) fail('tm/forbidden', 'This tool requires an active agent session')
  return agent
}

function roleForSession(sessionId: string, store: ToolStoreFace): ResolvedRole {
  return resolveSessionRole(store.getSessionBindingCached(sessionId), store.getSessionModeCached(sessionId), slug => store.hasActiveTeammate(slug))
}

function requireTrainingSession(sessionId: string, store: ToolStoreFace): SessionBinding {
  const binding = store.getSessionBindingCached(sessionId)
  const role = roleForSession(sessionId, store)
  if (binding === null) {
    fail('tm/forbidden', `Draft tools require a training session binding (current role: ${role.kind})`)
  }
  if (role.kind !== 'training') {
    fail('tm/forbidden', `Draft tools are disabled for role ${role.kind}; draft editing requires an active training role`)
  }
  return binding
}

function trackActivationResult(childId: string, result: Promise<{stopReason?: string}>, deps: ToolExecutorDeps): void {
  const watch = async (): Promise<void> => {
    try {
      await result
    } catch (err) {
      deps.onSpawnSettled(childId, err)
      return
    }
    deps.onSpawnSettled(childId)
  }
  void watch().catch((err: unknown) => {
    void err
  })
}

async function spawnOrFail(req: SpawnRequest, invocation: TaskInvocation, deps: ToolExecutorDeps, nowFn: () => number): Promise<SpawnActivationHandle> {
  try {
    return await deps.spawnChild(req)
  } catch (err) {
    const failedAt = nowFn()
    await deps.store.saveInvocation({...invocation, status: 'error', endedAt: failedAt, updatedAt: failedAt})
    throw err instanceof Error ? err : new Error(errorMessage(err))
  }
}

export async function runTeammate(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, ['teammate', 'prompt', 'label'])
  const slug = reqString(obj, 'teammate', 48)
  const prompt = reqString(obj, 'prompt')
  const labelArg = optString(obj, 'label', 80)
  const parent = requireAgent(exec)
  const rootId = parent.session.id
  const role = roleForSession(rootId, deps.store)
  const policy = toolPolicyForRole(role)
  if (role.kind !== 'normal') {
    fail('tm/forbidden', `teammate_run is not allowed for ${role.kind} role sessions`)
  }
  if (!policy.allowRun) {
    fail('tm/forbidden', `teammate_run is disabled in mode ${role.mode}`)
  }
  if (role.mode !== 'auto' && role.mode !== 'off' && role.mode !== slug) {
    fail('tm/forbidden', `This session is pinned to teammate "${role.mode}"; call teammate_run with teammate="${role.mode}" instead of "${slug}"`)
  }
  if (!deps.store.hasActiveTeammate(slug)) {
    fail('tm/not-found', `Active teammate not found: ${slug}`)
  }
  const summary = deps.store.getTeammateSummaryCached(slug)
  const version = await deps.store.getActiveVersion(slug)
  const title = summary === null ? slug : summary.title
  const label = (labelArg !== undefined && labelArg.trim() !== '' ? labelArg : title).slice(0, 40)
  const childId = (deps.uuidFn ?? defaultUuid)()
  const nowFn = deps.now ?? defaultNow
  const now = nowFn()
  const controller = new AbortController()
  const invocation: TaskInvocation = {
    id: `inv-${childId}`,
    tmSlug: slug,
    tmVersion: version,
    rootSessionId: rootId,
    childSessionId: childId,
    childAgentName: null,
    segment: 1,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: prompt.slice(0, 200),
    startedAt: now,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: now,
  }
  await deps.store.saveInvocation(invocation)
  const agentOptions = agentOptionsFor(summary)
  const req: SpawnRequest = {tmSlug: slug, version, childId, label, prompt, ...(agentOptions !== undefined ? {agentOptions} : {}), parent, signal: controller.signal}
  const handle = await spawnOrFail(req, invocation, deps, nowFn)
  await deps.store.saveInvocation({...invocation, childAgentName: handle.name !== '' ? handle.name : null})
  deps.onSpawned(childId, controller, slug, version, handle.dispose)
  trackActivationResult(childId, handle.result, deps)
  const head = `Started teammate ${slug}@${version} (invocationId=${invocation.id}, childId=${childId}, agent=${handle.name}).`
  return `${head} Use send_message to collaborate while it runs and teammate_rate with score 1..10 after it finishes.`
}

function formatCandidateLine(inv: TaskInvocation): string {
  const child = inv.childAgentName ?? inv.childSessionId ?? 'unknown'
  return `${inv.id} (child=${child}, segment=${inv.segment}, tm=${inv.tmSlug}@${inv.tmVersion}, task=${inv.taskSummary.slice(0, 60)})`
}

async function resolveByChildRef(childRef: string, rootId: string, parent: AgentLike, deps: ToolExecutorDeps): Promise<TaskInvocation> {
  const rootInvs = await deps.store.findInvocationsByRoot(rootId)
  const ids = new Set<string>()
  const knownLabels = new Set<string>()
  for (const inv of rootInvs) {
    if (inv.rootSessionId !== rootId || inv.childSessionId === null) {
      continue
    }
    const cid = inv.childSessionId
    knownLabels.add(inv.childAgentName === null ? cid : `${inv.childAgentName} (${cid})`)
    if (cid === childRef || inv.childAgentName === childRef) {
      ids.add(cid)
    }
  }
  if (deps.resolveChildSessionId !== undefined) {
    try {
      const resolved = await deps.resolveChildSessionId(parent, childRef)
      if (typeof resolved === 'string' && resolved !== '') {
        ids.add(resolved)
      }
    } catch (err) {
      void err
    }
  }
  const matched: TaskInvocation[] = []
  for (const inv of rootInvs) {
    if (inv.rootSessionId === rootId && inv.childSessionId !== null && ids.has(inv.childSessionId)) {
      matched.push(inv)
    }
  }
  if (matched.length === 0) {
    const known = knownLabels.size === 0 ? '' : `; known children: ${[...knownLabels].join(', ')}`
    fail('tm/invalid-request', `No teammate segment of this session matches child "${childRef}"${known}`)
  }
  const direct = pickLatestSettled(matched)
  if (direct !== null) return direct
  const latestRunning = matched.reduce((prev, cur) => (cur.segment > prev.segment ? cur : prev))
  await waitForSettledSegment(deps, () => deps.store.getInvocation(latestRunning.id), latestRunning.childSessionId)
  const refreshed = await deps.store.findInvocationsByRoot(rootId)
  const rematched: TaskInvocation[] = []
  for (const inv of refreshed) {
    if (inv.rootSessionId === rootId && inv.childSessionId !== null && ids.has(inv.childSessionId)) {
      rematched.push(inv)
    }
  }
  const afterWait = pickLatestSettled(rematched)
  if (afterWait !== null) return afterWait
  fail('tm/invalid-request', `Teammate child "${childRef}" has no settled segment (still running); rate after deliverable finishes`)
}

async function resolveRateTarget(invId: string, childRef: string, rootId: string, parent: AgentLike, deps: ToolExecutorDeps): Promise<TaskInvocation> {
  if (invId !== '') {
    const found = await deps.store.getInvocation(invId)
    if (found === null) {
      fail('tm/not-found', `Invocation not found: ${invId}`)
    }
    if (found.rootSessionId !== rootId) {
      fail('tm/forbidden', `Invocation ${found.id} does not belong to this session (root mismatch)`)
    }
    if (found.status !== 'running') return found
    const settled = await waitForSettledSegment(deps, () => deps.store.getInvocation(found.id), found.childSessionId)
    if (settled !== null && settled.rootSessionId === rootId) return settled
    fail('tm/invalid-request', `Segment ${found.id} (segment ${found.segment}) is still running; rate after deliverable finishes`)
  }
  if (childRef !== '') {
    return resolveByChildRef(childRef, rootId, parent, deps)
  }
  const unrated = deps.store.getUnratedSettledForRoot(rootId)
  if (unrated.length === 0) {
    fail('tm/invalid-request', 'Provide invocationId or child to rate a settled teammate segment; no unrated settled segments found for this session')
  }
  const lines = unrated.map(formatCandidateLine).join('\n')
  fail('tm/invalid-request', `Provide invocationId or child to rate one of these unrated settled segments:\n${lines}`)
}

export async function rateTeammate(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, ['score', 'comment', 'invocationId', 'child'])
  const score = validateScore(obj.score)
  const comment = optString(obj, 'comment', 500)
  const invId = (optString(obj, 'invocationId', 160) ?? '').trim()
  const childRef = (optString(obj, 'child', 160) ?? '').trim()
  const parent = requireAgent(exec)
  const rootId = parent.session.id
  const role = roleForSession(rootId, deps.store)
  const policy = toolPolicyForRole(role)
  if (policy.deny.includes('teammate_rate')) {
    fail('tm/forbidden', `teammate_rate is disabled in current session policy (role ${role.kind})`)
  }
  const target = await resolveRateTarget(invId, childRef, rootId, parent, deps)
  const result = await deps.store.rateByAgent(target.id, score, comment, rootId)
  const inv = result.invocation
  const keptNote = inv.userScore === null ? '' : ` User score ${inv.userScore} is kept as the effective score.`
  return `Rated teammate segment ${inv.id} (segment ${inv.segment}, ${inv.tmSlug}@${inv.tmVersion}) with score ${score}.${keptNote}`
}

const draftWriteEncoder = new TextEncoder()

function formatDraftWriteSummary(s: DraftWriteSummary): string {
  const labels = s.changedLabels.length === 0 ? 'none' : s.changedLabels.join(', ')
  const paths = s.paths.length === 0 ? 'none' : s.paths.join(', ')
  return `Draft ${s.draftId} ("${s.title}") updated for ${s.tmSlug}: changed [${labels}]; files [${paths}]; pending ${s.itemCount} items (+${s.added}/-${s.removed}).`
}

export async function writeDraftTool(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, ['path', 'content', 'reason', 'draftTitle'])
  const path = reqString(obj, 'path', 512)
  const rawContent: unknown = obj.content
  if (typeof rawContent !== 'string') {
    fail('tm/invalid-request', 'Field content must be a string')
  }
  if (draftWriteEncoder.encode(rawContent).byteLength > LIMITS.maxFileBytes) {
    fail('tm/too-large', `Draft file content exceeds ${LIMITS.maxFileBytes} byte limit`)
  }
  const reason = optString(obj, 'reason', 500)
  const draftTitle = optString(obj, 'draftTitle', 120)
  const sessionId = requireAgent(exec).session.id
  requireTrainingSession(sessionId, deps.store)
  const summary = await deps.store.writeDraftForSession(sessionId, path, rawContent, reason, draftTitle)
  return formatDraftWriteSummary(summary)
}

export async function deleteDraftTool(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, ['path', 'reason'])
  const path = reqString(obj, 'path', 512)
  const reason = optString(obj, 'reason', 500)
  const sessionId = requireAgent(exec).session.id
  const binding = requireTrainingSession(sessionId, deps.store)
  if (binding.activeDraftId === null) {
    fail('tm/not-found', 'No active draft in this training session yet; use teammate_draft_write first')
  }
  const summary = await deps.store.deleteDraftForSession(sessionId, path, reason)
  return formatDraftWriteSummary(summary)
}

export async function listDraftTool(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, [])
  const sessionId = requireAgent(exec).session.id
  requireTrainingSession(sessionId, deps.store)
  const detail = await deps.store.listActiveDraftForSession(sessionId)
  if (detail === null) {
    return 'No active draft in this training session yet. Use teammate_draft_write to propose changes.'
  }
  const items = detail.items.map(it => ({
    changeKey: it.changeKey,
    kind: it.kind,
    title: it.title,
    op: it.op,
    subPath: it.subPath,
    orderChange: it.orderChange ?? null,
    stats: it.stats,
    overlap: it.overlap,
  }))
  return JSON.stringify({
    draftId: detail.meta.id,
    title: detail.meta.title,
    tmSlug: detail.meta.tmSlug,
    kind: detail.meta.kind,
    baseVersion: detail.meta.baseVersion,
    suggestedVersion: detail.suggestedVersion,
    stats: detail.stats,
    items,
  })
}

export async function readDraftTool(args: unknown, exec: ToolRunContextLike, deps: ToolExecutorDeps): Promise<string> {
  const obj = asObject(args)
  assertAllowedKeys(obj, ['path'])
  const path = reqString(obj, 'path', 512)
  const sessionId = requireAgent(exec).session.id
  requireTrainingSession(sessionId, deps.store)
  const target = await deps.store.readDraftPathForSession(sessionId, path)
  return target.content
}
