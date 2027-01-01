import {type ClientApi} from '../../src/client/api'
import type {SelectionAction} from '../../src/client/selection'
import {TeamStore, type TeamStoreSseOptions} from '../../src/client/store'
import {
  type ChangeItemDto,
  type DraftDetailDto,
  type DraftSummary,
  type HomeData,
  type MemberDetailDto,
  type SessionBindingDto,
  type SessionModeDto,
  type SseChangeFrame,
  type TaskInvocation,
  type TaskListResult,
  type TeammateSummary,
  type TranscriptItem,
  type TranscriptPage,
  type WorkbenchDto,
} from '../../src/shared/types'
export function makeSummary(slug = 'm1'): TeammateSummary {
  return {
    slug,
    title: slug,
    summary: 's',
    hue: 'mist',
    version: '1.0.0',
    tags: [],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: null,
    ratedCount: 0,
    taskCount: 0,
    updatedAt: 1,
  }
}
export function makeHome(): HomeData {
  return {
    teammates: [makeSummary()],
    stats: {teammateCount: 1, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
    recentDrafts: [],
    topTasks: [],
    boardRows: [],
  }
}
export function makeDraftSummary(id: string, tmSlug = 'm1'): DraftSummary {
  return {
    id,
    kind: 'train',
    tmSlug,
    memberTitle: tmSlug,
    memberHue: 'mist',
    title: id,
    baseVersion: '1.0.0',
    currentVersion: '1.0.0',
    sourceSessionId: null,
    sourceSessionTitle: null,
    updatedAt: 1,
    changeSummary: [],
    itemCount: 2,
    added: 1,
    removed: 0,
    overlapCount: 0,
  }
}
export function makeChangeItem(changeKey: string): ChangeItemDto {
  return {
    changeKey,
    kind: 'permission',
    op: 'modify',
    title: changeKey,
    subPath: null,
    stats: {added: 1, removed: 0},
    overlap: false,
    baseText: null,
    currentText: null,
    lines: [],
    tool: 'bash',
    fromText: 'a',
    toText: 'b',
    toAllowed: true,
  }
}
export function makeDraftDetail(id: string, tmSlug = 'm1', keys: string[] = ['k1', 'k2']): DraftDetailDto {
  return {
    meta: {id, kind: 'train', tmSlug, title: id, sourceSessionId: null, sourceSessionTitle: null, baseVersion: '1.0.0', createdAt: 1, updatedAt: 2},
    currentVersion: '1.0.0',
    memberTitle: tmSlug,
    memberHue: 'mist',
    items: keys.map(makeChangeItem),
    fileDiffs: [],
    stats: {itemCount: keys.length, added: keys.length, removed: 0, overlapCount: 0},
    suggestedVersion: '1.1.0',
  }
}
export function makeMember(slug: string, openDrafts: DraftSummary[] = []): MemberDetailDto {
  return {
    summary: {...makeSummary(slug), openDraftCount: openDrafts.length},
    resumeBody: '',
    frontMatter: {name: slug, title: slug, summary: '', version: '1.0.0', hue: 'mist', tags: []},
    prompts: [],
    contextFiles: [],
    skills: [],
    resources: [],
    permissions: {allow: [], deny: []},
    versions: [],
    openDrafts,
    validationWarnings: [],
    packagePath: '/p',
    hasLocalResources: false,
  }
}
export function makeTask(id: string, startedAt = 100, tmSlug = 'm1'): TaskInvocation {
  return {
    id,
    tmSlug,
    tmVersion: '1.0.0',
    rootSessionId: 'root',
    childSessionId: null,
    childAgentName: null,
    segment: 0,
    startEventIndex: null,
    endEventIndex: null,
    taskSummary: id,
    startedAt,
    endedAt: null,
    status: 'completed',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: startedAt,
  }
}
export function makeTaskResult(items: TaskInvocation[], total = items.length): TaskListResult {
  return {items, total, stats: {taskCount: total, ratedCount: 0, avg: null, sparkScores: [], versions: []}}
}
export function makeTranscriptPage(items: TranscriptItem[], extra: Partial<TranscriptPage> = {}): TranscriptPage {
  return {items, totalItems: 100, startItemIndex: 0, endItemIndex: items.length, hasMoreBefore: false, running: false, ...extra}
}
export function makeBinding(sessionId: string, tmSlug = 'm1'): SessionBindingDto {
  return {sessionId, tmSlug, kind: 'training', purpose: 'train', title: sessionId, activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 1, live: true, memberDeleted: false}
}
export function makeWorkbench(sessionId: string, tmSlug = 'm1'): WorkbenchDto {
  return {binding: makeBinding(sessionId, tmSlug), activeDraft: null, archived: false}
}
export function makeMode(mode = 'auto', locked = false): SessionModeDto {
  return locked ? {mode, locked, roleKind: 'training'} : {mode, locked, roleKind: 'normal'}
}
export interface CallRec {
  method: string
  args: unknown[]
}
export function makeFakeApi(overrides: Partial<ClientApi> = {}): {api: ClientApi; calls: CallRec[]} {
  const calls: CallRec[] = []
  const track = <K extends keyof ClientApi>(method: K, fn: (...args: Parameters<ClientApi[K]>) => Promise<unknown>): ClientApi[K] => {
    const wrapped = (...args: Parameters<ClientApi[K]>): Promise<unknown> => {
      calls.push({method, args})
      return fn(...args)
    }
    return wrapped as unknown as ClientApi[K]
  }
  const api: ClientApi = {
    getOverview: track('getOverview', overrides.getOverview ?? (() => Promise.resolve(makeHome()))),
    getMember: track('getMember', overrides.getMember ?? (req => Promise.resolve(makeMember(req.slug)))),
    createQuick: track('createQuick', overrides.createQuick ?? (req => Promise.resolve({slug: req.title, version: '1.0.0'}))),
    duplicateMember: track('duplicateMember', overrides.duplicateMember ?? (req => Promise.resolve({slug: `${req.slug}-copy`, version: '1.0.0'}))),
    deleteMember: track('deleteMember', overrides.deleteMember ?? (() => Promise.resolve({deleted: true}))),
    restoreMember: track('restoreMember', overrides.restoreMember ?? (req => Promise.resolve({slug: req.slug, version: '1.0.0'}))),
    listDrafts: track('listDrafts', overrides.listDrafts ?? (() => Promise.resolve({items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}}))),
    getDraft: track('getDraft', overrides.getDraft ?? (req => Promise.resolve(makeDraftDetail(req.draftId)))),
    acceptDraft: track('acceptDraft', overrides.acceptDraft ?? (req => Promise.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'm1', slug: req.draftId}))),
    discardDraft: track('discardDraft', overrides.discardDraft ?? (req => Promise.resolve({discarded: true as const, tmSlug: req.draftId}))),
    diffVersion: track('diffVersion', overrides.diffVersion ?? (() => Promise.resolve({toVersion: '1.0.0', files: []}))),
    rollbackVersion: track('rollbackVersion', overrides.rollbackVersion ?? (() => Promise.resolve({version: '1.0.0'}))),
    listTasks: track('listTasks', overrides.listTasks ?? (() => Promise.resolve(makeTaskResult([])))),
    rateTask: track('rateTask', overrides.rateTask ?? (req => Promise.resolve({invocation: {...makeTask(req.invocationId), userScore: req.score, userComment: req.comment ?? null}}))),
    getSessionBindings: track('getSessionBindings', overrides.getSessionBindings ?? (() => Promise.resolve({bindings: []}))),
    registerSession: track('registerSession', overrides.registerSession ?? (req => Promise.resolve({binding: makeBinding(req.sessionId, req.tmSlug)}))),
    getWorkbench: track('getWorkbench', overrides.getWorkbench ?? (req => Promise.resolve(makeWorkbench(req.sessionId)))),
    readTranscript: track('readTranscript', overrides.readTranscript ?? (() => Promise.resolve(makeTranscriptPage([])))),
    getSessionMode: track('getSessionMode', overrides.getSessionMode ?? (() => Promise.resolve(makeMode()))),
    setSessionMode: track('setSessionMode', overrides.setSessionMode ?? (req => Promise.resolve(makeMode(req.mode)))),
    importFromHostFolder: track('importFromHostFolder', overrides.importFromHostFolder ?? (() => Promise.resolve({slug: 'i', version: '1.0.0'}))),
    exportToHostFolder: track('exportToHostFolder', overrides.exportToHostFolder ?? (() => Promise.resolve({path: '/p'}))),
    importZipBytes: track('importZipBytes', overrides.importZipBytes ?? (() => Promise.resolve({slug: 'z', version: '1.0.0'}))),
    buildExportUrl: opts => `export:${opts.slug}:${opts.mode}:${String(opts.includeResources)}`,
    buildAssetUrl: opts => `asset:${opts.slug}:${opts.path}`,
  }
  return {api, calls}
}
export function countOf(calls: CallRec[], method: string): number {
  return calls.filter(c => c.method === method).length
}
export function lastArg(calls: CallRec[], method: string): unknown {
  for (let i = calls.length - 1; i >= 0; i -= 1) {
    const c = calls[i]
    if (c?.method === method) return c.args.at(0)
  }
  return undefined
}
export function makeSseFake() {
  const callbacks: Array<(frame: SseChangeFrame) => void> = []
  const state = {starts: 0, disposes: 0, factories: 0}
  const makeSse = (opts: TeamStoreSseOptions) => {
    state.factories += 1
    callbacks.push(opts.onFrame)
    return {
      start: () => {
        state.starts += 1
      },
      dispose: () => {
        state.disposes += 1
      },
    }
  }
  const emit = (frame: SseChangeFrame): void => {
    for (const cb of callbacks) {
      cb(frame)
    }
  }
  return {makeSse, state, emit}
}
export function setup(overrides: Partial<ClientApi> = {}, withSse = true) {
  const {api, calls} = makeFakeApi(overrides)
  const sse = makeSseFake()
  const store = new TeamStore(withSse ? {api, makeSse: sse.makeSse, now: () => 777} : {api})
  return {store, api, calls, sse}
}
export async function flush(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}
export function dispatchAll(store: TeamStore, actions: SelectionAction[]): void {
  for (const a of actions) {
    store.dispatchSelection(a)
  }
}
