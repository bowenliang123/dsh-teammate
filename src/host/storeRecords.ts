import {readFile} from 'node:fs/promises'
import {basename, isAbsolute, join, resolve} from 'node:path'
import {INITIAL_VERSION} from '../shared/constants'
import type {
  BoardRow,
  DraftDetailDto,
  DraftSummary,
  HomeData,
  HueKey,
  MemberDetailDto,
  SessionBinding,
  SessionBindingDto,
  SessionModeDto,
  TaskInvocation,
  TeammateFrontMatter,
  TeammateSummary,
  VersionSummary,
  WorkbenchDto,
} from '../shared/types'
import {computeDraftChanges, suggestNextVersion} from './changes'
import {computeFileDiffs} from './diff'
import {StoreError, errorCode, errorMessage} from './errors'
import {atomicWriteJson, type CapabilityTree} from './fsTree'
import {aggregateScores, computeBoardDelta, computeVersionStats, effectiveScore} from './metrics'
import {compareSemver, isSemver, isValidSlug} from './paths'
import {resolveEffectiveMode, resolveSessionRole} from './role'
import {normalizeHue, parseContextFileName, parsePermissionsYaml, parsePromptContent, parseResourcesYaml, parseSkillMd, parseTeammateMd, promptFileInfo, promptTitle} from './spec'
import {
  acquireSessionLock,
  assertSafeId,
  assertSlug,
  createReadModel,
  emitChange,
  isPathPresent,
  isSafeId,
  listDraftMetaFiles,
  listJsonFiles,
  listSubdirectories,
  listVersionKeys,
  loadDraftBundle,
  loadSessionBinding,
  mapPool,
  mergeVolatileReadModelMaps,
  parseJsonSafe,
  pathsFor,
  readActiveVersionMeta,
  readSnapshotMeta,
  readSnapshotTree,
  readWorkingTreeIfExists,
  replaceMap,
  requireWorkingTree,
  saveSessionBinding,
  trackInvocationInReadModel,
  treeText,
  type DraftBundle,
  type ReadModel,
  type StoreContext,
} from './storeCore'
import {profileFieldValue, starterTree} from './units'

const SLUG_CHECK_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNumOrNull = (v: unknown): v is number | null => v === null || typeof v === 'number'
const isStrOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string'

export function sessionBindingDto(binding: SessionBinding, hasActive: (slug: string) => boolean, isLive: (id: string) => boolean): SessionBindingDto {
  return {...binding, live: isLive(binding.sessionId), memberDeleted: binding.tmSlug !== '' && !hasActive(binding.tmSlug)}
}

export function computeSessionModeDto(binding: SessionBinding | null, storedMode: string | undefined, hasActive: (slug: string) => boolean): SessionModeDto {
  const role = resolveSessionRole(binding, storedMode ?? 'auto', hasActive)
  return {mode: resolveEffectiveMode(storedMode, hasActive), locked: role.kind === 'training', roleKind: role.kind, ...(role.kind === 'normal' ? {} : {trainingSlug: role.tmSlug})}
}

export function validateSessionModeValue(mode: string, hasActive: (slug: string) => boolean): void {
  if (mode === 'auto' || mode === 'off') return
  if (!SLUG_CHECK_RE.test(mode) || mode.length > 48) throw new StoreError('tm/invalid-request', `Invalid session mode value: ${mode}`)
  if (!hasActive(mode)) throw new StoreError('tm/not-found', `Teammate for mode not found: ${mode}`)
}

export async function sessionBindingFor(ctx: StoreContext, sessionId: string): Promise<SessionBinding | null> {
  const cached = ctx.readModel.sessionBindings.get(sessionId)
  if (cached !== undefined) return cached
  const loaded = await loadSessionBinding(ctx, sessionId)
  if (loaded !== null) ctx.readModel.sessionBindings.set(sessionId, loaded)
  return loaded
}

export function listSessionBindingsDto(ctx: StoreContext, hasActive: (slug: string) => boolean, isLive: (id: string) => boolean): SessionBindingDto[] {
  const list = Array.from(ctx.readModel.sessionBindings.values())
  list.sort((a, b) => b.lastActivityAt - a.lastActivityAt || a.sessionId.localeCompare(b.sessionId))
  const out: SessionBindingDto[] = []
  for (const b of list) out.push(sessionBindingDto(b, hasActive, isLive))
  return out
}

export async function registerSessionRecord(
  ctx: StoreContext,
  req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string; activeDraftId?: string},
  deps: {now: () => number; hasActive: (slug: string) => boolean; isLive: (id: string) => boolean; onModeChange?: (sessionId: string) => void},
): Promise<{binding: SessionBindingDto}> {
  assertSafeId(req.sessionId)
  if (req.title.trim() === '') throw new StoreError('tm/invalid-request', 'Session title must be non-empty')
  const purpose = req.kind === 'training' ? (req.purpose ?? 'train') : 'train'
  if (purpose === 'create' && req.tmSlug !== '') assertSlug(req.tmSlug)
  if (purpose !== 'create') assertSlug(req.tmSlug)
  const result = await acquireSessionLock(ctx, req.sessionId, async () => {
    const existing = await sessionBindingFor(ctx, req.sessionId)
    const binding: SessionBinding = {
      sessionId: req.sessionId,
      tmSlug: req.tmSlug,
      kind: req.kind,
      purpose,
      title: req.title.trim(),
      activeDraftId: req.activeDraftId ?? existing?.activeDraftId ?? null,
      acceptedVersions: existing?.acceptedVersions ?? [],
      createdAt: existing?.createdAt ?? deps.now(),
      lastActivityAt: deps.now(),
    }
    await saveSessionBinding(ctx, binding)
    return {binding: sessionBindingDto(binding, deps.hasActive, deps.isLive)}
  })
  emitChange(ctx, ['sessions'], req.sessionId, req.sessionId)
  try {
    deps.onModeChange?.(req.sessionId)
  } catch (err) {
    void err
  }
  return result
}

export async function getSessionModeRecord(ctx: StoreContext, sessionId: string, hasActive: (slug: string) => boolean): Promise<SessionModeDto> {
  assertSafeId(sessionId)
  const binding = await sessionBindingFor(ctx, sessionId)
  return computeSessionModeDto(binding, ctx.readModel.modes.get(sessionId), hasActive)
}

export async function setSessionModeRecord(
  ctx: StoreContext,
  req: {sessionId: string; mode: string},
  deps: {now: () => number; hasActive: (slug: string) => boolean; onModeChange?: (sessionId: string) => void},
): Promise<SessionModeDto> {
  assertSafeId(req.sessionId)
  const dto = await acquireSessionLock(ctx, req.sessionId, async () => {
    const binding = await sessionBindingFor(ctx, req.sessionId)
    const role = resolveSessionRole(binding, ctx.readModel.modes.get(req.sessionId) ?? 'auto', deps.hasActive)
    if (role.kind === 'training') throw new StoreError('tm/mode-locked', `Session mode is locked during training: ${req.sessionId}`)
    validateSessionModeValue(req.mode, deps.hasActive)
    await atomicWriteJson(pathsFor(ctx).modeFile(req.sessionId), {sessionId: req.sessionId, mode: req.mode, updatedAt: deps.now()})
    ctx.readModel.modes.set(req.sessionId, req.mode)
    return computeSessionModeDto(binding, req.mode, deps.hasActive)
  })
  try {
    deps.onModeChange?.(req.sessionId)
  } catch (err) {
    void err
  }
  emitChange(ctx, ['modes'], req.sessionId, req.sessionId)
  return dto
}

export async function buildWorkbenchDto(
  ctx: StoreContext,
  sessionId: string,
  deps: {hasActive: (slug: string) => boolean; isLive: (id: string) => boolean; getDraft: (draftId: string) => Promise<DraftDetailDto>},
): Promise<WorkbenchDto> {
  assertSafeId(sessionId)
  const b = await sessionBindingFor(ctx, sessionId)
  const role = resolveSessionRole(b, ctx.readModel.modes.get(sessionId) ?? 'auto', deps.hasActive)
  const archived = role.kind === 'archived-training'
  const binding = b === null ? null : sessionBindingDto(b, deps.hasActive, deps.isLive)
  const draftId = b?.activeDraftId ?? null
  if (draftId === null || archived) return {binding, activeDraft: null, archived}
  try {
    const activeDraft = await deps.getDraft(draftId)
    return {binding, activeDraft, archived}
  } catch (err) {
    if (err instanceof StoreError && err.code === 'tm/not-found') return {binding, activeDraft: null, archived}
    throw err
  }
}

export function normalizeTaskInvocation(value: unknown): TaskInvocation | null {
  if (!isRecord(value)) return null
  const {
    id,
    tmSlug,
    tmVersion,
    rootSessionId,
    childSessionId,
    childAgentName,
    segment,
    startEventIndex,
    endEventIndex,
    taskSummary,
    startedAt,
    endedAt,
    status,
    metrics,
    agentScore,
    agentComment,
    userScore,
    userComment,
    updatedAt,
    startSeq,
    parentSessionId,
    title,
    segmentIndex,
    effectiveScore: effScore,
  } = value
  if (typeof id !== 'string' || !isSafeId(id) || typeof tmSlug !== 'string' || typeof tmVersion !== 'string' || typeof rootSessionId !== 'string') return null
  if (!isStrOrNull(childSessionId) || !isStrOrNull(childAgentName) || typeof segment !== 'number' || !isNumOrNull(startEventIndex) || !isNumOrNull(endEventIndex)) return null
  if (typeof taskSummary !== 'string' || typeof startedAt !== 'number' || !isNumOrNull(endedAt) || typeof updatedAt !== 'number') return null
  if (status !== 'running' && status !== 'completed' && status !== 'error' && status !== 'aborted') return null
  if ((metrics !== null && !isRecord(metrics)) || !isNumOrNull(agentScore) || !isStrOrNull(agentComment) || !isNumOrNull(userScore) || !isStrOrNull(userComment)) return null
  return {
    id,
    tmSlug,
    tmVersion,
    rootSessionId,
    childSessionId,
    childAgentName,
    segment,
    startEventIndex,
    endEventIndex,
    taskSummary,
    startedAt,
    endedAt,
    status,
    metrics: metrics as unknown as TaskInvocation['metrics'],
    agentScore,
    agentComment,
    userScore,
    userComment,
    updatedAt,
    ...(typeof startSeq === 'number' ? {startSeq} : {}),
    ...(typeof parentSessionId === 'string' ? {parentSessionId} : {}),
    ...(typeof title === 'string' ? {title} : {}),
    ...(typeof segmentIndex === 'number' ? {segmentIndex} : {}),
    ...(effScore === null || typeof effScore === 'number' ? {effectiveScore: effScore} : {}),
  }
}

async function readOneInvocationFile(file: string): Promise<TaskInvocation | null> {
  const text = await readFile(file, 'utf8')
  return normalizeTaskInvocation(parseJsonSafe(text))
}

async function readInvocationFiles(files: readonly string[]): Promise<TaskInvocation[]> {
  const items = await mapPool(files, 16, file => readOneInvocationFile(file))
  const out: TaskInvocation[] = []
  for (const item of items) {
    if (item !== null) out.push(item)
  }
  return out
}

export async function readAllInvocations(ctx: StoreContext): Promise<TaskInvocation[]> {
  const root = pathsFor(ctx).invocationsRoot
  const files: string[] = []
  for (const slug of await listSubdirectories(root)) {
    for (const f of await listJsonFiles(join(root, slug))) files.push(f)
  }
  return readInvocationFiles(files)
}

export async function readInvocationsForSlug(ctx: StoreContext, slug: string): Promise<TaskInvocation[]> {
  return readInvocationFiles(await listJsonFiles(pathsFor(ctx).invocationDir(slug)))
}

export function groupByKey<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const arr = map.get(key)
    if (arr === undefined) map.set(key, [item])
    if (arr !== undefined) arr.push(item)
  }
  return map
}

export function prevRatedAverageFor(versionsAsc: readonly string[], stats: ReadonlyMap<string, {avg: number | null; ratedCount: number; taskCount: number}>, version: string): number | null {
  let best: number | null = null
  for (const v of versionsAsc) {
    if (compareSemver(v, version) >= 0) continue
    const avg = stats.get(v)?.avg ?? null
    const count = stats.get(v)?.ratedCount ?? 0
    if (avg !== null && count > 0) best = avg
  }
  return best
}

async function summarizeMemberTree(
  ctx: StoreContext,
  slug: string,
  tree: CapabilityTree,
  front: TeammateFrontMatter,
  memberDrafts: readonly DraftSummary[],
  memberInvocations: readonly TaskInvocation[],
): Promise<TeammateSummary> {
  const resources = parseResourcesYaml(treeText(tree, 'resources.yaml'))
  let hasLocalResources = false
  for (const r of resources) {
    if (r.kind !== 'url' && !r.bundled) hasLocalResources = true
  }
  let openDraftItemCount = 0
  for (const d of memberDrafts) openDraftItemCount += d.itemCount
  const agg = aggregateScores(memberInvocations)
  const meta = await readSnapshotMeta(ctx, slug, front.version)
  return {
    slug,
    title: front.title,
    summary: front.summary,
    hue: front.hue,
    version: front.version,
    tags: [...front.tags],
    model: front.model ?? null,
    reasoningEffort: front.reasoningEffort ?? null,
    openDraftCount: memberDrafts.length,
    openDraftItemCount,
    hasCustomAvatar: Object.hasOwn(tree, 'avatar.svg'),
    hasLocalResources,
    avg: agg.avg,
    ratedCount: agg.ratedCount,
    taskCount: agg.taskCount,
    updatedAt: meta.createdAt,
  }
}

async function buildVersionSummaries(ctx: StoreContext, slug: string, currentVersion: string, invocations: readonly TaskInvocation[]): Promise<VersionSummary[]> {
  const keys = await listVersionKeys(ctx, slug)
  const stats = computeVersionStats(invocations)
  const allVersions = [...new Set([...keys, ...stats.keys()])].sort(compareSemver)
  const out: VersionSummary[] = []
  for (const version of [...keys].reverse()) {
    const meta = await readSnapshotMeta(ctx, slug, version)
    const s = stats.get(version)
    const avg = s?.avg ?? null
    const prevRatedAvg = prevRatedAverageFor(allVersions, stats, version)
    out.push({
      version,
      note: meta.note,
      origin: meta.origin,
      createdAt: meta.createdAt,
      current: version === currentVersion,
      avg,
      ratedCount: s?.ratedCount ?? 0,
      taskCount: s?.taskCount ?? 0,
      prevRatedAvg,
      delta: computeBoardDelta(avg, prevRatedAvg),
    })
  }
  return out
}

async function computeDraftCore(
  ctx: StoreContext,
  bundle: DraftBundle,
): Promise<{baselineTree: CapabilityTree; currentVersion: string | null; memberTitle: string; memberHue: HueKey; changes: ReturnType<typeof computeDraftChanges>}> {
  const {meta, overlay} = bundle
  const starter = starterTree()
  const hasSlug = meta.tmSlug !== '' && isValidSlug(meta.tmSlug)
  const activeTree = hasSlug ? await readWorkingTreeIfExists(ctx, meta.tmSlug) : null
  const activeMeta = hasSlug ? await readActiveVersionMeta(ctx, meta.tmSlug) : null
  const baseV = meta.baseVersion
  const baseSnap = meta.kind === 'train' && hasSlug && baseV !== null && isSemver(baseV) ? await readSnapshotTree(ctx, meta.tmSlug, baseV) : null
  const baselineTree = meta.kind === 'train' && activeTree !== null && activeMeta !== null ? activeTree : (baseSnap ?? starter)
  const baseVersionTree = baseSnap ?? baselineTree
  const currentVersion = meta.kind === 'train' && activeMeta !== null ? activeMeta.front.version : null
  const changes = computeDraftChanges({meta, overlay, currentTree: baselineTree, baseVersionTree, starterTree: starter})
  const fallbackFront = meta.kind === 'train' && activeMeta === null ? parseTeammateMd(treeText(baselineTree, 'TEAMMATE.md') ?? '').front : null
  const createTitle = meta.kind === 'create' ? profileFieldValue(changes.targetTree, 'title') : null
  const memberTitle =
    meta.kind === 'create' ? (typeof createTitle === 'string' && createTitle !== '' ? createTitle : meta.title) : activeMeta !== null ? activeMeta.front.title : (fallbackFront?.title ?? meta.title)
  const memberHue: HueKey = meta.kind === 'create' ? normalizeHue(profileFieldValue(changes.targetTree, 'hue')) : activeMeta !== null ? activeMeta.front.hue : (fallbackFront?.hue ?? 'mist')
  return {baselineTree, currentVersion, memberTitle, memberHue, changes}
}

export async function computeDraftSummary(ctx: StoreContext, bundle: DraftBundle): Promise<DraftSummary> {
  const {meta} = bundle
  const c = await computeDraftCore(ctx, bundle)
  return {
    id: meta.id,
    kind: meta.kind,
    tmSlug: meta.tmSlug,
    memberTitle: c.memberTitle,
    memberHue: c.memberHue,
    title: meta.title,
    baseVersion: meta.baseVersion,
    currentVersion: c.currentVersion,
    sourceSessionId: meta.sourceSessionId,
    sourceSessionTitle: meta.sourceSessionTitle,
    updatedAt: meta.updatedAt,
    changeSummary: c.changes.summary,
    itemCount: c.changes.stats.itemCount,
    added: c.changes.stats.added,
    removed: c.changes.stats.removed,
    overlapCount: c.changes.stats.overlapCount,
  }
}

function sortDraftsDesc(list: readonly DraftSummary[]): DraftSummary[] {
  const copy = [...list]
  copy.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
  return copy
}

export async function computeDraftSummaries(ctx: StoreContext, tmSlug?: string): Promise<DraftSummary[]> {
  const out: DraftSummary[] = []
  for (const id of await listDraftMetaFiles(ctx)) {
    const bundle = await loadDraftBundle(ctx, id)
    if (bundle === null) continue
    if (tmSlug !== undefined && bundle.meta.tmSlug !== tmSlug) continue
    try {
      out.push(await computeDraftSummary(ctx, bundle))
    } catch {
      continue
    }
  }
  return sortDraftsDesc(out)
}

export async function listDraftsData(ctx: StoreContext, req: {tmSlug?: string}): Promise<{items: DraftSummary[]; stats: {draftCount: number; teammateCount: number; itemCount: number}}> {
  const items = await computeDraftSummaries(ctx, req.tmSlug)
  const slugs = new Set<string>()
  let itemCount = 0
  for (const item of items) {
    itemCount += item.itemCount
    if (item.tmSlug !== '') slugs.add(item.tmSlug)
  }
  return {items, stats: {draftCount: items.length, teammateCount: slugs.size, itemCount}}
}

export async function getDraftDetail(ctx: StoreContext, draftId: string): Promise<DraftDetailDto> {
  const bundle = await loadDraftBundle(ctx, draftId)
  if (bundle === null) throw new StoreError('tm/not-found', `Draft not found: ${assertSafeId(draftId)}`)
  const c = await computeDraftCore(ctx, bundle)
  const metaBase = bundle.meta.baseVersion !== null && isSemver(bundle.meta.baseVersion) ? bundle.meta.baseVersion : INITIAL_VERSION
  const suggestedVersion = bundle.meta.kind === 'create' ? INITIAL_VERSION : suggestNextVersion(c.currentVersion ?? metaBase)
  return {
    meta: bundle.meta,
    currentVersion: c.currentVersion,
    memberTitle: c.memberTitle,
    memberHue: c.memberHue,
    items: c.changes.items,
    fileDiffs: computeFileDiffs(c.baselineTree, c.changes.targetTree),
    stats: c.changes.stats,
    suggestedVersion,
  }
}

async function scanActiveTeammates(ctx: StoreContext): Promise<{entries: Map<string, {tree: CapabilityTree; front: TeammateFrontMatter; body: string}>; warnings: Map<string, string[]>}> {
  const entries = new Map<string, {tree: CapabilityTree; front: TeammateFrontMatter; body: string}>()
  const warnings = new Map<string, string[]>()
  for (const slug of await listSubdirectories(pathsFor(ctx).teammatesRoot)) {
    if (!isValidSlug(slug)) continue
    try {
      const tree = await requireWorkingTree(ctx, slug)
      const {front, body} = parseTeammateMd(treeText(tree, 'TEAMMATE.md') ?? '')
      parseResourcesYaml(treeText(tree, 'resources.yaml'))
      parsePermissionsYaml(treeText(tree, 'permissions.yaml'))
      entries.set(slug, {tree, front, body})
    } catch (err) {
      warnings.set(slug, [errorMessage(err)])
    }
  }
  return {entries, warnings}
}

async function buildReadModelSnapshot(ctx: StoreContext): Promise<{model: ReadModel; invocations: TaskInvocation[]}> {
  const paths = pathsFor(ctx)
  const next = createReadModel()
  const modeFiles = await listJsonFiles(paths.modesRoot)
  const modeRows = await mapPool(modeFiles, 8, async file => {
    const raw = parseJsonSafe(await readFile(file, 'utf8'))
    if (!isRecord(raw)) return null
    const rawId = typeof raw.sessionId === 'string' ? raw.sessionId : basename(file, '.json')
    const mode = typeof raw.mode === 'string' ? raw.mode : ''
    if (!isSafeId(rawId) || mode === '') return null
    return {rawId, mode}
  })
  for (const row of modeRows) {
    if (row !== null) next.modes.set(row.rawId, row.mode)
  }
  const sessionFiles = await listJsonFiles(paths.sessionsRoot)
  const loadedBindings = await mapPool(sessionFiles, 8, async file => {
    const id = basename(file, '.json')
    if (!isSafeId(id)) return null
    return loadSessionBinding(ctx, id)
  })
  for (const b of loadedBindings) {
    if (b !== null) next.sessionBindings.set(b.sessionId, b)
  }
  const invocations = await readAllInvocations(ctx)
  for (const inv of invocations) trackInvocationInReadModel(next, inv)
  const scan = await scanActiveTeammates(ctx)
  for (const [slug, list] of scan.warnings) next.validationWarnings.set(slug, list)
  const drafts = await computeDraftSummaries(ctx)
  for (const d of drafts) next.draftSummaries.set(d.id, d)
  const draftsBySlug = groupByKey(drafts, d => d.tmSlug)
  const invBySlug = groupByKey(invocations, inv => inv.tmSlug)
  const summaryList = await mapPool(Array.from(scan.entries.keys()), 8, async slug => {
    const entry = scan.entries.get(slug)
    if (entry === undefined) return null
    return summarizeMemberTree(ctx, slug, entry.tree, entry.front, draftsBySlug.get(slug) ?? [], invBySlug.get(slug) ?? [])
  })
  for (const summary of summaryList) {
    if (summary !== null) next.teammates.set(summary.slug, summary)
  }
  return {model: next, invocations}
}

export function mergeReadModelRebuild(target: ReadModel, next: ReadModel): void {
  replaceMap(target.teammates, next.teammates)
  replaceMap(target.draftSummaries, next.draftSummaries)
  mergeVolatileReadModelMaps(target, next)
  replaceMap(target.childMap, next.childMap)
  replaceMap(target.validationWarnings, next.validationWarnings)
  replaceMap(target.invocationSlugs, next.invocationSlugs)
  replaceMap(target.latestSegmentByChild, next.latestSegmentByChild)
  replaceMap(target.unratedSettled, next.unratedSettled)
}

export async function rebuildReadModelData(ctx: StoreContext): Promise<TaskInvocation[]> {
  return ctx.mutex.runExclusive('store:rebuild-read-model', async () => {
    const {model: next, invocations} = await buildReadModelSnapshot(ctx)
    mergeReadModelRebuild(ctx.readModel, next)
    return invocations
  })
}

export async function refreshMemberSummaryInModel(ctx: StoreContext, slug: string): Promise<void> {
  const summaries = await computeDraftSummaries(ctx, slug)
  const forSlug = summaries.filter(d => d.tmSlug === slug)
  const invs = await readInvocationsForSlug(ctx, slug)
  const dir = pathsFor(ctx).teammateDir(slug)
  if (!(await isPathPresent(dir))) {
    ctx.readModel.teammates.delete(slug)
    for (const d of ctx.readModel.draftSummaries.values()) {
      if (d.tmSlug === slug) ctx.readModel.draftSummaries.delete(d.id)
    }
    return
  }
  const tree = await readWorkingTreeIfExists(ctx, slug)
  if (tree === null) return
  const {front} = parseTeammateMd(treeText(tree, 'TEAMMATE.md') ?? '')
  const s = await summarizeMemberTree(ctx, slug, tree, front, forSlug, invs)
  for (const d of forSlug) ctx.readModel.draftSummaries.set(d.id, d)
  ctx.readModel.teammates.set(slug, s)
}

export async function getOverviewData(ctx: StoreContext): Promise<HomeData> {
  const {model: snapshotModel, invocations} = await buildReadModelSnapshot(ctx)
  const teammates = Array.from(snapshotModel.teammates.values())
  const drafts = sortDraftsDesc(Array.from(snapshotModel.draftSummaries.values()))
  let draftItemCount = 0
  for (const d of drafts) draftItemCount += d.itemCount
  const agg = aggregateScores(invocations)
  const rated: TaskInvocation[] = []
  for (const inv of invocations) {
    if (effectiveScore(inv) !== null) rated.push(inv)
  }
  rated.sort((a, b) => {
    const sa = effectiveScore(a) ?? 0
    const sb = effectiveScore(b) ?? 0
    return sb !== sa ? sb - sa : b.startedAt - a.startedAt
  })
  const invBySlug = groupByKey(invocations, inv => inv.tmSlug)
  const boardRows: BoardRow[] = []
  for (const t of teammates) {
    const stats = computeVersionStats(invBySlug.get(t.slug) ?? [])
    const versionsAsc = Array.from(stats.keys()).sort(compareSemver)
    const cur = stats.get(t.version)
    const avg = cur?.avg ?? null
    const prevRatedAvg = prevRatedAverageFor(versionsAsc, stats, t.version)
    boardRows.push({
      slug: t.slug,
      title: t.title,
      hue: t.hue,
      version: t.version,
      avg,
      ratedCount: cur?.ratedCount ?? 0,
      taskCount: cur?.taskCount ?? 0,
      prevRatedAvg,
      delta: computeBoardDelta(avg, prevRatedAvg),
    })
  }
  return {
    teammates,
    stats: {
      teammateCount: teammates.length,
      draftBatchCount: drafts.length,
      draftItemCount,
      totalTaskCount: agg.taskCount,
      ratedTaskCount: agg.ratedCount,
      weightedAvg: agg.avg,
      sparkScores: agg.sparkScores,
    },
    recentDrafts: drafts,
    topTasks: rated.slice(0, 4),
    boardRows,
  }
}

interface DetailSourceTree {
  tree: CapabilityTree
  front: TeammateFrontMatter
  body: string
  resourcesSpec: ReturnType<typeof parseResourcesYaml>
  permissions: ReturnType<typeof parsePermissionsYaml>
}

async function loadLastGoodSnapshot(ctx: StoreContext, slug: string, preferredVersion?: string): Promise<DetailSourceTree | null> {
  const keys = (await listVersionKeys(ctx, slug)).filter(isSemver).sort((a, b) => compareSemver(b, a))
  const ordered = preferredVersion !== undefined && keys.includes(preferredVersion) ? [preferredVersion, ...keys.filter(v => v !== preferredVersion)] : keys
  for (const version of ordered) {
    const tree = await readSnapshotTree(ctx, slug, version)
    if (tree === null) continue
    try {
      const {front, body} = parseTeammateMd(treeText(tree, 'TEAMMATE.md') ?? '')
      const resourcesSpec = parseResourcesYaml(treeText(tree, 'resources.yaml'))
      const permissions = parsePermissionsYaml(treeText(tree, 'permissions.yaml'))
      return {tree, front, body, resourcesSpec, permissions}
    } catch (err) {
      void err
    }
  }
  return null
}

async function assembleMemberDetail(ctx: StoreContext, slug: string, source: DetailSourceTree, packagePath: string, baseDir: string, warnings: string[]): Promise<MemberDetailDto> {
  const {tree, front, body, resourcesSpec, permissions} = source
  const sortedPaths = Object.keys(tree).sort()
  const prompts: MemberDetailDto['prompts'] = []
  for (const rel of sortedPaths) {
    if (!rel.startsWith('prompts/')) continue
    if (promptFileInfo(rel) === null && parseContextFileName(rel) === null) continue
    const parsed = parsePromptContent(rel, treeText(tree, rel) ?? '', 1000 + prompts.length * 10)
    prompts.push({file: rel, slug: parsed.slug, title: promptTitle(parsed.text, parsed.slug), order: parsed.order, text: parsed.text})
  }
  prompts.sort((a, b) => (a.order !== b.order ? a.order - b.order : a.slug.localeCompare(b.slug)))
  const contextFiles: MemberDetailDto['contextFiles'] = []
  for (const rel of sortedPaths) {
    const cSlug = rel.startsWith('context/') ? parseContextFileName(rel) : null
    if (cSlug === null) continue
    contextFiles.push({file: rel, slug: cSlug, text: treeText(tree, rel) ?? ''})
  }
  const skills: MemberDetailDto['skills'] = []
  for (const rel of sortedPaths) {
    const segs = rel.split('/')
    if (segs.length !== 3 || segs[0] !== 'skills' || segs[2] !== 'SKILL.md') continue
    const parsed = parseSkillMd(treeText(tree, rel) ?? '', segs[1])
    skills.push({name: parsed.name, description: parsed.description, whenToUse: parsed.whenToUse ?? null, path: rel})
  }
  const resources: MemberDetailDto['resources'] = []
  let hasLocalResources = false
  for (const entry of resourcesSpec) {
    if (entry.kind === 'url') {
      resources.push({...entry, exists: true, resolvedPath: null})
      continue
    }
    if (!entry.bundled) hasLocalResources = true
    const resolvedPath = entry.bundled ? join(baseDir, ...entry.target.split('/')) : isAbsolute(entry.target) ? entry.target : resolve(entry.target)
    const exists = await isPathPresent(resolvedPath)
    resources.push({...entry, exists, resolvedPath})
  }
  const invocations = await readInvocationsForSlug(ctx, slug)
  const versions = await buildVersionSummaries(ctx, slug, front.version, invocations)
  const openDrafts = await computeDraftSummaries(ctx, slug)
  const summary = await summarizeMemberTree(ctx, slug, tree, front, openDrafts, invocations)
  ctx.readModel.teammates.set(slug, summary)
  for (const d of openDrafts) ctx.readModel.draftSummaries.set(d.id, d)
  return {summary, resumeBody: body, frontMatter: front, prompts, contextFiles, skills, resources, permissions, versions, openDrafts, validationWarnings: warnings, packagePath, hasLocalResources}
}

export async function getMemberDetail(ctx: StoreContext, req: {slug: string}): Promise<MemberDetailDto> {
  assertSlug(req.slug)
  const tree = await requireWorkingTree(ctx, req.slug)
  const {front, body} = parseTeammateMd(treeText(tree, 'TEAMMATE.md') ?? '')
  const resourcesSpec = parseResourcesYaml(treeText(tree, 'resources.yaml'))
  const permissions = parsePermissionsYaml(treeText(tree, 'permissions.yaml'))
  const packagePath = pathsFor(ctx).teammateDir(req.slug)
  return assembleMemberDetail(ctx, req.slug, {tree, front, body, resourcesSpec, permissions}, packagePath, packagePath, [...(ctx.readModel.validationWarnings.get(req.slug) ?? [])])
}

export async function getMemberDetailResilient(ctx: StoreContext, req: {slug: string}): Promise<MemberDetailDto> {
  try {
    return await getMemberDetail(ctx, req)
  } catch (err) {
    if (errorCode(err) !== 'tm/invalid-spec') throw err
    const packagePath = pathsFor(ctx).teammateDir(req.slug)
    if (!(await isPathPresent(packagePath))) throw err
    const snap = await loadLastGoodSnapshot(ctx, req.slug, ctx.readModel.teammates.get(req.slug)?.version)
    if (snap === null) throw err
    const warnings = [...new Set([errorMessage(err), ...(ctx.readModel.validationWarnings.get(req.slug) ?? [])])]
    return assembleMemberDetail(ctx, req.slug, snap, packagePath, pathsFor(ctx).versionTreeDir(req.slug, snap.front.version), warnings)
  }
}
