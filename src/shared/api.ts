import type {
  DraftDetailDto,
  DraftSummary,
  FileDiffDto,
  HomeData,
  ImportResult,
  MemberDetailDto,
  SessionBindingDto,
  SessionModeDto,
  TaskInvocation,
  TaskListResult,
  TranscriptPage,
  WorkbenchDto,
} from './types'

export interface TeamMateApi {
  getOverview(): Promise<HomeData>
  getMember(req: {slug: string}): Promise<MemberDetailDto>
  createQuick(req: {title: string; summary: string; hue?: string; model?: string; reasoningEffort?: string}): Promise<{slug: string; version: string}>
  duplicateMember(req: {slug: string}): Promise<{slug: string; version: string}>
  deleteMember(req: {slug: string}): Promise<{deleted: true}>
  restoreMember(req: {slug: string}): Promise<{slug: string; version: string}>
  listDrafts(req: {tmSlug?: string}): Promise<{items: DraftSummary[]; stats: {draftCount: number; teammateCount: number; itemCount: number}}>
  getDraft(req: {draftId: string}): Promise<DraftDetailDto>
  acceptDraft(req: {
    draftId: string
    changeKeys?: string[]
    newVersion?: string
    note?: string
  }): Promise<{version: string; remainingChangeCount: number; draftDeleted: boolean; tmSlug: string; slug: string}>
  discardDraft(req: {draftId: string}): Promise<{discarded: true; tmSlug: string}>
  diffVersion(req: {tmSlug: string; fromVersion: string}): Promise<{toVersion: string; files: FileDiffDto[]}>
  rollbackVersion(req: {tmSlug: string; version: string; note?: string}): Promise<{version: string}>
  listTasks(req: {tmSlug?: string; version?: string; limit?: number; beforeStartedAt?: number; beforeId?: string}): Promise<TaskListResult>
  rateTask(req: {invocationId: string; score: number; comment?: string}): Promise<{invocation: TaskInvocation}>
  getSessionBindings(): Promise<{bindings: SessionBindingDto[]}>
  registerSession(req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string; activeDraftId?: string}): Promise<{binding: SessionBindingDto}>
  getWorkbench(req: {sessionId: string}): Promise<WorkbenchDto>
  readTranscript(req: {sessionId: string; beforeItemIndex?: number; sinceItemIndex?: number; limit?: number}): Promise<TranscriptPage>
  getSessionMode(req: {sessionId: string}): Promise<SessionModeDto>
  setSessionMode(req: {sessionId: string; mode: string}): Promise<SessionModeDto>
  importFromHostFolder(req: {path: string; conflictPolicy?: 'rename' | 'overwrite'; overwriteConfirmed?: boolean}): Promise<ImportResult>
  exportToHostFolder(req: {slug: string; targetDir: string; mode?: 'package' | 'archive'; includeResources?: boolean; overwriteConfirmed?: boolean}): Promise<{path: string}>
}

export const RPC_ENDPOINTS: Record<keyof TeamMateApi, string> = {
  getOverview: 'overview/get',
  getMember: 'teammates/get',
  createQuick: 'teammates/createQuick',
  duplicateMember: 'teammates/duplicate',
  deleteMember: 'teammates/delete',
  restoreMember: 'teammates/restore',
  listDrafts: 'drafts/list',
  getDraft: 'drafts/get',
  acceptDraft: 'drafts/accept',
  discardDraft: 'drafts/discard',
  diffVersion: 'versions/diff',
  rollbackVersion: 'versions/rollback',
  listTasks: 'tasks/list',
  rateTask: 'tasks/rate',
  getSessionBindings: 'sessions/bindings',
  registerSession: 'sessions/register',
  getWorkbench: 'sessions/workbench',
  readTranscript: 'training/readTranscript',
  getSessionMode: 'sessionMode/get',
  setSessionMode: 'sessionMode/set',
  importFromHostFolder: 'import/fromHostFolder',
  exportToHostFolder: 'export/toHostFolder',
}
