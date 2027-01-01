import type {ChangeKind, HueKey} from './constants'

export type {ChangeKind, HueKey} from './constants'

export type ResourceKind = 'file' | 'dir' | 'url'
export type ResourceMode = 'on-demand' | 'preload'

export interface ResourceEntry {
  name: string
  kind: ResourceKind
  target: string
  usage: string
  mode: ResourceMode
  bundled: boolean
}

export interface PermissionsSpec {
  allow: string[]
  deny: string[]
}

export interface TeammateFrontMatter {
  name: string
  title: string
  summary: string
  version: string
  hue: HueKey
  tags: string[]
  model?: string
  reasoningEffort?: string
}

export type UnitTarget =
  | {deleted: true}
  | {deleted: false; kind: 'prompt'; order: number | null; text: string; reason?: string}
  | {deleted: false; kind: 'skill'; files: Record<string, string | {base64: string}>; reason?: string}
  | {deleted: false; kind: 'context'; text: string; reason?: string}
  | {deleted: false; kind: 'resource'; entry: ResourceEntry; reason?: string}
  | {deleted: false; kind: 'permission'; tool: string; enabled: boolean; reason?: string}
  | {deleted: false; kind: 'profile-field'; hasValue: boolean; value: unknown; reason?: string}
  | {deleted: false; kind: 'profile-body'; body: string; reason?: string}
  | {deleted: false; kind: 'profile-avatar'; svg: string; reason?: string}

export interface DraftMeta {
  id: string
  kind: 'train' | 'create'
  tmSlug: string
  title: string
  sourceSessionId: string | null
  sourceSessionTitle: string | null
  baseVersion: string | null
  createdAt: number
  updatedAt: number
}

export interface SessionBinding {
  sessionId: string
  tmSlug: string
  kind: 'training' | 'chat'
  purpose: 'train' | 'create'
  title: string
  activeDraftId: string | null
  acceptedVersions: string[]
  createdAt: number
  lastActivityAt: number
}

export type SessionBindingDto = SessionBinding & {live: boolean; memberDeleted: boolean}

export interface SessionModeDto {
  mode: string
  locked: boolean
  roleKind: 'training' | 'archived-training' | 'normal'
  trainingSlug?: string
}

export interface WorkbenchDto {
  binding: SessionBindingDto | null
  activeDraft: DraftDetailDto | null
  archived: boolean
}

export type DiffSpan = {kind: 'same' | 'add' | 'del'; text: string}

export type DiffRow =
  | {kind: 'ctx'; on: number; nn: number; text: string}
  | {kind: 'del'; on: number; nn: number | null; text: string; spans?: DiffSpan[]}
  | {kind: 'add'; on: number | null; nn: number; text: string; spans?: DiffSpan[]}
  | {kind: 'pair'; on: number; nn: number; text: string; oldText: string; newText: string; spans?: DiffSpan[]; oldSpans?: DiffSpan[]; newSpans?: DiffSpan[]}
  | {kind: 'gap'; count: number; lines: DiffRow[]}

export interface FileDiffDto {
  path: string
  oldText: string | null
  newText: string | null
  added: number
  removed: number
  lines: DiffRow[]
}

export type TextDiffDto = FileDiffDto

export interface OrderChange {
  from: number
  to: number
}

export interface ResourceFieldRow {
  label: string
  oldText: string
  newText: string
}

export interface ProfileFieldDto {
  label: string
  fieldType: 'text' | 'tags' | 'select'
  textOld: string
  textNew: string
  tagsAdded: string[]
  tagsRemoved: string[]
  selectOld: string
  selectNew: string
}

export interface BaseChangeItem {
  changeKey: string
  kind: ChangeKind
  op: 'add' | 'remove' | 'modify'
  title: string
  subPath: string | null
  reason?: string
  orderChange?: OrderChange
  stats: {added: number; removed: number}
  overlap: boolean
  baseText: string | null
  currentText: string | null
  lines: DiffRow[]
  targetText?: string | null
}

export type ChangeItemDto =
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'prompt'; blockSlug: string; order: number | null})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'context'; blockSlug: string; order: number | null})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'skill'; descLines: DiffRow[]; attachedAdded: string[]; attachedRemoved: string[]})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'resource'; rows: ResourceFieldRow[]; resKind: ResourceKind; bundled: boolean})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'permission'; tool: string; fromText: string; toText: string; toAllowed: boolean})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'profile'; part: 'field'; field: ProfileFieldDto})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'profile'; part: 'body'})
  | (Omit<BaseChangeItem, 'kind'> & {kind: 'profile'; part: 'avatar'; oldSvg: string | null; newSvg: string | null})

export interface ChangeSummaryEntry {
  kind: ChangeKind
  count: number
}

export interface DraftSummary {
  id: string
  kind: 'train' | 'create'
  tmSlug: string
  memberTitle: string
  memberHue: HueKey
  title: string
  baseVersion: string | null
  currentVersion: string | null
  sourceSessionId: string | null
  sourceSessionTitle: string | null
  updatedAt: number
  changeSummary: ChangeSummaryEntry[]
  itemCount: number
  added: number
  removed: number
  overlapCount: number
}

export interface DraftDetailDto {
  meta: DraftMeta
  currentVersion: string | null
  memberTitle: string
  memberHue: HueKey
  items: ChangeItemDto[]
  fileDiffs: FileDiffDto[]
  stats: {itemCount: number; added: number; removed: number; overlapCount: number}
  suggestedVersion: string
}

export interface TeammateSummary {
  slug: string
  title: string
  summary: string
  hue: HueKey
  version: string
  tags: string[]
  model: string | null
  reasoningEffort: string | null
  openDraftCount: number
  openDraftItemCount: number
  hasCustomAvatar: boolean
  hasLocalResources: boolean
  avg: number | null
  ratedCount: number
  taskCount: number
  updatedAt: number
}
export interface VersionSummary {
  version: string
  note: string
  origin: string
  createdAt: number
  current: boolean
  avg: number | null
  ratedCount: number
  taskCount: number
  prevRatedAvg: number | null
  delta: number | null
}

export interface HomeStats {
  teammateCount: number
  draftBatchCount: number
  draftItemCount: number
  totalTaskCount: number
  ratedTaskCount: number
  weightedAvg: number | null
  sparkScores: number[]
}

export interface BoardRow {
  slug: string
  title: string
  hue: HueKey
  version: string
  avg: number | null
  ratedCount: number
  taskCount: number
  prevRatedAvg: number | null
  delta: number | null
}

export interface HomeData {
  teammates: TeammateSummary[]
  stats: HomeStats
  recentDrafts: DraftSummary[]
  topTasks: TaskInvocation[]
  boardRows: BoardRow[]
}

export interface MemberDetailDto {
  summary: TeammateSummary
  resumeBody: string
  frontMatter: TeammateFrontMatter
  prompts: Array<{file: string; slug: string; title: string; order: number; text: string}>
  contextFiles: Array<{file: string; slug: string; text: string}>
  skills: Array<{name: string; description: string; whenToUse: string | null; path: string}>
  resources: Array<ResourceEntry & {exists: boolean; resolvedPath: string | null}>
  permissions: PermissionsSpec
  versions: VersionSummary[]
  openDrafts: DraftSummary[]
  validationWarnings: string[]
  packagePath: string
  hasLocalResources: boolean
}

export interface TaskMetrics {
  durationMs: number | null
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens?: number
  turns: number
  steps?: number
  toolCalls: number
  toolErrors?: number
  llmCalls: number
}

export type TaskStatus = 'running' | 'completed' | 'error' | 'aborted'

export interface TaskInvocation {
  id: string
  tmSlug: string
  tmVersion: string
  rootSessionId: string
  childSessionId: string | null
  childAgentName: string | null
  segment: number
  startEventIndex: number | null
  endEventIndex: number | null
  taskSummary: string
  startedAt: number
  endedAt: number | null
  status: TaskStatus
  metrics: TaskMetrics | null
  agentScore: number | null
  agentComment: string | null
  userScore: number | null
  userComment: string | null
  updatedAt: number
  startSeq?: number
  parentSessionId?: string
  title?: string
  segmentIndex?: number
  effectiveScore?: number | null
}

export interface TaskListResult {
  items: TaskInvocation[]
  total: number
  stats: {taskCount: number; ratedCount: number; avg: number | null; sparkScores: number[]; versions: string[]}
}

export type TranscriptItem =
  | {key: string; kind: 'user'; text: string; at?: number}
  | {key: string; kind: 'assistant'; text: string; at?: number}
  | {key: string; kind: 'draft-action'; toolName: string; path: string | null; draftActionLabel?: string; at?: number}

export interface TranscriptPage {
  items: TranscriptItem[]
  totalItems: number
  startItemIndex: number
  endItemIndex: number
  hasMoreBefore: boolean
  running: boolean
}

export interface ImportResult {
  slug: string
  version: string
}

export type SseChangeFrame = {type: 'ready'} | {type: 'change'; topics: string[]; id?: string; sessionId?: string}

export interface SessionPromptPart {
  type: 'text'
  text: string
}
