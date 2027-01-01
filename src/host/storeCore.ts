import {readdir, readFile, stat} from 'node:fs/promises'
import {join} from 'node:path'
import type {DraftMeta, DraftSummary, SessionBinding, TaskInvocation, TeammateFrontMatter, TeammateSummary, UnitTarget} from '../shared/types'
import type {SessionQueryFace} from './dshTypes'
import {StoreError} from './errors'
import {atomicWriteJson, readTreeFromDir, type CapabilityTree} from './fsTree'
import {KeyedMutex} from './mutex'
import {compareSemver, isSemver, isValidSlug} from './paths'
import {parseTeammateMd} from './spec'

export interface StoreChangeEvent {
  topics: string[]
  id?: string
  sessionId?: string
}

export interface ReadModel {
  teammates: Map<string, TeammateSummary>
  draftSummaries: Map<string, DraftSummary>
  modes: Map<string, string>
  sessionBindings: Map<string, SessionBinding>
  childMap: Map<string, {tmSlug: string; lastVersion: string}>
  validationWarnings: Map<string, string[]>
  invocationSlugs: Map<string, string>
  latestSegmentByChild: Map<string, TaskInvocation>
  unratedSettled: Map<string, TaskInvocation[]>
}

export interface StoreContext {
  rootDir: string
  mutex: KeyedMutex
  emit: (ev: StoreChangeEvent) => void
  readModel: ReadModel
  now: () => number
  rand: () => string
}

export interface StoreOptions {
  emit?: (ev: StoreChangeEvent) => void
  now?: () => number
  rand?: () => string
  sessionQuery?: SessionQueryFace
  isSessionLive?: (id: string) => boolean
  isSessionRunning?: (id: string) => boolean
  onModeChange?: (sessionId: string) => void
}

export interface SnapshotMeta {
  version: string
  createdAt: number
  note: string
  origin: string
  originalVersion?: string
  sourceDraftId?: string
  sourceDraftTitle?: string
  sourceSessionId?: string
  treeHash?: string
}

export interface DraftBundle {
  meta: DraftMeta
  overlay: Record<string, UnitTarget>
}

export interface StorePaths {
  rootDir: string
  teammatesRoot: string
  versionsRoot: string
  draftsRoot: string
  sessionsRoot: string
  modesRoot: string
  invocationsRoot: string
  stagingRoot: string
  teammateDir: (slug: string) => string
  versionDir: (slug: string, version: string) => string
  versionTreeDir: (slug: string, version: string) => string
  versionMetaFile: (slug: string, version: string) => string
  draftDir: (draftId: string) => string
  draftMetaFile: (draftId: string) => string
  draftOverlayFile: (draftId: string) => string
  sessionFile: (sessionId: string) => string
  modeFile: (sessionId: string) => string
  invocationDir: (slug: string) => string
  invocationFile: (slug: string, invocationId: string) => string
  stagingDir: (tag: string) => string
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const decoder = new TextDecoder()
const onFalse = (): boolean => false

export function createReadModel(): ReadModel {
  return {
    teammates: new Map(),
    draftSummaries: new Map(),
    modes: new Map(),
    sessionBindings: new Map(),
    childMap: new Map(),
    validationWarnings: new Map(),
    invocationSlugs: new Map(),
    latestSegmentByChild: new Map(),
    unratedSettled: new Map(),
  }
}

export function clearReadModel(model: ReadModel): void {
  model.teammates.clear()
  model.draftSummaries.clear()
  model.modes.clear()
  model.sessionBindings.clear()
  model.childMap.clear()
  model.validationWarnings.clear()
  model.invocationSlugs.clear()
  model.latestSegmentByChild.clear()
  model.unratedSettled.clear()
}

export function replaceMap<K, V>(target: Map<K, V>, source: ReadonlyMap<K, V>): void {
  target.clear()
  for (const [key, value] of source) target.set(key, value)
}

export function assertSlug(slug: unknown): string {
  if (!isValidSlug(slug)) throw new StoreError('tm/invalid-request', `Invalid teammate slug: ${typeof slug === 'string' ? slug : typeof slug}`)
  return slug
}

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 160 && !value.startsWith('.') && !value.includes('..') && /^[A-Za-z0-9._-]+$/.test(value)
}

export function assertSafeId(value: unknown): string {
  if (!isSafeId(value)) throw new StoreError('tm/invalid-request', `Invalid record id: ${typeof value === 'string' ? value : typeof value}`)
  return value
}

export function assertSemverValue(version: unknown): string {
  if (!isSemver(version)) throw new StoreError('tm/invalid-request', `Invalid semver version: ${typeof version === 'string' ? version : typeof version}`)
  return version
}

export function pathsFor(source: {rootDir: string}): StorePaths {
  const rootDir = source.rootDir
  const teammatesRoot = join(rootDir, 'teammates')
  const versionsRoot = join(rootDir, 'versions')
  const draftsRoot = join(rootDir, 'drafts')
  const sessionsRoot = join(rootDir, 'sessions')
  const modesRoot = join(rootDir, 'modes')
  const invocationsRoot = join(rootDir, 'invocations')
  const stagingRoot = join(rootDir, '.staging')
  return {
    rootDir,
    teammatesRoot,
    versionsRoot,
    draftsRoot,
    sessionsRoot,
    modesRoot,
    invocationsRoot,
    stagingRoot,
    teammateDir: slug => join(teammatesRoot, assertSlug(slug)),
    versionDir: (slug, version) => join(versionsRoot, assertSlug(slug), assertSemverValue(version)),
    versionTreeDir: (slug, version) => join(versionsRoot, assertSlug(slug), assertSemverValue(version), 'tree'),
    versionMetaFile: (slug, version) => join(versionsRoot, assertSlug(slug), assertSemverValue(version), 'meta.json'),
    draftDir: draftId => join(draftsRoot, assertSafeId(draftId)),
    draftMetaFile: draftId => join(draftsRoot, assertSafeId(draftId), 'meta.json'),
    draftOverlayFile: draftId => join(draftsRoot, assertSafeId(draftId), 'overlay.json'),
    sessionFile: sessionId => join(sessionsRoot, `${assertSafeId(sessionId)}.json`),
    modeFile: sessionId => join(modesRoot, `${assertSafeId(sessionId)}.json`),
    invocationDir: slug => join(invocationsRoot, assertSlug(slug)),
    invocationFile: (slug, invocationId) => join(invocationsRoot, assertSlug(slug), `${assertSafeId(invocationId)}.json`),
    stagingDir: tag => join(stagingRoot, assertSafeId(tag)),
  }
}

export function acquireSlugLock<T>(ctx: StoreContext, slug: string, fn: () => Promise<T>): Promise<T> {
  assertSlug(slug)
  return ctx.mutex.runExclusive(`slug:${slug}`, fn)
}

export function acquireSessionLock<T>(ctx: StoreContext, sessionId: string, fn: () => Promise<T>): Promise<T> {
  assertSafeId(sessionId)
  return ctx.mutex.runExclusive(`session:${sessionId}`, fn)
}

export function acquireDraftLock<T>(ctx: StoreContext, draftId: string, fn: () => Promise<T>): Promise<T> {
  assertSafeId(draftId)
  return ctx.mutex.runExclusive(`draft:${draftId}`, fn)
}

export function emitChange(ctx: StoreContext, topics: string[], id?: string, sessionId?: string): void {
  ctx.emit({topics, ...(id !== undefined ? {id} : {}), ...(sessionId !== undefined ? {sessionId} : {})})
}

export function isFile(path: string): Promise<boolean> {
  return stat(path).then(s => s.isFile(), onFalse)
}

export function isDir(path: string): Promise<boolean> {
  return stat(path).then(s => s.isDirectory(), onFalse)
}

export function isPathPresent(path: string): Promise<boolean> {
  return stat(path).then(() => true, onFalse)
}

export async function listSubdirectories(dir: string): Promise<string[]> {
  if (!(await isDir(dir))) return []
  const entries = await readdir(dir, {withFileTypes: true})
  const out: string[] = []
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink()) out.push(entry.name)
  }
  return out.sort()
}

export async function listJsonFiles(dir: string): Promise<string[]> {
  if (!(await isDir(dir))) return []
  const entries = await readdir(dir, {withFileTypes: true})
  const out: string[] = []
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith('.json')) out.push(join(dir, entry.name))
  }
  return out.sort()
}

export function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

export function normalizeSessionBinding(value: unknown): SessionBinding | null {
  if (!isRecord(value)) return null
  const {sessionId, tmSlug, kind, purpose, title, activeDraftId, acceptedVersions, createdAt, lastActivityAt} = value
  if (typeof sessionId !== 'string' || !isSafeId(sessionId) || typeof tmSlug !== 'string' || (kind !== 'training' && kind !== 'chat')) return null
  const badActiveDraft = activeDraftId !== undefined && activeDraftId !== null && typeof activeDraftId !== 'string'
  if (typeof title !== 'string' || badActiveDraft || typeof createdAt !== 'number' || typeof lastActivityAt !== 'number') return null
  if (purpose !== undefined && purpose !== 'train' && purpose !== 'create') return null
  const versions: string[] = []
  if (Array.isArray(acceptedVersions)) {
    for (const v of acceptedVersions) {
      if (typeof v === 'string') versions.push(v)
    }
  }
  const normalizedPurpose = purpose === 'create' ? 'create' : 'train'
  const normalizedDraftId = typeof activeDraftId === 'string' ? activeDraftId : null
  return {sessionId, tmSlug, kind, purpose: normalizedPurpose, title, activeDraftId: normalizedDraftId, acceptedVersions: versions, createdAt, lastActivityAt}
}

export async function loadSessionBinding(ctx: StoreContext, sessionId: string): Promise<SessionBinding | null> {
  const file = pathsFor(ctx).sessionFile(sessionId)
  if (!(await isFile(file))) return null
  return normalizeSessionBinding(parseJsonSafe(await readFile(file, 'utf8')))
}

export function mergeVolatileReadModelMaps(target: ReadModel, next: ReadModel): void {
  for (const [sid, mode] of next.modes) {
    if (!target.modes.has(sid)) target.modes.set(sid, mode)
  }
  for (const [sid, b] of next.sessionBindings) {
    const cur = target.sessionBindings.get(sid)
    if (cur === undefined || b.lastActivityAt >= cur.lastActivityAt) target.sessionBindings.set(sid, b)
  }
}

export async function saveSessionBinding(ctx: StoreContext, binding: SessionBinding): Promise<void> {
  await atomicWriteJson(pathsFor(ctx).sessionFile(binding.sessionId), binding)
  ctx.readModel.sessionBindings.set(binding.sessionId, binding)
}

export function normalizeDraftMeta(value: unknown): DraftMeta | null {
  if (!isRecord(value)) return null
  const {id, kind, tmSlug, title, sourceSessionId, sourceSessionTitle, baseVersion, createdAt, updatedAt} = value
  if (typeof id !== 'string' || !isSafeId(id) || (kind !== 'train' && kind !== 'create') || typeof tmSlug !== 'string') return null
  if (typeof title !== 'string' || typeof createdAt !== 'number' || typeof updatedAt !== 'number') return null
  return {
    id,
    kind,
    tmSlug,
    title,
    sourceSessionId: typeof sourceSessionId === 'string' ? sourceSessionId : null,
    sourceSessionTitle: typeof sourceSessionTitle === 'string' ? sourceSessionTitle : null,
    baseVersion: typeof baseVersion === 'string' ? baseVersion : null,
    createdAt,
    updatedAt,
  }
}

export async function listDraftMetaFiles(ctx: StoreContext): Promise<string[]> {
  const paths = pathsFor(ctx)
  const dirs = await listSubdirectories(paths.draftsRoot)
  const out: string[] = []
  for (const name of dirs) {
    if (isSafeId(name) && (await isFile(paths.draftMetaFile(name)))) out.push(name)
  }
  return out
}

export async function loadDraftBundle(ctx: StoreContext, draftId: string): Promise<DraftBundle | null> {
  const paths = pathsFor(ctx)
  const metaPath = paths.draftMetaFile(draftId)
  if (!(await isFile(metaPath))) return null
  const meta = normalizeDraftMeta(parseJsonSafe(await readFile(metaPath, 'utf8')))
  if (meta === null) return null
  const overlay: Record<string, UnitTarget> = {}
  if (await isFile(paths.draftOverlayFile(draftId))) {
    const raw = parseJsonSafe(await readFile(paths.draftOverlayFile(draftId), 'utf8'))
    if (isRecord(raw)) {
      for (const [key, value] of Object.entries(raw)) {
        if (isRecord(value)) overlay[key] = value as unknown as UnitTarget
      }
    }
  }
  return {meta, overlay}
}

export async function saveDraftBundle(ctx: StoreContext, bundle: DraftBundle): Promise<void> {
  const paths = pathsFor(ctx)
  await atomicWriteJson(paths.draftOverlayFile(bundle.meta.id), bundle.overlay)
  await atomicWriteJson(paths.draftMetaFile(bundle.meta.id), bundle.meta)
}

export function treeText(tree: CapabilityTree, relPath: string): string | null {
  if (!Object.hasOwn(tree, relPath)) return null
  return decoder.decode(tree[relPath])
}

export async function readActiveVersionMeta(ctx: StoreContext, slug: string): Promise<{front: TeammateFrontMatter; body: string} | null> {
  const tmPath = join(pathsFor(ctx).teammateDir(slug), 'TEAMMATE.md')
  if (!(await isFile(tmPath))) return null
  return parseTeammateMd(await readFile(tmPath, 'utf8'))
}

export async function readWorkingTreeIfExists(ctx: StoreContext, slug: string): Promise<CapabilityTree | null> {
  const dir = pathsFor(ctx).teammateDir(slug)
  if (!(await isDir(dir))) return null
  return readTreeFromDir(dir)
}

export async function requireWorkingTree(ctx: StoreContext, slug: string): Promise<CapabilityTree> {
  const tree = await readWorkingTreeIfExists(ctx, slug)
  if (tree === null || !Object.hasOwn(tree, 'TEAMMATE.md')) throw new StoreError('tm/not-found', `Active teammate not found: ${assertSlug(slug)}`)
  return tree
}

export async function listVersionKeys(ctx: StoreContext, slug: string): Promise<string[]> {
  const dirs = await listSubdirectories(join(pathsFor(ctx).versionsRoot, assertSlug(slug)))
  const out: string[] = []
  for (const name of dirs) {
    if (isSemver(name)) out.push(name)
  }
  return out.sort(compareSemver)
}

export async function hasSnapshotFor(ctx: StoreContext, slug: string, version?: string): Promise<boolean> {
  if (version !== undefined) return isDir(pathsFor(ctx).versionTreeDir(slug, version))
  const keys = await listVersionKeys(ctx, slug)
  return keys.length > 0
}

export async function readSnapshotTree(ctx: StoreContext, slug: string, version: string): Promise<CapabilityTree | null> {
  const dir = pathsFor(ctx).versionTreeDir(slug, version)
  if (!(await isDir(dir))) return null
  return readTreeFromDir(dir)
}

export async function readSnapshotMeta(ctx: StoreContext, slug: string, version: string): Promise<SnapshotMeta> {
  const file = pathsFor(ctx).versionMetaFile(slug, version)
  const raw = (await isFile(file)) ? parseJsonSafe(await readFile(file, 'utf8')) : null
  const rec = isRecord(raw) ? raw : {}
  return {
    version: typeof rec.version === 'string' ? rec.version : version,
    createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : 0,
    note: typeof rec.note === 'string' ? rec.note : '',
    origin: typeof rec.origin === 'string' ? rec.origin : 'snapshot',
    ...(typeof rec.originalVersion === 'string' ? {originalVersion: rec.originalVersion} : {}),
    ...(typeof rec.sourceDraftId === 'string' ? {sourceDraftId: rec.sourceDraftId} : {}),
    ...(typeof rec.sourceDraftTitle === 'string' ? {sourceDraftTitle: rec.sourceDraftTitle} : {}),
    ...(typeof rec.sourceSessionId === 'string' ? {sourceSessionId: rec.sourceSessionId} : {}),
    ...(typeof rec.treeHash === 'string' ? {treeHash: rec.treeHash} : {}),
  }
}

export async function existingSlugs(ctx: StoreContext): Promise<Set<string>> {
  const paths = pathsFor(ctx)
  const out = new Set<string>(ctx.readModel.teammates.keys())
  for (const name of [...(await listSubdirectories(paths.teammatesRoot)), ...(await listSubdirectories(paths.versionsRoot))]) {
    if (isValidSlug(name)) out.add(name)
  }
  return out
}

export function updateUnratedReadModel(map: Map<string, TaskInvocation[]>, rootId: string, inv: TaskInvocation, max = 20, maxRoots = 512): void {
  const keep = inv.status !== 'running' && inv.agentScore === null && inv.userScore === null
  const prev = map.get(rootId) ?? []
  const next: TaskInvocation[] = []
  let inserted = false
  for (const item of prev) {
    if (item.id === inv.id) continue
    if (!inserted && keep && inv.startedAt >= item.startedAt) {
      next.push(inv)
      inserted = true
    }
    next.push(item)
  }
  if (!inserted && keep) next.push(inv)
  if (next.length === 0) {
    map.delete(rootId)
    return
  }
  if (!map.has(rootId) && map.size >= maxRoots) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(rootId, next.slice(0, max))
}

export function trackInvocationInReadModel(model: ReadModel, inv: TaskInvocation, maxSlugIndex = 10000): void {
  if (!model.invocationSlugs.has(inv.id) && model.invocationSlugs.size >= maxSlugIndex) {
    const oldest = model.invocationSlugs.keys().next().value
    if (oldest !== undefined) model.invocationSlugs.delete(oldest)
  }
  model.invocationSlugs.set(inv.id, inv.tmSlug)
  updateUnratedReadModel(model.unratedSettled, inv.rootSessionId, inv)
  const prev = inv.childSessionId === null ? undefined : model.latestSegmentByChild.get(inv.childSessionId)
  if (inv.childSessionId !== null && (prev === undefined || inv.segment >= prev.segment)) {
    model.latestSegmentByChild.set(inv.childSessionId, inv)
    model.childMap.set(inv.childSessionId, {tmSlug: inv.tmSlug, lastVersion: inv.tmVersion})
  }
}

export async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const idx = next
      next += 1
      results[idx] = await fn(items[idx])
    }
  }
  const count = Math.max(1, Math.min(limit, items.length))
  const workers: Promise<void>[] = []
  for (let i = 0; i < count; i += 1) workers.push(worker())
  await Promise.all(workers)
  return results
}
