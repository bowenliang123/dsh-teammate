import {type TeamMateApi} from '../shared/api'
import {CLIENT_ROUTES} from '../shared/constants'
import {
  type DraftDetailDto,
  type DraftSummary,
  type HomeData,
  type MemberDetailDto,
  type SessionBindingDto,
  type SessionModeDto,
  type SseChangeFrame,
  type TaskInvocation,
  type TaskListResult,
  type TranscriptItem,
  type WorkbenchDto,
} from '../shared/types'
import {type ClientApi} from './api'
import {nextFocusAfterAccept, pickFocusedDraft, selectedKeysFor} from './format'
import {activeTaskQueryKeys, computeMoreTasksWindow, computeOlderWindow} from './pagination'
import {initialSelection, selectionReducer, type SelectionAction, type SelectionState} from './selection'
import {createSseClient} from './sse'
import {boundedPut, mapWithConcurrency} from './storeMap'

export {appendTaskItems, mergeOlderItems} from './pagination'
const MAX_MEMBER_DETAILS = 12
const MAX_DRAFT_DETAILS = 8
const MAX_WORKBENCH = 4
const MAX_TRANSCRIPTS = 4
const MAX_TASK_LISTS = 4
const MAX_MODES = 64
const MAX_PER_DRAFT_UI = 20
const MAX_TRANSCRIPT_ITEMS = 200
const MAX_TASK_ITEMS = 200
const TASK_PAGE_SIZE = 50
const MAX_RELOAD_MODES_ON_READY = 8
export type SliceStatus = 'idle' | 'loading' | 'ready' | 'error'
export interface DetailEntry<T> {
  status: SliceStatus
  data: T | null
  error: string | null
  stale: boolean
}
export interface DraftsListSlice {
  items: DraftSummary[]
  stats: {draftCount: number; teammateCount: number; itemCount: number} | null
  loading: boolean
  error: string | null
  stale: boolean
  loadedAt: number
}
export interface TranscriptSlice {
  items: TranscriptItem[]
  totalItems: number
  startItemIndex: number
  endItemIndex: number
  hasMoreBefore: boolean
  running: boolean
  loading: boolean
  loadingOlder: boolean
  error: string | null
  stale: boolean
  loadedAt: number
}
export interface TaskListSlice {
  items: TaskInvocation[]
  total: number
  fetchedCount?: number
  hasMore?: boolean
  stats: TaskListResult['stats'] | null
  loading: boolean
  loadingMore: boolean
  error: string | null
  stale: boolean
  loadedAt: number
  query: {tmSlug?: string; version?: string}
}
export interface DraftUiState {
  mode: 'semantic' | 'file'
  kindFilter: string
  versionInput: string | undefined
}
export interface StoreSnapshot {
  overview: HomeData | null
  overviewLoading: boolean
  overviewError: string | null
  draftsList: DraftsListSlice
  memberDetails: Record<string, DetailEntry<MemberDetailDto> | undefined>
  draftDetails: Record<string, DetailEntry<DraftDetailDto> | undefined>
  workbench: Record<string, DetailEntry<WorkbenchDto> | undefined>
  transcripts: Record<string, TranscriptSlice | undefined>
  taskLists: Record<string, TaskListSlice | undefined>
  modes: Record<string, SessionModeDto | undefined>
  sessionBindings: SessionBindingDto[]
  sessionBindingsLoading: boolean
  sessionBindingsError: string | null
  sessionBindingsLoadedAt: number
  selection: SelectionState
  draftSelection: Record<string, string[] | undefined>
  perDraftUi: Record<string, DraftUiState | undefined>
  notice: {id: number; text: string} | null
}
export interface SseRoutePlan {
  refreshOverview: boolean
  refreshDraftsList: boolean
  refreshSessionBindings: boolean
  refreshMemberSlugs: string[]
  staleMembers: boolean
  refreshDraftIds: string[]
  staleDrafts: boolean
  refreshWorkbenchSessionIds: string[]
  staleWorkbenches: boolean
  refreshTranscriptSession: string | null
  staleTranscripts: boolean
  refreshTaskQueryKeys: string[]
  staleTasks: boolean
  invalidateModes: boolean
  refreshModeSessionIds: string[]
}
export interface SseController {
  start(): void
  dispose(): void
}
export interface TeamStoreSseOptions {
  onFrame: (frame: SseChangeFrame) => void
  onStatus?: (status: 'open' | 'reconnecting') => void
}
export interface TeamStoreDeps {
  api: ClientApi
  makeSse?: (opts: TeamStoreSseOptions) => SseController
  now?: () => number
}
interface SimpleSpec {
  loading: Partial<StoreSnapshot>
  fetch: () => Promise<Partial<StoreSnapshot>>
  error: (err: unknown) => Partial<StoreSnapshot>
}
interface DetailSpec<T> {
  mapKey: string
  trackKey: string
  epochPrefix: string
  dedupe: boolean
  skip: boolean
  max: number
  protect: ReadonlySet<string>
  getMap: () => Map<string, DetailEntry<T>>
  setMap: (map: Map<string, DetailEntry<T>>) => void
  fetcher: () => Promise<T>
}
function mapRecord<T>(map: ReadonlyMap<string, T>): Record<string, T | undefined> {
  return Object.fromEntries(map)
}
function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'Request failed'
}
function singleProtect(key: string): ReadonlySet<string> {
  return key === '' ? new Set<string>() : new Set([key])
}
function withoutKey<T>(obj: Record<string, T | undefined>, key: string): Record<string, T | undefined> {
  return Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key))
}
function markAllStale<T extends {stale: boolean}>(map: ReadonlyMap<string, T>): Map<string, T> {
  const next = new Map<string, T>()
  for (const [k, v] of map) {
    next.set(k, v.stale ? v : {...v, stale: true})
  }
  return next
}
function emptyTranscript(): TranscriptSlice {
  return {items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: false, loading: false, loadingOlder: false, error: null, stale: false, loadedAt: 0}
}
function openMemberSlug(snapshot: StoreSnapshot): string | null {
  const sel = snapshot.selection
  if (sel.view !== 'member' && sel.view !== 'memberSessions') return null
  return sel.memberId === '' ? null : sel.memberId
}
function openSessionId(snapshot: StoreSnapshot): string | null {
  const sel = snapshot.selection
  return sel.view === 'session' && sel.sessionId !== '' ? sel.sessionId : null
}
export function displayedDraftIds(snapshot: StoreSnapshot): string[] {
  const sel = snapshot.selection
  if (sel.view !== 'member' && sel.view !== 'drafts') return []
  switch (sel.view) {
    case 'member': {
      if (sel.tab !== 'training') return []
      const detail = snapshot.memberDetails[sel.memberId]?.data
      if (detail !== undefined && detail !== null) return detail.openDrafts.map(d => d.id)
      return snapshot.draftsList.items.filter(d => d.tmSlug === sel.memberId).map(d => d.id)
    }
    case 'drafts': {
      if (sel.draftsMode === 'overview') return []
      const items = sel.draftsFilterMember === 'all' ? snapshot.draftsList.items : snapshot.draftsList.items.filter(d => d.tmSlug === sel.draftsFilterMember)
      if (sel.draftsMode === 'focus') {
        const focused = pickFocusedDraft(items, sel.draftsFocusId)
        return focused === null ? [] : [focused.id]
      }
      return items.map(d => d.id)
    }
  }
}
export function routeSseTopics(frame: SseChangeFrame, snapshot: StoreSnapshot): SseRoutePlan {
  const openMember = openMemberSlug(snapshot)
  const openSession = openSessionId(snapshot)
  const visibleTasks = activeTaskQueryKeys(snapshot)
  if (frame.type === 'ready') {
    return {
      refreshOverview: true,
      refreshDraftsList: true,
      refreshSessionBindings: true,
      refreshMemberSlugs: openMember !== null ? [openMember] : [],
      staleMembers: true,
      refreshDraftIds: displayedDraftIds(snapshot),
      staleDrafts: true,
      refreshWorkbenchSessionIds: openSession !== null ? [openSession] : [],
      staleWorkbenches: true,
      refreshTranscriptSession: openSession,
      staleTranscripts: true,
      refreshTaskQueryKeys: visibleTasks,
      staleTasks: true,
      invalidateModes: true,
      refreshModeSessionIds: Object.keys(snapshot.modes).slice(0, MAX_RELOAD_MODES_ON_READY),
    }
  }
  const topics = new Set(frame.topics)
  const teammates = topics.has('teammates')
  const drafts = topics.has('drafts')
  const versions = topics.has('versions')
  const tasks = topics.has('tasks')
  const sessions = topics.has('sessions')
  const modes = topics.has('modes')
  const transcript = topics.has('transcript')
  const memberAffected = teammates || drafts || versions
  const draftAffected = drafts || versions || teammates
  const workbenchAffected = sessions || drafts || versions || teammates
  const taskAffected = tasks || teammates || versions
  const modeIds: string[] = []
  if (modes) {
    const sid = frame.sessionId ?? frame.id
    if (sid !== undefined && sid !== '') modeIds.push(sid)
  }
  let transcriptSession: string | null = null
  if (transcript) transcriptSession = frame.sessionId !== undefined && frame.sessionId !== '' ? (frame.sessionId === openSession ? frame.sessionId : null) : openSession
  return {
    refreshOverview: teammates || drafts || versions || tasks,
    refreshDraftsList: teammates || drafts || versions,
    refreshSessionBindings: sessions || teammates,
    refreshMemberSlugs: memberAffected && openMember !== null ? [openMember] : [],
    staleMembers: memberAffected,
    refreshDraftIds: draftAffected ? displayedDraftIds(snapshot) : [],
    staleDrafts: draftAffected,
    refreshWorkbenchSessionIds: workbenchAffected && openSession !== null ? [openSession] : [],
    staleWorkbenches: workbenchAffected,
    refreshTranscriptSession: transcriptSession,
    staleTranscripts: transcript || sessions,
    refreshTaskQueryKeys: taskAffected ? visibleTasks : [],
    staleTasks: taskAffected,
    invalidateModes: modes,
    refreshModeSessionIds: modeIds,
  }
}
export class TeamStore {
  private snapshot: StoreSnapshot
  private readonly deps: TeamStoreDeps
  private readonly makeSse: (opts: TeamStoreSseOptions) => SseController
  private readonly now: () => number
  private readonly listeners = new Set<() => void>()
  private readonly epochs = new Map<string, number>()
  private readonly inFlight = new Map<string, Promise<void>>()
  private readonly loadedModes = new Set<string>()
  private memberMap = new Map<string, DetailEntry<MemberDetailDto>>()
  private draftMap = new Map<string, DetailEntry<DraftDetailDto>>()
  private workbenchMap = new Map<string, DetailEntry<WorkbenchDto>>()
  private transcriptMap = new Map<string, TranscriptSlice>()
  private taskMap = new Map<string, TaskListSlice>()
  private modeMap = new Map<string, SessionModeDto>()
  private uiMap = new Map<string, DraftUiState>()
  private sse: SseController | null = null
  private disposed = false
  private noticeSeq = 0
  constructor(deps: TeamStoreDeps) {
    this.deps = deps
    this.makeSse = deps.makeSse ?? (opts => createSseClient({url: CLIENT_ROUTES.events, ...opts}))
    this.now = deps.now ?? (() => Date.now())
    this.snapshot = {
      overview: null,
      overviewLoading: false,
      overviewError: null,
      draftsList: {items: [], stats: null, loading: false, error: null, stale: false, loadedAt: 0},
      memberDetails: {},
      draftDetails: {},
      workbench: {},
      transcripts: {},
      taskLists: {},
      modes: {},
      sessionBindings: [],
      sessionBindingsLoading: false,
      sessionBindingsError: null,
      sessionBindingsLoadedAt: 0,
      selection: initialSelection(),
      draftSelection: {},
      perDraftUi: {},
      notice: null,
    }
  }
  getSnapshot = (): StoreSnapshot => this.snapshot
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  handleSseFrame = (frame: SseChangeFrame): void => {
    if (this.disposed) return
    this.applySsePlan(routeSseTopics(frame, this.snapshot))
  }
  start(): void {
    if (this.disposed || this.sse !== null) return
    this.sse = this.makeSse({onFrame: this.handleSseFrame})
    this.sse.start()
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    if (this.sse !== null) {
      this.sse.dispose()
      this.sse = null
    }
    this.epochs.clear()
    this.inFlight.clear()
    this.loadedModes.clear()
    this.listeners.clear()
    this.memberMap = new Map()
    this.draftMap = new Map()
    this.workbenchMap = new Map()
    this.transcriptMap = new Map()
    this.taskMap = new Map()
    this.modeMap = new Map()
    this.uiMap = new Map()
    this.snapshot = {...this.snapshot, memberDetails: {}, draftDetails: {}, workbench: {}, transcripts: {}, taskLists: {}, modes: {}, perDraftUi: {}, draftSelection: {}}
  }
  dispatchSelection(action: SelectionAction): void {
    const next = selectionReducer(this.snapshot.selection, action)
    if (next !== this.snapshot.selection) this.emit({selection: next})
  }
  toggleDraftKey(draftId: string, changeKey: string): void {
    const detail = this.draftMap.get(draftId)?.data
    const itemKeys = detail === undefined || detail === null ? [] : detail.items.map(item => item.changeKey)
    const current = this.snapshot.draftSelection[draftId]
    let nextKeys: string[]
    if (itemKeys.length === 0) {
      const base = current ?? []
      nextKeys = base.includes(changeKey) ? base.filter(k => k !== changeKey) : [...base, changeKey]
    } else {
      const effective = selectedKeysFor(itemKeys, current)
      nextKeys = effective.includes(changeKey) ? effective.filter(k => k !== changeKey) : itemKeys.filter(k => effective.includes(k) || k === changeKey)
    }
    this.emit({draftSelection: {...this.snapshot.draftSelection, [draftId]: nextKeys}})
  }
  setAllDraftKeys(draftId: string, selected: boolean): void {
    this.emit({draftSelection: {...this.snapshot.draftSelection, [draftId]: selected ? undefined : []}})
  }
  setDraftUi(draftId: string, patch: Partial<{mode: 'semantic' | 'file'; kindFilter: string; versionInput: string}>): void {
    const prev = this.uiMap.get(draftId)
    const next: DraftUiState = {mode: patch.mode ?? prev?.mode ?? 'semantic', kindFilter: patch.kindFilter ?? prev?.kindFilter ?? 'all', versionInput: patch.versionInput ?? prev?.versionInput}
    this.uiMap = boundedPut(this.uiMap, draftId, next, MAX_PER_DRAFT_UI)
    this.emit({perDraftUi: mapRecord(this.uiMap)})
  }
  pushNotice(text: string): void {
    this.noticeSeq += 1
    this.emit({notice: {id: this.noticeSeq, text}})
  }
  clearNotice(): void {
    if (this.snapshot.notice !== null) this.emit({notice: null})
  }
  ensureMode(sessionId: string): Promise<void> {
    if (this.disposed || sessionId === '') return Promise.resolve()
    if (this.loadedModes.has(sessionId) && this.modeMap.has(sessionId)) return Promise.resolve()
    const key = `mode:${sessionId}`
    return this.trackPromise(key, epoch => this.execModeLoad(sessionId, key, epoch), true)
  }
  applyMode(sessionId: string, dto: SessionModeDto): void {
    this.writeMode(sessionId, dto)
  }
  ensureOverview(force = false): Promise<void> {
    const skip = !force && this.snapshot.overview !== null && this.snapshot.overviewError === null
    return this.trackSimpleLoad('overview', skip, {loading: {overviewLoading: true}, fetch: () => this.fetchOverviewPatch(), error: err => ({overviewLoading: false, overviewError: errorText(err)})})
  }
  refreshOverview(): Promise<void> {
    return this.ensureOverview(true)
  }
  ensureDraftsList(force = false): Promise<void> {
    const skip = !force && this.snapshot.draftsList.loadedAt > 0 && this.snapshot.draftsList.error === null
    return this.trackSimpleLoad('draftsList', skip, {
      loading: {draftsList: {...this.snapshot.draftsList, loading: true, error: null}},
      fetch: () => this.fetchDraftsListPatch(),
      error: err => ({draftsList: {...this.snapshot.draftsList, loading: false, error: errorText(err), stale: true}}),
    })
  }
  ensureMember(slug: string, force = false): Promise<void> {
    const cur = this.memberMap.get(slug)
    return this.runDetailLoad({
      mapKey: slug,
      trackKey: `member:${slug}`,
      epochPrefix: 'member:',
      dedupe: !force,
      skip: slug === '' || (!force && cur?.status === 'ready' && !cur.stale),
      max: MAX_MEMBER_DETAILS,
      protect: singleProtect(this.snapshot.selection.memberId),
      getMap: () => this.memberMap,
      setMap: m => {
        this.memberMap = m
        this.emit({memberDetails: mapRecord(m)})
      },
      fetcher: () => this.deps.api.getMember({slug}),
    })
  }
  ensureDraftDetail(draftId: string, force = false): Promise<void> {
    const cur = this.draftMap.get(draftId)
    return this.runDetailLoad({
      mapKey: draftId,
      trackKey: `draft:${draftId}`,
      epochPrefix: 'draft:',
      dedupe: !force,
      skip: draftId === '' || (!force && cur?.status === 'ready' && !cur.stale),
      max: MAX_DRAFT_DETAILS,
      protect: new Set(displayedDraftIds(this.snapshot)),
      getMap: () => this.draftMap,
      setMap: m => {
        this.draftMap = m
        this.emit({draftDetails: mapRecord(m)})
      },
      fetcher: () => this.deps.api.getDraft({draftId}),
    })
  }
  async ensureDraftDetails(draftIds: readonly string[]): Promise<void> {
    const missing = draftIds.filter(id => {
      const e = this.draftMap.get(id)
      return e?.status !== 'ready' || e.stale
    })
    await mapWithConcurrency(missing, 4, id => this.ensureDraftDetail(id))
  }
  ensureWorkbench(sessionId: string, force = false): Promise<void> {
    const cur = this.workbenchMap.get(sessionId)
    return this.runDetailLoad({
      mapKey: sessionId,
      trackKey: `workbench:${sessionId}`,
      epochPrefix: 'workbench:',
      dedupe: !force,
      skip: sessionId === '' || (!force && cur?.status === 'ready' && !cur.stale),
      max: MAX_WORKBENCH,
      protect: singleProtect(this.snapshot.selection.sessionId),
      getMap: () => this.workbenchMap,
      setMap: m => {
        this.workbenchMap = m
        this.emit({workbench: mapRecord(m)})
      },
      fetcher: () => this.deps.api.getWorkbench({sessionId}),
    })
  }
  ensureTranscript(sessionId: string, force = false): Promise<void> {
    if (this.disposed || sessionId === '') return Promise.resolve()
    const cur = this.transcriptMap.get(sessionId)
    if (!force && cur !== undefined && cur.loadedAt > 0 && !cur.stale) return Promise.resolve()
    const key = `transcript:${sessionId}`
    return this.trackPromise(key, epoch => this.execTranscriptLoad(sessionId, key, epoch), true)
  }
  loadOlderTranscript(sessionId: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const cur = this.transcriptMap.get(sessionId)
    if (cur === undefined || cur.loading || cur.loadingOlder || !cur.hasMoreBefore) return Promise.resolve()
    return this.trackPromise(`transcript-older:${sessionId}`, epoch => this.execOlderTranscriptLoad(sessionId, `transcript-older:${sessionId}`, epoch), true)
  }
  ensureTasks(queryKey: string, req: {tmSlug?: string; version?: string}, force = false): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const cur = this.taskMap.get(queryKey)
    if (!force && cur !== undefined && cur.loadedAt > 0 && !cur.stale) return Promise.resolve()
    const cleanReq: {tmSlug?: string; version?: string} = {...(req.tmSlug !== undefined ? {tmSlug: req.tmSlug} : {}), ...(req.version !== undefined ? {version: req.version} : {})}
    return this.trackPromise(`tasks:${queryKey}`, epoch => this.execTasksLoad(queryKey, cleanReq, `tasks:${queryKey}`, epoch), true)
  }
  loadMoreTasks(queryKey: string, req: {tmSlug?: string; version?: string}): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const cur = this.taskMap.get(queryKey)
    if (cur === undefined || cur.loading || cur.loadingMore || !(cur.hasMore ?? cur.items.length < cur.total)) return Promise.resolve()
    return this.trackPromise(`tasks-more:${queryKey}`, epoch => this.execMoreTasksLoad(queryKey, req, `tasks-more:${queryKey}`, epoch), true)
  }
  ensureSessionBindings(force = false): Promise<void> {
    const skip = !force && this.snapshot.sessionBindingsLoadedAt > 0 && this.snapshot.sessionBindingsError === null
    return this.trackSimpleLoad('sessionBindings', skip, {
      loading: {sessionBindingsLoading: true, sessionBindingsError: null},
      fetch: () => this.fetchBindingsPatch(),
      error: err => ({sessionBindingsLoading: false, sessionBindingsError: errorText(err)}),
    })
  }
  async refreshActive(force = false): Promise<void> {
    if (this.disposed) return
    const snap = this.snapshot
    const openMember = openMemberSlug(snap)
    const openSession = openSessionId(snap)
    const tasks = [this.ensureOverview(force), this.ensureDraftsList(force), this.ensureSessionBindings(force)]
    if (openMember !== null) tasks.push(this.ensureMember(openMember, force))
    for (const id of displayedDraftIds(snap)) {
      tasks.push(this.ensureDraftDetail(id, force))
    }
    if (openSession !== null) {
      tasks.push(this.ensureWorkbench(openSession, force))
      tasks.push(this.ensureTranscript(openSession, force))
    }
    for (const qk of activeTaskQueryKeys(snap)) {
      tasks.push(this.ensureTasks(qk, this.taskQueryOf(qk), force))
    }
    await Promise.all(tasks)
  }
  async acceptDraft(req: {draftId: string; newVersion?: string; note?: string; changeKeys?: string[]}): Promise<Awaited<ReturnType<TeamMateApi['acceptDraft']>>> {
    const beforeSlug = this.draftMap.get(req.draftId)?.data?.meta.tmSlug
    const changeKeys = req.changeKeys ?? this.snapshot.draftSelection[req.draftId]
    const result = await this.deps.api.acceptDraft({
      draftId: req.draftId,
      ...(changeKeys !== undefined ? {changeKeys} : {}),
      ...(req.newVersion !== undefined ? {newVersion: req.newVersion} : {}),
      ...(req.note !== undefined ? {note: req.note} : {}),
    })
    if (this.disposed) return result
    if (this.snapshot.selection.view === 'drafts' && this.snapshot.selection.draftsFocusId === req.draftId) {
      const filterMember = this.snapshot.selection.draftsFilterMember
      const queue = filterMember === 'all' ? this.snapshot.draftsList.items : this.snapshot.draftsList.items.filter(d => d.tmSlug === filterMember)
      const {nextId} = nextFocusAfterAccept(
        queue.map(d => d.id),
        req.draftId,
      )
      this.dispatchSelection({type: 'setDraftsFocus', draftId: nextId})
      if (nextId === null) this.dispatchSelection({type: 'setDraftsMode', mode: 'overview'})
    }
    const refreshes = [this.ensureOverview(true), this.ensureDraftsList(true), this.ensureSessionBindings(true)]
    const slugs = new Set<string>([result.tmSlug])
    if (beforeSlug !== undefined && beforeSlug !== '') slugs.add(beforeSlug)
    for (const slug of slugs) {
      refreshes.push(this.ensureMember(slug, true))
    }
    if (result.remainingChangeCount > 0 && !result.draftDeleted) {
      this.emit({draftSelection: withoutKey(this.snapshot.draftSelection, req.draftId)})
      refreshes.push(this.ensureDraftDetail(req.draftId, true))
    } else {
      this.draftMap.delete(req.draftId)
      this.emit({draftDetails: mapRecord(this.draftMap), draftSelection: withoutKey(this.snapshot.draftSelection, req.draftId)})
    }
    const openSession = openSessionId(this.snapshot)
    if (openSession !== null) refreshes.push(this.ensureWorkbench(openSession, true))
    for (const qk of this.taskMap.keys()) {
      refreshes.push(this.ensureTasks(qk, this.taskQueryOf(qk), true))
    }
    await Promise.all(refreshes)
    return result
  }
  async discardDraft(draftId: string): Promise<void> {
    const res = await this.deps.api.discardDraft({draftId})
    if (this.disposed) return
    this.draftMap.delete(draftId)
    this.emit({draftDetails: mapRecord(this.draftMap), draftSelection: withoutKey(this.snapshot.draftSelection, draftId)})
    const refreshes = [this.ensureOverview(true), this.ensureDraftsList(true), this.ensureSessionBindings(true)]
    const openMember = openMemberSlug(this.snapshot)
    const slugs = new Set<string>([res.tmSlug])
    if (openMember !== null) slugs.add(openMember)
    for (const slug of slugs) {
      refreshes.push(this.ensureMember(slug, true))
    }
    const openSession = openSessionId(this.snapshot)
    if (openSession !== null) refreshes.push(this.ensureWorkbench(openSession, true))
    await Promise.all(refreshes)
  }
  async rateTask(invocationId: string, score: number, comment?: string): Promise<void> {
    const {invocation} = await this.deps.api.rateTask({invocationId, score, ...(comment !== undefined ? {comment} : {})})
    if (this.disposed) return
    const nextMap = new Map(this.taskMap)
    for (const [qk, entry] of this.taskMap) {
      if (!entry.items.some(item => item.id === invocation.id)) continue
      nextMap.set(qk, {...entry, items: entry.items.map(item => (item.id === invocation.id ? invocation : item))})
    }
    this.taskMap = nextMap
    this.emit({taskLists: mapRecord(this.taskMap)})
    const refreshes = [this.ensureOverview(true)]
    const openMember = openMemberSlug(this.snapshot)
    if (openMember !== null) refreshes.push(this.ensureMember(openMember, true))
    await Promise.all(refreshes)
  }
  async rollbackVersion(tmSlug: string, version: string): Promise<void> {
    await this.deps.api.rollbackVersion({tmSlug, version})
    if (this.disposed) return
    const refreshes = [this.ensureMember(tmSlug, true), this.ensureOverview(true), this.ensureDraftsList(true)]
    const openSession = openSessionId(this.snapshot)
    if (openSession !== null) refreshes.push(this.ensureWorkbench(openSession, true))
    await Promise.all(refreshes)
  }
  async setSessionMode(sessionId: string, mode: string): Promise<void> {
    const dto = await this.deps.api.setSessionMode({sessionId, mode})
    if (this.disposed) return
    this.applyMode(sessionId, dto)
  }
  createQuickMember(req: Parameters<TeamMateApi['createQuick']>[0]): Promise<{slug: string; version: string}> {
    return this.runMemberCreateCall(() => this.deps.api.createQuick(req))
  }
  duplicateMember(slug: string): Promise<{slug: string; version: string}> {
    return this.runMemberCreateCall(() => this.deps.api.duplicateMember({slug}))
  }
  restoreMember(slug: string): Promise<{slug: string; version: string}> {
    return this.runMemberCreateCall(() => this.deps.api.restoreMember({slug}))
  }
  async deleteMember(slug: string): Promise<void> {
    await this.deps.api.deleteMember({slug})
    if (this.disposed) return
    this.memberMap.delete(slug)
    this.bumpEpoch(`member:${slug}`)
    this.emit({memberDetails: mapRecord(this.memberMap)})
    await Promise.all([this.ensureOverview(true), this.ensureDraftsList(true), this.ensureSessionBindings(true)])
  }
  private emit(patch: Partial<StoreSnapshot>): void {
    if (this.disposed) return
    this.snapshot = {...this.snapshot, ...patch}
    for (const listener of this.listeners) {
      listener()
    }
  }
  private bumpEpoch(key: string): number {
    const next = (this.epochs.get(key) ?? 0) + 1
    this.epochs.set(key, next)
    return next
  }
  private isCurrent(key: string, epoch: number): boolean {
    return !this.disposed && this.epochs.get(key) === epoch
  }
  private trackPromise(key: string, work: (epoch: number) => Promise<void>, dedupe: boolean): Promise<void> {
    if (dedupe) {
      const existing = this.inFlight.get(key)
      if (existing !== undefined) return existing
    }
    const epoch = this.bumpEpoch(key)
    const p = Promise.resolve().then(() => work(epoch))
    this.inFlight.set(key, p)
    void p.then(() => {
      if (this.inFlight.get(key) === p) this.inFlight.delete(key)
    })
    return p
  }
  private pruneEpochs(prefix: string, live: ReadonlyMap<string, unknown>): void {
    for (const k of this.epochs.keys()) {
      if (k.startsWith(prefix) && !live.has(k.slice(prefix.length)) && !this.inFlight.has(k)) this.epochs.delete(k)
    }
  }
  private putDetail<T>(spec: DetailSpec<T>, entry: DetailEntry<T>): void {
    const next = boundedPut(spec.getMap(), spec.mapKey, entry, spec.max, spec.protect)
    spec.setMap(next)
    this.pruneEpochs(spec.epochPrefix, next)
  }
  private runDetailLoad<T>(spec: DetailSpec<T>): Promise<void> {
    if (this.disposed || spec.skip) return Promise.resolve()
    return this.trackPromise(spec.trackKey, epoch => this.execDetailLoad(spec, epoch), spec.dedupe)
  }
  private async execDetailLoad<T>(spec: DetailSpec<T>, epoch: number): Promise<void> {
    const before = spec.getMap().get(spec.mapKey)
    this.putDetail(spec, {status: 'loading', data: before?.data ?? null, error: null, stale: before?.stale ?? false})
    try {
      const data = await spec.fetcher()
      if (!this.isCurrent(spec.trackKey, epoch)) return
      this.putDetail(spec, {status: 'ready', data, error: null, stale: false})
    } catch (err: unknown) {
      if (!this.isCurrent(spec.trackKey, epoch)) return
      this.putDetail(spec, {status: 'error', data: spec.getMap().get(spec.mapKey)?.data ?? null, error: errorText(err), stale: true})
    }
  }
  private trackSimpleLoad(key: string, skip: boolean, spec: SimpleSpec): Promise<void> {
    if (this.disposed || skip) return Promise.resolve()
    return this.trackPromise(key, epoch => this.execSimpleLoad(key, epoch, spec), true)
  }
  private async execSimpleLoad(key: string, epoch: number, spec: SimpleSpec): Promise<void> {
    this.emit(spec.loading)
    try {
      const patch = await spec.fetch()
      if (!this.isCurrent(key, epoch)) return
      this.emit(patch)
    } catch (err: unknown) {
      if (!this.isCurrent(key, epoch)) return
      this.emit(spec.error(err))
    }
  }
  private async fetchOverviewPatch(): Promise<Partial<StoreSnapshot>> {
    const data = await this.deps.api.getOverview()
    return {overview: data, overviewLoading: false, overviewError: null}
  }
  private async fetchDraftsListPatch(): Promise<Partial<StoreSnapshot>> {
    const data = await this.deps.api.listDrafts({})
    return {draftsList: {items: data.items, stats: data.stats, loading: false, error: null, stale: false, loadedAt: this.now()}}
  }
  private async fetchBindingsPatch(): Promise<Partial<StoreSnapshot>> {
    const res = await this.deps.api.getSessionBindings()
    return {sessionBindings: res.bindings, sessionBindingsLoading: false, sessionBindingsError: null, sessionBindingsLoadedAt: this.now()}
  }
  private putTranscript(sessionId: string, entry: TranscriptSlice): void {
    this.transcriptMap = boundedPut(this.transcriptMap, sessionId, entry, MAX_TRANSCRIPTS, singleProtect(this.snapshot.selection.sessionId))
    this.pruneEpochs('transcript:', this.transcriptMap)
    this.emit({transcripts: mapRecord(this.transcriptMap)})
  }
  private async execTranscriptLoad(sessionId: string, trackKey: string, epoch: number): Promise<void> {
    const base = this.transcriptMap.get(sessionId) ?? emptyTranscript()
    this.putTranscript(sessionId, {...base, loading: true, error: null})
    try {
      const page = await this.deps.api.readTranscript({sessionId})
      if (!this.isCurrent(trackKey, epoch)) return
      this.bumpEpoch(`transcript-older:${sessionId}`)
      const items = page.items.slice(Math.max(0, page.items.length - MAX_TRANSCRIPT_ITEMS))
      const startItemIndex = Math.max(0, page.endItemIndex - items.length)
      this.putTranscript(sessionId, {
        items,
        totalItems: page.totalItems,
        startItemIndex,
        endItemIndex: page.endItemIndex,
        hasMoreBefore: page.hasMoreBefore || startItemIndex > page.startItemIndex,
        running: page.running,
        loading: false,
        loadingOlder: false,
        error: null,
        stale: false,
        loadedAt: this.now(),
      })
    } catch (err: unknown) {
      if (!this.isCurrent(trackKey, epoch)) return
      const nowEntry = this.transcriptMap.get(sessionId) ?? base
      this.putTranscript(sessionId, {...nowEntry, loading: false, error: errorText(err), stale: true})
    }
  }
  private async execOlderTranscriptLoad(sessionId: string, trackKey: string, epoch: number): Promise<void> {
    const cur = this.transcriptMap.get(sessionId)
    if (cur === undefined) return
    this.putTranscript(sessionId, {...cur, loadingOlder: true})
    try {
      const page = await this.deps.api.readTranscript({sessionId, beforeItemIndex: cur.startItemIndex})
      if (!this.isCurrent(trackKey, epoch)) return
      const latest = this.transcriptMap.get(sessionId)
      if (latest === undefined) return
      const win = computeOlderWindow(latest, page, MAX_TRANSCRIPT_ITEMS)
      this.putTranscript(sessionId, {
        ...latest,
        items: win.items,
        totalItems: Math.max(latest.totalItems, page.totalItems),
        startItemIndex: win.startItemIndex,
        endItemIndex: win.endItemIndex,
        hasMoreBefore: win.hasMoreBefore,
        loadingOlder: false,
        error: null,
      })
    } catch (err: unknown) {
      if (!this.isCurrent(trackKey, epoch)) return
      const latest = this.transcriptMap.get(sessionId)
      if (latest === undefined) return
      this.putTranscript(sessionId, {...latest, loadingOlder: false, error: errorText(err)})
    }
  }
  private putTasks(queryKey: string, entry: TaskListSlice): void {
    this.taskMap = boundedPut(this.taskMap, queryKey, entry, MAX_TASK_LISTS)
    this.pruneEpochs('tasks:', this.taskMap)
    this.emit({taskLists: mapRecord(this.taskMap)})
  }
  private taskQueryOf(queryKey: string): {tmSlug?: string; version?: string} {
    const entry = this.taskMap.get(queryKey)
    return entry === undefined ? {} : entry.query
  }
  private async execTasksLoad(queryKey: string, req: {tmSlug?: string; version?: string}, trackKey: string, epoch: number): Promise<void> {
    const base: TaskListSlice = this.taskMap.get(queryKey) ?? {items: [], total: 0, stats: null, loading: false, loadingMore: false, error: null, stale: false, loadedAt: 0, query: req}
    this.putTasks(queryKey, {...base, loading: true, error: null, query: req})
    try {
      const page = await this.deps.api.listTasks({...req, limit: TASK_PAGE_SIZE})
      if (!this.isCurrent(trackKey, epoch)) return
      this.bumpEpoch(`tasks-more:${queryKey}`)
      this.putTasks(queryKey, {
        items: page.items.slice(0, MAX_TASK_ITEMS),
        fetchedCount: page.items.length,
        hasMore: page.items.length < page.total,
        total: page.total,
        stats: page.stats,
        loading: false,
        loadingMore: false,
        error: null,
        stale: false,
        loadedAt: this.now(),
        query: req,
      })
    } catch (err: unknown) {
      if (!this.isCurrent(trackKey, epoch)) return
      const nowEntry = this.taskMap.get(queryKey) ?? base
      this.putTasks(queryKey, {...nowEntry, loading: false, error: errorText(err), stale: true})
    }
  }
  private async execMoreTasksLoad(queryKey: string, req: {tmSlug?: string; version?: string}, trackKey: string, epoch: number): Promise<void> {
    const cur = this.taskMap.get(queryKey)
    if (cur === undefined) return
    const last = cur.items.at(-1)
    this.putTasks(queryKey, {...cur, loadingMore: true, error: null})
    try {
      const page = await this.deps.api.listTasks({
        ...(req.tmSlug !== undefined ? {tmSlug: req.tmSlug} : {}),
        ...(req.version !== undefined ? {version: req.version} : {}),
        limit: TASK_PAGE_SIZE,
        ...(last !== undefined ? {beforeStartedAt: last.startedAt, beforeId: last.id} : {}),
      })
      if (!this.isCurrent(trackKey, epoch)) return
      const latest = this.taskMap.get(queryKey)
      if (latest === undefined) return
      const win = computeMoreTasksWindow(latest, page.items, page.total, MAX_TASK_ITEMS)
      this.putTasks(queryKey, {...latest, items: win.items, fetchedCount: win.fetchedCount, hasMore: win.hasMore, total: page.total, stats: page.stats, loadingMore: false, error: null, stale: false})
    } catch (err: unknown) {
      if (!this.isCurrent(trackKey, epoch)) return
      const latest = this.taskMap.get(queryKey)
      if (latest === undefined) return
      this.putTasks(queryKey, {...latest, loadingMore: false, error: errorText(err)})
    }
  }
  private writeMode(sessionId: string, dto: SessionModeDto): void {
    this.modeMap = boundedPut(this.modeMap, sessionId, dto, MAX_MODES)
    this.loadedModes.add(sessionId)
    for (const k of this.loadedModes) {
      if (!this.modeMap.has(k)) this.loadedModes.delete(k)
    }
    this.emit({modes: mapRecord(this.modeMap)})
  }
  private async execModeLoad(sessionId: string, trackKey: string, epoch: number): Promise<void> {
    try {
      const dto = await this.deps.api.getSessionMode({sessionId})
      if (!this.isCurrent(trackKey, epoch)) return
      this.writeMode(sessionId, dto)
    } catch (err: unknown) {
      void err
      if (!this.isCurrent(trackKey, epoch)) return
      this.loadedModes.delete(sessionId)
    }
  }
  private applySsePlan(plan: SseRoutePlan): void {
    if (plan.staleMembers) this.memberMap = markAllStale(this.memberMap)
    if (plan.staleDrafts) this.draftMap = markAllStale(this.draftMap)
    if (plan.staleWorkbenches) this.workbenchMap = markAllStale(this.workbenchMap)
    if (plan.staleTranscripts) this.transcriptMap = markAllStale(this.transcriptMap)
    if (plan.staleTasks) this.taskMap = markAllStale(this.taskMap)
    if (plan.invalidateModes) this.loadedModes.clear()
    this.emit({
      memberDetails: mapRecord(this.memberMap),
      draftDetails: mapRecord(this.draftMap),
      workbench: mapRecord(this.workbenchMap),
      transcripts: mapRecord(this.transcriptMap),
      taskLists: mapRecord(this.taskMap),
      draftsList: plan.staleDrafts ? {...this.snapshot.draftsList, stale: true} : this.snapshot.draftsList,
    })
    if (plan.refreshOverview) void this.ensureOverview(true)
    if (plan.refreshDraftsList) void this.ensureDraftsList(true)
    if (plan.refreshSessionBindings) void this.ensureSessionBindings(true)
    for (const slug of plan.refreshMemberSlugs) {
      void this.ensureMember(slug, true)
    }
    for (const id of plan.refreshDraftIds) {
      void this.ensureDraftDetail(id, true)
    }
    for (const sid of plan.refreshWorkbenchSessionIds) {
      void this.ensureWorkbench(sid, true)
    }
    if (plan.refreshTranscriptSession !== null) void this.ensureTranscript(plan.refreshTranscriptSession, true)
    for (const qk of plan.refreshTaskQueryKeys) {
      void this.ensureTasks(qk, this.taskQueryOf(qk), true)
    }
    for (const sid of plan.refreshModeSessionIds) {
      void this.trackPromise(`mode:${sid}`, epoch => this.execModeLoad(sid, `mode:${sid}`, epoch), false)
    }
  }
  private async runMemberCreateCall(call: () => Promise<{slug: string; version: string}>): Promise<{slug: string; version: string}> {
    const res = await call()
    if (this.disposed) return {slug: res.slug, version: res.version}
    const refreshes = [this.ensureOverview(true), this.ensureMember(res.slug, true), this.ensureSessionBindings(true)]
    const openSession = openSessionId(this.snapshot)
    if (openSession !== null) refreshes.push(this.ensureWorkbench(openSession, true))
    await Promise.all(refreshes)
    return {slug: res.slug, version: res.version}
  }
}
export function createTeamStore(deps: TeamStoreDeps): TeamStore {
  return new TeamStore(deps)
}
