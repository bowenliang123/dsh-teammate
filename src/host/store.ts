import {randomUUID} from 'node:crypto'
import {mkdir, rm} from 'node:fs/promises'
import type {TeamMateApi} from '../shared/api'
import {INITIAL_VERSION} from '../shared/constants'
import type {
  DraftDetailDto,
  DraftMeta,
  DraftSummary,
  FileDiffDto,
  HomeData,
  ImportResult,
  MemberDetailDto,
  SessionBinding,
  SessionBindingDto,
  SessionModeDto,
  TaskInvocation,
  TaskListResult,
  TeammateFrontMatter,
  TeammateSummary,
  TranscriptPage,
  WorkbenchDto,
} from '../shared/types'
import {computeFileDiffs} from './diff'
import type {SessionEventLike} from './dshTypes'
import {StoreError} from './errors'
import {hashTree, removeDir, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from './fsTree'
import {KeyedMutex} from './mutex'
import {bumpMinor, makeUniqueSlug, makeUniqueVersion} from './paths'
import {normalizeHue, parseTeammateMd, serializeTeammateMd} from './spec'
import {
  acquireSlugLock,
  assertSlug,
  clearReadModel,
  createReadModel,
  emitChange,
  existingSlugs,
  isDir,
  isFile,
  listDraftMetaFiles,
  listVersionKeys,
  loadDraftBundle,
  pathsFor,
  readActiveVersionMeta,
  readSnapshotTree,
  requireWorkingTree,
  saveSessionBinding,
  treeText,
  type SnapshotMeta,
  type StoreChangeEvent,
  type StoreContext,
  type StoreOptions,
} from './storeCore'
import {
  acceptDraft as acceptDraftRecord,
  computeActiveDraftChangesForSession as computeActiveDraftRecord,
  deleteDraftPath as deleteDraftPathRecord,
  discardDraft as discardDraftRecord,
  ensureActiveDraftForSession as ensureActiveDraftRecord,
  readDraftTargetText as readDraftTargetTextRecord,
  writeDraftPath as writeDraftPathRecord,
  type DraftAcceptResult,
  type DraftWriteSummary,
} from './storeDrafts'
import {handleExternalWorkingEdit as handleExternalWorkingEditRecord} from './storeExternal'
import {exportToHostFolder as exportToHostFolderTree, importFromHostFolder as importFromHostFolderTree} from './storeImport'
import {
  appendSegmentForChild as appendSegmentRecord,
  finishInvocationRecord,
  listInvocationsFromDisk as listInvocationsRecord,
  listTasks as listTasksRecord,
  loadInvocation as loadInvocationRecord,
  readTranscriptPage,
  recordAgentScore as recordAgentScoreRecord,
  recordUserScore as recordUserScoreRecord,
  saveInvocation as saveInvocationRecord,
  selectLatestSettledByEndedAt,
  selectLatestSettledBySegment,
  settleInvocationRecord,
  startSegmentRecord,
  type AppendChildSegmentInput,
  type InvocationDiskFilter,
  type SegmentStartInput,
  type SettleOptions,
} from './storeInvocations'
import {
  buildWorkbenchDto,
  getDraftDetail,
  getMemberDetailResilient,
  getOverviewData,
  getSessionModeRecord,
  listDraftsData,
  listSessionBindingsDto,
  rebuildReadModelData,
  registerSessionRecord,
  setSessionModeRecord,
} from './storeRecords'
import {replaceFrontMatterFields} from './yamlDoc'

const encoder = new TextEncoder()
const enc = (s: string): Uint8Array => encoder.encode(s)

export class TeammateStore implements TeamMateApi {
  readonly ctx: StoreContext
  private readonly options: StoreOptions
  private readonly listeners = new Set<(ev: StoreChangeEvent) => void>()
  private disposed = false
  private readonly hasActiveCb = (slug: string): boolean => this.hasActiveTeammate(slug)
  private readonly isLiveCb = (id: string): boolean => this.options.isSessionLive?.(id) ?? false
  private readonly getDraftForWorkbench = (draftId: string): Promise<DraftDetailDto> => this.getDraft({draftId})

  constructor(rootDir: string, options: StoreOptions = {}) {
    this.options = options
    this.ctx = {
      rootDir,
      mutex: new KeyedMutex(),
      emit: ev => {
        this.emitInternal(ev)
      },
      readModel: createReadModel(),
      now: options.now ?? Date.now,
      rand: options.rand ?? randomUUID,
    }
  }

  async init(): Promise<void> {
    const p = pathsFor(this.ctx)
    await mkdir(p.rootDir, {recursive: true})
    for (const dir of [p.teammatesRoot, p.versionsRoot, p.draftsRoot, p.sessionsRoot, p.modesRoot, p.invocationsRoot]) {
      await mkdir(dir, {recursive: true})
    }
    await rm(p.stagingRoot, {recursive: true, force: true})
    await mkdir(p.stagingRoot, {recursive: true})
    await rebuildReadModelData(this.ctx)
  }

  dispose(): void {
    this.disposed = true
    this.listeners.clear()
    clearReadModel(this.ctx.readModel)
  }

  onChange(cb: (ev: StoreChangeEvent) => void): () => void {
    this.listeners.add(cb)
    return () => {
      this.listeners.delete(cb)
    }
  }

  getRootDir(): string {
    return this.ctx.rootDir
  }

  getContext(): StoreContext {
    return this.ctx
  }

  getVersionTreeDir(slug: string, version: string): string {
    return pathsFor(this.ctx).versionTreeDir(slug, version)
  }

  getWorkingTreeDir(slug: string): string {
    return pathsFor(this.ctx).teammateDir(slug)
  }

  recordChildEpochVersion(childSessionId: string, tmSlug: string, version: string): void {
    this.ctx.readModel.childMap.set(childSessionId, {tmSlug, lastVersion: version})
  }

  runExclusiveSlug<T>(slug: string, fn: () => Promise<T>): Promise<T> {
    return acquireSlugLock(this.ctx, slug, fn)
  }

  async rebuildReadModel(): Promise<void> {
    await rebuildReadModelData(this.ctx)
  }

  getOverview(): Promise<HomeData> {
    return getOverviewData(this.ctx)
  }

  getMember(req: {slug: string}): Promise<MemberDetailDto> {
    return getMemberDetailResilient(this.ctx, req)
  }

  listDrafts(req: {tmSlug?: string}): Promise<{items: DraftSummary[]; stats: {draftCount: number; teammateCount: number; itemCount: number}}> {
    return listDraftsData(this.ctx, req)
  }

  getDraft(req: {draftId: string}): Promise<DraftDetailDto> {
    return getDraftDetail(this.ctx, req.draftId)
  }

  async createQuick(req: {title: string; summary: string; hue?: string; model?: string; reasoningEffort?: string}): Promise<{slug: string; version: string}> {
    const title = req.title.trim()
    if (title === '') throw new StoreError('tm/invalid-request', 'Teammate title must be non-empty')
    const reqSummary = req.summary.trim()
    const summary = reqSummary === '' ? title : reqSummary
    const result = await this.ctx.mutex.runExclusive('store:slug-alloc', async () => {
      const existing = await existingSlugs(this.ctx)
      const slug = makeUniqueSlug(title, existing, this.ctx.rand)
      return acquireSlugLock(this.ctx, slug, async () => {
        const trimmedModel = req.model?.trim() ?? ''
        const trimmedEffort = req.reasoningEffort ?? ''
        const front: TeammateFrontMatter = {
          name: slug,
          title,
          summary,
          version: INITIAL_VERSION,
          hue: normalizeHue(req.hue),
          tags: [],
          ...(trimmedModel !== '' ? {model: trimmedModel} : {}),
          ...(trimmedEffort !== '' ? {reasoningEffort: trimmedEffort} : {}),
        }
        const rawTm = serializeTeammateMd(front, `# ${title}\n\n${summary}\n`)
        parseTeammateMd(rawTm)
        const tree: CapabilityTree = {'TEAMMATE.md': enc(rawTm), 'prompts/10-identity.md': enc(`# ${title}\nYou are ${title}. ${summary}\n`)}
        const meta: SnapshotMeta = {version: INITIAL_VERSION, createdAt: this.ctx.now(), note: 'Initial version', origin: 'create', treeHash: hashTree(tree)}
        await writeSnapshotDir(pathsFor(this.ctx).versionDir(slug, INITIAL_VERSION), tree, meta)
        await syncWorkingDir(pathsFor(this.ctx).teammateDir(slug), tree)
        await rebuildReadModelData(this.ctx)
        return {slug, version: INITIAL_VERSION}
      })
    })
    emitChange(this.ctx, ['teammates', 'versions'], result.slug)
    return result
  }

  async duplicateMember(req: {slug: string}): Promise<{slug: string; version: string}> {
    assertSlug(req.slug)
    const sourceTree = await requireWorkingTree(this.ctx, req.slug)
    const rawTm = treeText(sourceTree, 'TEAMMATE.md') ?? ''
    const sourceFront = parseTeammateMd(rawTm).front
    const result = await this.ctx.mutex.runExclusive('store:slug-alloc', async () => {
      const existing = await existingSlugs(this.ctx)
      const newSlug = makeUniqueSlug(sourceFront.title, existing, this.ctx.rand)
      return acquireSlugLock(this.ctx, newSlug, async () => {
        const nextRaw = replaceFrontMatterFields(rawTm, {name: newSlug, title: `${sourceFront.title} Copy`.slice(0, 60), version: INITIAL_VERSION}, [])
        parseTeammateMd(nextRaw)
        const nextTree: CapabilityTree = {...sourceTree, 'TEAMMATE.md': enc(nextRaw)}
        const meta: SnapshotMeta = {version: INITIAL_VERSION, createdAt: this.ctx.now(), note: `Duplicated from ${req.slug}`, origin: 'duplicate', treeHash: hashTree(nextTree)}
        await writeSnapshotDir(pathsFor(this.ctx).versionDir(newSlug, INITIAL_VERSION), nextTree, meta)
        await syncWorkingDir(pathsFor(this.ctx).teammateDir(newSlug), nextTree)
        await rebuildReadModelData(this.ctx)
        return {slug: newSlug, version: INITIAL_VERSION}
      })
    })
    emitChange(this.ctx, ['teammates', 'versions'], result.slug)
    return result
  }

  async deleteMember(req: {slug: string}): Promise<{deleted: true}> {
    assertSlug(req.slug)
    const p = pathsFor(this.ctx)
    const result = await acquireSlugLock(this.ctx, req.slug, async () => {
      if (!(await isDir(p.teammateDir(req.slug)))) throw new StoreError('tm/not-found', `Teammate not found: ${req.slug}`)
      await removeDir(p.teammateDir(req.slug))
      const removedDrafts = new Set<string>()
      for (const id of await listDraftMetaFiles(this.ctx)) {
        const bundle = await loadDraftBundle(this.ctx, id)
        if (bundle?.meta.tmSlug === req.slug) {
          removedDrafts.add(id)
          await removeDir(p.draftDir(id))
        }
      }
      for (const b of Array.from(this.ctx.readModel.sessionBindings.values())) {
        if (b.activeDraftId !== null && removedDrafts.has(b.activeDraftId)) await saveSessionBinding(this.ctx, {...b, activeDraftId: null, lastActivityAt: this.ctx.now()})
      }
      await rebuildReadModelData(this.ctx)
      return {deleted: true as const}
    })
    emitChange(this.ctx, ['teammates', 'drafts', 'sessions'], req.slug)
    return result
  }

  async restoreMember(req: {slug: string}): Promise<{slug: string; version: string}> {
    assertSlug(req.slug)
    const p = pathsFor(this.ctx)
    const result = await acquireSlugLock(this.ctx, req.slug, async () => {
      const versions = await listVersionKeys(this.ctx, req.slug)
      const latest = versions.at(-1)
      if (latest === undefined) throw new StoreError('tm/not-found', `No snapshots found to restore teammate: ${req.slug}`)
      const snapTree = await readSnapshotTree(this.ctx, req.slug, latest)
      if (snapTree === null || !Object.hasOwn(snapTree, 'TEAMMATE.md')) throw new StoreError('tm/not-found', `Latest snapshot tree missing for: ${req.slug}`)
      await syncWorkingDir(p.teammateDir(req.slug), snapTree)
      await rebuildReadModelData(this.ctx)
      return {slug: req.slug, version: latest}
    })
    emitChange(this.ctx, ['teammates', 'versions', 'sessions'], req.slug)
    return result
  }

  async diffVersion(req: {tmSlug: string; fromVersion: string}): Promise<{toVersion: string; files: FileDiffDto[]}> {
    assertSlug(req.tmSlug)
    const fromTree = await readSnapshotTree(this.ctx, req.tmSlug, req.fromVersion)
    if (fromTree === null) throw new StoreError('tm/not-found', `Snapshot not found: ${req.tmSlug}@${req.fromVersion}`)
    const activeMeta = await readActiveVersionMeta(this.ctx, req.tmSlug)
    if (activeMeta === null) throw new StoreError('tm/not-found', `Active teammate not found: ${req.tmSlug}`)
    const currentTree = await requireWorkingTree(this.ctx, req.tmSlug)
    return {toVersion: activeMeta.front.version, files: computeFileDiffs(fromTree, currentTree)}
  }

  async rollbackVersion(req: {tmSlug: string; version: string; note?: string}): Promise<{version: string}> {
    assertSlug(req.tmSlug)
    const p = pathsFor(this.ctx)
    const result = await acquireSlugLock(this.ctx, req.tmSlug, async () => {
      const snapTree = await readSnapshotTree(this.ctx, req.tmSlug, req.version)
      if (snapTree === null || !Object.hasOwn(snapTree, 'TEAMMATE.md')) throw new StoreError('tm/not-found', `Snapshot not found: ${req.tmSlug}@${req.version}`)
      const activeMeta = await readActiveVersionMeta(this.ctx, req.tmSlug)
      if (activeMeta === null) throw new StoreError('tm/not-found', `Active teammate not found: ${req.tmSlug}`)
      const existingVersions = new Set(await listVersionKeys(this.ctx, req.tmSlug))
      const nextVersion = makeUniqueVersion(bumpMinor(activeMeta.front.version), existingVersions)
      const nextRawTm = replaceFrontMatterFields(treeText(snapTree, 'TEAMMATE.md') ?? '', {name: req.tmSlug, version: nextVersion}, [])
      parseTeammateMd(nextRawTm)
      const nextTree: CapabilityTree = {...snapTree, 'TEAMMATE.md': enc(nextRawTm)}
      const meta: SnapshotMeta = {version: nextVersion, createdAt: this.ctx.now(), note: req.note ?? '', origin: 'rollback', treeHash: hashTree(nextTree)}
      await writeSnapshotDir(p.versionDir(req.tmSlug, nextVersion), nextTree, meta)
      await syncWorkingDir(p.teammateDir(req.tmSlug), nextTree)
      await rebuildReadModelData(this.ctx)
      return {version: nextVersion}
    })
    emitChange(this.ctx, ['teammates', 'versions', 'drafts'], req.tmSlug)
    return result
  }

  getSessionBindings(): Promise<{bindings: SessionBindingDto[]}> {
    return Promise.resolve({bindings: listSessionBindingsDto(this.ctx, this.hasActiveCb, this.isLiveCb)})
  }

  registerSession(req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string; activeDraftId?: string}): Promise<{binding: SessionBindingDto}> {
    return registerSessionRecord(this.ctx, req, {now: this.ctx.now, hasActive: this.hasActiveCb, isLive: this.isLiveCb, onModeChange: this.options.onModeChange})
  }

  getSessionMode(req: {sessionId: string}): Promise<SessionModeDto> {
    return getSessionModeRecord(this.ctx, req.sessionId, this.hasActiveCb)
  }

  setSessionMode(req: {sessionId: string; mode: string}): Promise<SessionModeDto> {
    return setSessionModeRecord(this.ctx, req, {now: this.ctx.now, hasActive: this.hasActiveCb, onModeChange: this.options.onModeChange})
  }

  getWorkbench(req: {sessionId: string}): Promise<WorkbenchDto> {
    return buildWorkbenchDto(this.ctx, req.sessionId, {hasActive: this.hasActiveCb, isLive: this.isLiveCb, getDraft: this.getDraftForWorkbench})
  }

  hasActiveTeammate(slug: string): boolean {
    return this.ctx.readModel.teammates.has(slug)
  }

  getCachedDraftSummaries(): DraftSummary[] {
    return Array.from(this.ctx.readModel.draftSummaries.values())
  }

  getCachedModes(): Map<string, string> {
    return new Map(this.ctx.readModel.modes)
  }

  getCachedSessionBinding(sessionId: string): SessionBinding | null {
    return this.getSessionBindingCached(sessionId)
  }

  getSessionBindingCached(sessionId: string): SessionBinding | null {
    return this.ctx.readModel.sessionBindings.get(sessionId) ?? null
  }

  getSessionModeCached(sessionId: string): string {
    return this.ctx.readModel.modes.get(sessionId) ?? 'auto'
  }

  getTeammateSummaryCached(slug: string): TeammateSummary | null {
    return this.ctx.readModel.teammates.get(slug) ?? null
  }

  listTeammateSummariesCached(): TeammateSummary[] {
    return Array.from(this.ctx.readModel.teammates.values())
  }

  getActiveDraftSummaryCached(sessionId: string): DraftSummary | null {
    const b = this.ctx.readModel.sessionBindings.get(sessionId)
    const draftId = b?.activeDraftId ?? null
    if (draftId === null) return null
    return this.ctx.readModel.draftSummaries.get(draftId) ?? null
  }

  getChildBindingCached(childSessionId: string): {tmSlug: string; lastVersion: string} | null {
    return this.ctx.readModel.childMap.get(childSessionId) ?? null
  }

  getLatestSegmentByChildCached(childSessionId: string): TaskInvocation | undefined {
    return this.ctx.readModel.latestSegmentByChild.get(childSessionId)
  }

  getUnratedSettledForRoot(rootSessionId: string): TaskInvocation[] {
    return this.ctx.readModel.unratedSettled.get(rootSessionId) ?? []
  }

  getActiveTree(slug: string): Promise<CapabilityTree> {
    return requireWorkingTree(this.ctx, slug)
  }

  async getActiveVersion(slug: string): Promise<string> {
    assertSlug(slug)
    const p = pathsFor(this.ctx)
    const keys = await listVersionKeys(this.ctx, slug)
    for (const v of [...keys].reverse()) {
      if (await isFile(p.versionMetaFile(slug, v))) return v
    }
    const meta = await readActiveVersionMeta(this.ctx, slug)
    if (meta === null) throw new StoreError('tm/not-found', `Active teammate not found: ${slug}`)
    return meta.front.version
  }

  getValidationWarnings(slug: string): string[] {
    return [...(this.ctx.readModel.validationWarnings.get(slug) ?? [])]
  }

  recordDraftWarning(slug: string, warning: string): void {
    const cur = this.ctx.readModel.validationWarnings.get(slug) ?? []
    if (!cur.includes(warning)) this.ctx.readModel.validationWarnings.set(slug, [...cur, warning])
    emitChange(this.ctx, ['teammates'], slug)
  }

  clearValidationWarnings(slug: string): void {
    const had = this.ctx.readModel.validationWarnings.delete(slug)
    if (had) emitChange(this.ctx, ['teammates'], slug)
  }

  handleExternalWorkingEdit(slug: string): Promise<void> {
    return handleExternalWorkingEditRecord(this, slug)
  }

  acceptDraft(req: {draftId: string; changeKeys?: string[]; newVersion?: string; note?: string}): Promise<DraftAcceptResult> {
    return acceptDraftRecord(this.ctx, req)
  }

  discardDraft(req: {draftId: string}): Promise<{discarded: true; tmSlug: string}> {
    return discardDraftRecord(this.ctx, req.draftId)
  }

  writeDraftForSession(sessionId: string, path: string, content: string, reason?: string, draftTitle?: string): Promise<DraftWriteSummary> {
    return writeDraftPathRecord(this.ctx, sessionId, path, content, reason, draftTitle)
  }

  deleteDraftForSession(sessionId: string, path: string, reason?: string): Promise<DraftWriteSummary> {
    return deleteDraftPathRecord(this.ctx, sessionId, path, reason)
  }

  listActiveDraftForSession(sessionId: string): Promise<DraftDetailDto | null> {
    return computeActiveDraftRecord(this.ctx, sessionId)
  }

  computeActiveDraftChangesForSession(sessionId: string): Promise<DraftDetailDto | null> {
    return this.listActiveDraftForSession(sessionId)
  }

  readDraftPathForSession(sessionId: string, relPath: string): Promise<{path: string; content: string}> {
    return readDraftTargetTextRecord(this.ctx, sessionId, relPath)
  }

  ensureActiveDraftForSession(sessionId: string, draftTitle?: string): Promise<DraftMeta> {
    return ensureActiveDraftRecord(this.ctx, sessionId, draftTitle)
  }

  startDraftForTurn(sessionId: string, title?: string): Promise<DraftMeta> {
    return this.ensureActiveDraftForSession(sessionId, title)
  }

  saveInvocation(inv: TaskInvocation): Promise<void> {
    return saveInvocationRecord(this.ctx, inv)
  }

  getInvocation(id: string): Promise<TaskInvocation | null> {
    return loadInvocationRecord(this.ctx, id)
  }

  updateInvocation(inv: TaskInvocation): Promise<void> {
    return this.saveInvocation(inv)
  }

  recordAgentScore(req: {invocationId: string; score: number; comment?: string; rootSessionId?: string}): Promise<{invocation: TaskInvocation; userScoreKept: boolean}> {
    return recordAgentScoreRecord(this.ctx, req)
  }

  rateByAgent(invocationId: string, score: number, comment: string | undefined, rootSessionId: string): Promise<{invocation: TaskInvocation; userScoreKept: boolean}> {
    return this.recordAgentScore({invocationId, score, comment, rootSessionId})
  }

  recordUserScore(req: {invocationId: string; score: number; comment?: string}): Promise<TaskInvocation> {
    return recordUserScoreRecord(this.ctx, req)
  }

  async rateTask(req: {invocationId: string; score: number; comment?: string}): Promise<{invocation: TaskInvocation}> {
    const invocation = await this.recordUserScore(req)
    return {invocation}
  }

  listTasks(req: {tmSlug?: string; version?: string; limit?: number; beforeStartedAt?: number; beforeId?: string}): Promise<TaskListResult> {
    return listTasksRecord(this.ctx, req)
  }

  listInvocationsFromDisk(filter?: InvocationDiskFilter): Promise<TaskInvocation[]> {
    return listInvocationsRecord(this.ctx, filter)
  }

  findInvocationsByRoot(rootSessionId: string): Promise<TaskInvocation[]> {
    return this.listInvocationsFromDisk({rootSessionId})
  }

  findInvocationsByChild(childSessionId: string): Promise<TaskInvocation[]> {
    return this.listInvocationsFromDisk({childSessionId})
  }

  async findLatestSettledForChild(childSessionId: string): Promise<TaskInvocation | null> {
    const list = await this.findInvocationsByChild(childSessionId)
    return selectLatestSettledBySegment(list, childSessionId)
  }

  async findLatestRateableForChild(childSessionId: string): Promise<TaskInvocation | null> {
    const list = await this.findInvocationsByChild(childSessionId)
    return selectLatestSettledByEndedAt(list, childSessionId)
  }

  startInvocationSegment(input: SegmentStartInput): Promise<TaskInvocation> {
    return startSegmentRecord(this.ctx, input)
  }

  appendChildSegment(input: AppendChildSegmentInput): Promise<TaskInvocation> {
    return appendSegmentRecord(this.ctx, input)
  }

  settleInvocationSegment(req: {invocationId: string} & SettleOptions): Promise<TaskInvocation> {
    return settleInvocationRecord(this.ctx, req)
  }

  finishInvocationSegment(req: {invocationId: string; events?: readonly SessionEventLike[]; reasonKind?: string; endEventIndex?: number | null}): Promise<TaskInvocation> {
    return finishInvocationRecord(this.ctx, req)
  }

  readTranscript(req: {sessionId: string; beforeItemIndex?: number; sinceItemIndex?: number; limit?: number}): Promise<TranscriptPage> {
    return readTranscriptPage({sessionQuery: this.options.sessionQuery, isSessionRunning: this.options.isSessionRunning}, req)
  }
  importFromHostFolder(req: {path: string; conflictPolicy?: 'rename' | 'overwrite'; overwriteConfirmed?: boolean}): Promise<ImportResult> {
    return importFromHostFolderTree(this, req)
  }

  exportToHostFolder(req: {slug: string; targetDir: string; mode?: 'package' | 'archive'; includeResources?: boolean; overwriteConfirmed?: boolean}): Promise<{path: string}> {
    return exportToHostFolderTree(this, req)
  }

  private emitInternal(ev: StoreChangeEvent): void {
    if (this.disposed) return
    const callbacks: Array<(ev: StoreChangeEvent) => void> = []
    if (this.options.emit !== undefined) callbacks.push(this.options.emit)
    for (const cb of this.listeners) callbacks.push(cb)
    for (const cb of callbacks) {
      try {
        cb(ev)
      } catch (err) {
        void err
      }
    }
  }
}
