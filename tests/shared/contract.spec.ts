import {describe, expect, test} from 'vitest'
import type {
  ClientCtx,
  ConnectionClientFace,
  ConnectionRpcFace,
  ConversationClientFace,
  DirectoryListingLike,
  LocaleService,
  RemoteResultLike,
  SessionRefLike,
  SessionsClientFace,
  SlotRegistration,
  UiWorkspaceClientFace,
  WorkspacesClientFace,
} from '../../src/client/services'
import type {
  AgentLike,
  AgentsFace,
  ContentBlockLike,
  ContextInput,
  SessionEventLike,
  SessionQueryFace,
  SessionsHostFace,
  SkillsFace,
  SubagentsFace,
  SystemPromptFace,
  SystemPromptSectionInput,
  TokenUsageLike,
  ToolDefinitionLike,
  ToolsFace,
  ToolRunContextLike,
} from '../../src/host/dshTypes'
import {RPC_ENDPOINTS, type TeamMateApi} from '../../src/shared/api'
import {
  ALL_TM_TOOLS,
  CHANGE_KINDS,
  CHANGE_KIND_ORDER,
  CLIENT_ROUTES,
  COMPOSER_SLOT,
  DRAFT_TOOLS,
  HOST_ROUTES,
  HUE_KEYS,
  INITIAL_VERSION,
  LIMITS,
  NATIVE_SUBAGENT_TOOLS,
  PANEL_KEY,
  PERMISSION_EXEMPT_TOOLS,
  PLUGIN_NAME,
  RPC_CHANNEL,
  RUNTIME_TM_TOOLS,
  type ChangeKind,
  type HueKey,
} from '../../src/shared/constants'
import type {
  BaseChangeItem,
  BoardRow,
  ChangeItemDto,
  ChangeSummaryEntry,
  DiffRow,
  DiffSpan,
  DraftDetailDto,
  DraftMeta,
  DraftSummary,
  FileDiffDto,
  HomeData,
  HomeStats,
  ImportResult,
  MemberDetailDto,
  OrderChange,
  PermissionsSpec,
  ProfileFieldDto,
  ResourceEntry,
  ResourceFieldRow,
  ResourceKind,
  ResourceMode,
  SessionBinding,
  SessionBindingDto,
  SessionModeDto,
  SessionPromptPart,
  SseChangeFrame,
  TaskInvocation,
  TaskListResult,
  TaskMetrics,
  TeammateFrontMatter,
  TeammateSummary,
  TextDiffDto,
  TranscriptItem,
  TranscriptPage,
  UnitTarget,
  VersionSummary,
  WorkbenchDto,
} from '../../src/shared/types'

const expectedEndpoints: Record<keyof TeamMateApi, string> = {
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

const noop = (): void => {}

const noopDisposer = (): (() => void) => noop

const sampleMeta: DraftMeta = {id: 'd1', kind: 'train', tmSlug: 'tm', title: 'Draft', sourceSessionId: null, sourceSessionTitle: null, baseVersion: '0.1.0', createdAt: 1, updatedAt: 2}

const sampleDraftSummary: DraftSummary = {
  id: 'd1',
  kind: 'train',
  tmSlug: 'tm',
  memberTitle: 'TM',
  memberHue: 'mist',
  title: 'D',
  baseVersion: '0.1.0',
  currentVersion: '0.1.0',
  sourceSessionId: null,
  sourceSessionTitle: null,
  updatedAt: 2,
  changeSummary: [],
  itemCount: 0,
  added: 0,
  removed: 0,
  overlapCount: 0,
}

const sampleDraftDetail: DraftDetailDto = {
  meta: sampleMeta,
  currentVersion: '0.1.0',
  memberTitle: 'TM',
  memberHue: 'mist',
  items: [],
  fileDiffs: [],
  stats: {itemCount: 0, added: 0, removed: 0, overlapCount: 0},
  suggestedVersion: '0.2.0',
}

const sampleMetrics: TaskMetrics = {durationMs: 10, inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, turns: 1, toolCalls: 0, llmCalls: 1, steps: 1, toolErrors: 0}

const sampleInvocation: TaskInvocation = {
  id: 'i1',
  tmSlug: 'tm',
  tmVersion: '0.1.0',
  rootSessionId: 'root1',
  childSessionId: 'c1',
  childAgentName: null,
  segment: 1,
  startEventIndex: 0,
  endEventIndex: null,
  taskSummary: 'task',
  startedAt: 1,
  endedAt: null,
  status: 'running',
  metrics: sampleMetrics,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 1,
  effectiveScore: null,
}

const sampleTeammateSummary: TeammateSummary = {
  slug: 'tm',
  title: 'TM',
  summary: 'S',
  hue: 'mist',
  version: '0.1.0',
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
  updatedAt: 2,
}

const samplePerms: PermissionsSpec = {allow: [], deny: []}

const sampleMemberDetail: MemberDetailDto = {
  summary: sampleTeammateSummary,
  resumeBody: '',
  frontMatter: {name: 'tm', title: 'TM', summary: 'S', version: '0.1.0', hue: 'mist', tags: []},
  prompts: [],
  contextFiles: [],
  skills: [],
  resources: [],
  permissions: samplePerms,
  versions: [],
  openDrafts: [sampleDraftSummary],
  validationWarnings: [],
  packagePath: '/p',
  hasLocalResources: false,
}

describe('shared constants', () => {
  test('plugin, rpc, panel, composer constants and routes are exact', () => {
    expect(PLUGIN_NAME).toBe('dsh-teammate')
    expect(RPC_CHANNEL).toBe('/dsh-teammate')
    expect(PANEL_KEY).toBe('dsh-teammate')
    expect(COMPOSER_SLOT).toBe('conversation.input.right')
    expect(HOST_ROUTES).toEqual({import: '/api/dsh-teammate/import', export: '/api/dsh-teammate/export', events: '/api/dsh-teammate/events', asset: '/api/dsh-teammate/asset'})
    expect(CLIENT_ROUTES).toEqual({import: 'api/dsh-teammate/import', export: 'api/dsh-teammate/export', events: 'api/dsh-teammate/events', asset: 'api/dsh-teammate/asset'})
    expect(INITIAL_VERSION).toBe('0.1.0')
  })

  test('hues, change kinds, tool lists and limits match exact values', () => {
    expect([...HUE_KEYS]).toEqual(['mist', 'celadon', 'terracotta', 'iris', 'moss', 'ochre', 'petrol', 'rosewood'])
    expect([...CHANGE_KINDS]).toEqual(['prompt', 'skill', 'context', 'resource', 'permission', 'profile'])
    expect([...CHANGE_KIND_ORDER]).toEqual(['prompt', 'skill', 'context', 'resource', 'permission', 'profile'])
    expect(PERMISSION_EXEMPT_TOOLS).toEqual(['run_code', 'send_message', 'list_agents', 'wait_agent', 'skill'])
    expect(RUNTIME_TM_TOOLS).toEqual(['teammate_run', 'teammate_rate'])
    expect(DRAFT_TOOLS).toEqual(['teammate_draft_write', 'teammate_draft_delete', 'teammate_draft_list', 'teammate_draft_read'])
    expect(ALL_TM_TOOLS).toEqual(['teammate_run', 'teammate_rate', 'teammate_draft_write', 'teammate_draft_delete', 'teammate_draft_list', 'teammate_draft_read'])
    expect(NATIVE_SUBAGENT_TOOLS).toEqual(['subagent', 'subagent_fork'])
    expect(LIMITS).toEqual({
      maxZipBytes: 67108864,
      maxFileBytes: 262144,
      maxDraftBytes: 2097152,
      maxResources: 100,
      maxZipEntries: 10000,
      maxZipUncompressedBytes: 536870912,
      maxZipEntryBytes: 67108864,
      maxPreloadOneBytes: 32768,
      maxPreloadTotalBytes: 131072,
      sseMaxQueue: 256,
      sseHeartbeatMs: 30000,
      turnSettleMs: 600,
    })
  })

  test('RPC_ENDPOINTS covers all 22 TeamMateApi keys with unique spec endpoint strings', () => {
    expect(Object.keys(RPC_ENDPOINTS)).toHaveLength(22)
    expect(RPC_ENDPOINTS).toEqual(expectedEndpoints)
    const keys = Object.keys(RPC_ENDPOINTS) as Array<keyof TeamMateApi>
    for (const key of keys) {
      const endpoint: string = RPC_ENDPOINTS[key]
      expect(typeof endpoint).toBe('string')
      expect(endpoint.startsWith('/')).toBe(false)
    }
    expect(new Set(Object.values(RPC_ENDPOINTS)).size).toBe(22)
  })
})

describe('TeamMateApi surface', () => {
  test('all 22 method signatures accept typed fake implementation and run', async () => {
    const fake: TeamMateApi = {
      getOverview: () =>
        Promise.resolve({
          teammates: [],
          stats: {teammateCount: 0, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
          recentDrafts: [],
          topTasks: [],
          boardRows: [],
        }),
      getMember: () => Promise.resolve(sampleMemberDetail),
      createQuick: ({title}) => Promise.resolve({slug: title, version: INITIAL_VERSION}),
      duplicateMember: ({slug}) => Promise.resolve({slug: `${slug}-2`, version: INITIAL_VERSION}),
      deleteMember: () => Promise.resolve({deleted: true}),
      restoreMember: ({slug}) => Promise.resolve({slug, version: INITIAL_VERSION}),
      listDrafts: () => Promise.resolve({items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}}),
      getDraft: () => Promise.resolve(sampleDraftDetail),
      acceptDraft: ({draftId}) => Promise.resolve({version: '0.2.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'tm', slug: draftId}),
      discardDraft: ({draftId}) => Promise.resolve({discarded: true, tmSlug: draftId}),
      diffVersion: () => Promise.resolve({toVersion: '0.2.0', files: []}),
      rollbackVersion: ({version}) => Promise.resolve({version}),
      listTasks: () => Promise.resolve({items: [], total: 0, stats: {taskCount: 0, ratedCount: 0, avg: null, sparkScores: [], versions: []}}),
      rateTask: () => Promise.resolve({invocation: sampleInvocation}),
      getSessionBindings: () => Promise.resolve({bindings: []}),
      registerSession: ({sessionId, tmSlug, kind, title}) =>
        Promise.resolve({binding: {sessionId, tmSlug, kind, purpose: 'train', title, activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 1, live: true, memberDeleted: false}}),
      getWorkbench: () => Promise.resolve({binding: null, activeDraft: null, archived: false}),
      readTranscript: () => Promise.resolve({items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: false}),
      getSessionMode: () => Promise.resolve({mode: 'auto', locked: false, roleKind: 'normal'}),
      setSessionMode: ({mode}) => Promise.resolve({mode, locked: false, roleKind: 'normal'}),
      importFromHostFolder: () => Promise.resolve({slug: 'imported', version: INITIAL_VERSION}),
      exportToHostFolder: ({targetDir}) => Promise.resolve({path: targetDir}),
    }
    expect(Object.keys(fake)).toHaveLength(22)
    expect((await fake.deleteMember({slug: 'tm'})).deleted).toBe(true)
    expect((await fake.createQuick({title: 'x', summary: 'y'})).version).toBe('0.1.0')
    expect((await fake.getWorkbench({sessionId: 's'})).binding).toBeNull()
  })
})

describe('shared and narrow type contracts', () => {
  test('diff rows, spans and file diff DTOs support inline pair, ctx, add, del and gap rows', () => {
    const spans: DiffSpan[] = [
      {kind: 'same', text: 'a '},
      {kind: 'del', text: 'b'},
      {kind: 'add', text: 'c'},
    ]
    const rows: DiffRow[] = [
      {kind: 'ctx', on: 1, nn: 1, text: 'a b'},
      {kind: 'del', on: 2, nn: null, text: 'old', spans: [spans[1]]},
      {kind: 'del', on: 3, nn: null, text: 'plain del'},
      {kind: 'add', on: null, nn: 2, text: 'new', spans: [spans[2]]},
      {kind: 'add', on: null, nn: 3, text: 'plain add'},
      {kind: 'pair', on: 4, nn: 4, text: 'new', oldText: 'old', newText: 'new', oldSpans: [spans[1]], newSpans: [spans[2]]},
      {kind: 'pair', on: 5, nn: 5, text: 'pair plain', oldText: 'po', newText: 'pn'},
      {kind: 'gap', count: 4, lines: [{kind: 'ctx', on: 6, nn: 6, text: 'gap ctx'}]},
    ]
    const file: FileDiffDto = {path: 'prompts/10-a.md', oldText: null, newText: 'x', added: 1, removed: 0, lines: rows}
    const aliasFile: TextDiffDto = file
    expect(spans.map(s => s.kind)).toEqual(['same', 'del', 'add'])
    expect(rows.map(r => r.kind)).toEqual(['ctx', 'del', 'del', 'add', 'add', 'pair', 'pair', 'gap'])
    expect(aliasFile.lines).toHaveLength(8)
  })

  test('resource, permissions, front matter and UnitTarget variants match spec', () => {
    const kindFile: ResourceKind = 'file'
    const modeOnDemand: ResourceMode = 'on-demand'
    const modePreload: ResourceMode = 'preload'
    const entry: ResourceEntry = {name: 'owasp', kind: kindFile, target: 'resources/owasp.md', usage: 'Use for review', mode: modePreload, bundled: true}
    const urlEntry: ResourceEntry = {name: 'web', kind: 'url', target: 'https://example.com', usage: 'Fetch', mode: modeOnDemand, bundled: false}
    const dirEntry: ResourceEntry = {...entry, name: 'dir', kind: 'dir'}
    const perms: PermissionsSpec = {allow: ['web_fetch'], deny: ['write']}
    const hue: HueKey = 'mist'
    const front: TeammateFrontMatter = {name: 'tm', title: 'TM', summary: 'Sum', version: '0.1.0', hue, tags: ['a'], model: 'm', reasoningEffort: 'high'}
    const frontMinimal: TeammateFrontMatter = {name: 'tm2', title: 'TM2', summary: 'S2', version: '0.1.0', hue: 'celadon', tags: []}
    const targets: UnitTarget[] = [
      {deleted: true},
      {deleted: false, kind: 'prompt', order: 10, text: 'hi', reason: 'r'},
      {deleted: false, kind: 'prompt', order: null, text: 'hi2'},
      {deleted: false, kind: 'skill', files: {'SKILL.md': 'body', 'bin.png': {base64: 'AA=='}}},
      {deleted: false, kind: 'context', text: 'ctx'},
      {deleted: false, kind: 'resource', entry},
      {deleted: false, kind: 'permission', tool: 'web_fetch', enabled: true},
      {deleted: false, kind: 'profile-field', hasValue: true, value: 'New title'},
      {deleted: false, kind: 'profile-body', body: 'Resume'},
      {deleted: false, kind: 'profile-avatar', svg: '<svg/>'},
    ]
    const nonDeletedKinds: string[] = []
    for (const target of targets) {
      if (!target.deleted) nonDeletedKinds.push(target.kind)
    }
    expect(nonDeletedKinds).toEqual(['prompt', 'prompt', 'skill', 'context', 'resource', 'permission', 'profile-field', 'profile-body', 'profile-avatar'])
    expect([entry.kind, urlEntry.kind, dirEntry.kind]).toEqual(['file', 'url', 'dir'])
    expect(perms.allow).toEqual(['web_fetch'])
    expect(front.hue).toBe('mist')
    expect(frontMinimal.model).toBeUndefined()
  })

  test('ChangeItemDto narrows by kind and profile part', () => {
    const base: BaseChangeItem = {
      changeKey: 'prompt:core',
      kind: 'prompt',
      op: 'modify',
      title: 'Core',
      subPath: 'prompts/10-core.md',
      reason: 'better',
      orderChange: {from: 20, to: 10} satisfies OrderChange,
      stats: {added: 1, removed: 1},
      overlap: false,
      baseText: 'b',
      currentText: 'c',
      lines: [],
      targetText: 't',
    }
    const field: ProfileFieldDto = {label: 'Title', fieldType: 'text', textOld: 'a', textNew: 'b', tagsAdded: [], tagsRemoved: [], selectOld: '', selectNew: ''}
    const row: ResourceFieldRow = {label: 'target', oldText: 'a', newText: 'b'}
    const items: ChangeItemDto[] = [
      {...base, kind: 'prompt', blockSlug: 'core', order: 10},
      {...base, kind: 'context', blockSlug: 'rules', order: null},
      {...base, kind: 'skill', descLines: [], attachedAdded: ['a.md'], attachedRemoved: []},
      {...base, kind: 'resource', rows: [row], resKind: 'file', bundled: false},
      {...base, kind: 'permission', tool: 'write', fromText: 'allow', toText: 'deny', toAllowed: false},
      {...base, kind: 'profile', part: 'field', field},
      {...base, kind: 'profile', part: 'body'},
      {...base, kind: 'profile', part: 'avatar', oldSvg: null, newSvg: '<svg/>'},
    ]
    const seen: string[] = []
    for (const item of items) {
      if (item.kind === 'profile') seen.push(`profile:${item.part}`)
      else if (item.kind === 'prompt' || item.kind === 'context') seen.push(`${item.kind}:${item.blockSlug}`)
      else seen.push(item.kind)
    }
    const ck: ChangeKind = items[0]?.kind ?? 'prompt'
    const summary: ChangeSummaryEntry = {kind: ck, count: items.length}
    expect(seen).toEqual(['prompt:core', 'context:rules', 'skill', 'resource', 'permission', 'profile:field', 'profile:body', 'profile:avatar'])
    expect(summary).toEqual({kind: 'prompt', count: 8})
  })

  test('draft, session, overview, member, task, transcript, import and sse DTO shapes', () => {
    const binding: SessionBinding = {sessionId: 's1', tmSlug: 'tm', kind: 'training', purpose: 'train', title: 'T', activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 2}
    const bindingDto: SessionBindingDto = {...binding, live: true, memberDeleted: false}
    const mode: SessionModeDto = {mode: 'auto', locked: false, roleKind: 'normal'}
    const workbench: WorkbenchDto = {binding: bindingDto, activeDraft: sampleDraftDetail, archived: false}
    const ver: VersionSummary = {version: '0.1.0', note: '', origin: 'publish', createdAt: 1, current: true, avg: null, ratedCount: 0, taskCount: 0, prevRatedAvg: null, delta: null}
    const stats: HomeStats = {teammateCount: 1, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []}
    const board: BoardRow = {slug: 'tm', title: 'TM', hue: 'mist', version: '0.1.0', avg: null, ratedCount: 0, taskCount: 0, prevRatedAvg: null, delta: null}
    const taskList: TaskListResult = {items: [sampleInvocation], total: 1, stats: {taskCount: 1, ratedCount: 0, avg: null, sparkScores: [], versions: ['0.1.0']}}
    const home: HomeData = {teammates: [sampleTeammateSummary], stats, recentDrafts: [sampleDraftSummary], topTasks: [sampleInvocation], boardRows: [board]}
    const tItems: TranscriptItem[] = [
      {key: 'k1', kind: 'user', text: 'hi'},
      {key: 'k2', kind: 'assistant', text: 'hello', at: 2},
      {key: 'k3', kind: 'draft-action', toolName: 'teammate_draft_write', path: 'TEAMMATE.md'},
      {key: 'k4', kind: 'draft-action', toolName: 'teammate_draft_list', path: null},
    ]
    const page: TranscriptPage = {items: tItems, totalItems: 4, startItemIndex: 0, endItemIndex: 4, hasMoreBefore: false, running: true}
    const imp: ImportResult = {slug: 'tm', version: '0.1.0'}
    const frames: SseChangeFrame[] = [{type: 'ready'}, {type: 'change', topics: ['drafts'], id: 'tm', sessionId: 's1'}]
    const parts: SessionPromptPart[] = [{type: 'text', text: 'hi'}]
    expect(workbench.archived).toBe(false)
    expect(mode.roleKind).toBe('normal')
    expect(home.teammates).toHaveLength(1)
    expect(sampleMemberDetail.summary.slug).toBe('tm')
    expect(ver.version).toBe(taskList.items[0]?.tmVersion)
    expect(page.items).toHaveLength(4)
    expect(imp.version).toBe('0.1.0')
    expect(frames[0]?.type).toBe('ready')
    expect(parts[0]?.type).toBe('text')
  })

  test('host and client narrow face types are structurally usable without runtime exports', () => {
    const usage: TokenUsageLike = {inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4}
    const block: ContentBlockLike = {type: 'text', text: 'hi'}
    const ev: SessionEventLike = {seq: 1, time: 10, type: 'assistant/message', data: {usage, message: {content: [block]}}}
    const agent: AgentLike = {id: 'a1', session: {id: 's1', header: {cwd: 'C:/w', origin: 'subagent'}, events: [ev]}, ctx: {}, status: 'idle'}
    const toolRun: ToolRunContextLike = {agent, signal: new AbortController().signal, callId: 'call1'}
    const toolDef: ToolDefinitionLike = {
      name: 'teammate_run',
      description: 'Run',
      parameters: {type: 'object'},
      output: {schema: {type: 'string'}, render: (_args, value) => [{type: 'text', text: typeof value === 'string' ? value : ''}]},
      host: 'independent',
      execute: (_args, _exec) => Promise.resolve('ok'),
    }
    const toolsFace: ToolsFace = {register: noopDisposer, restrict: noopDisposer, guard: noopDisposer, getAll: () => [toolDef], getRegistration: () => toolDef}
    const sec: SystemPromptSectionInput = {name: 's', order: 20, text: asm => asm?.session?.id ?? '', interpolate: false}
    const ctxIn: ContextInput = {name: 'c', order: 140, text: 'ctx', interpolate: false}
    const sp: SystemPromptFace = {section: noopDisposer, context: noopDisposer}
    const sk: SkillsFace = {register: noopDisposer}
    const sub: SubagentsFace = {startActivation: () => Promise.resolve({childId: 'c1', name: 'agent-1', result: Promise.resolve({stopReason: 'end'})}), resolveName: () => 'agent-1'}
    const sq: SessionQueryFace = {readSession: () => Promise.resolve({events: [ev]})}
    const sh: SessionsHostFace = {get: () => ({id: 's1'})}
    const ag: AgentsFace = {get: () => agent}

    const connRpc: ConnectionRpcFace = {rpc: {call: () => Promise.resolve({ok: true})}}
    const connClient: ConnectionClientFace = {rpc: connRpc.rpc}
    const remoteOk: RemoteResultLike = {ok: true}
    const remoteErr: RemoteResultLike = {ok: false, error: {message: 'bad'}}
    const ref: SessionRefLike = {
      sessionId: 's1',
      binding: {session: {prompt: () => Promise.resolve(remoteOk), rename: () => Promise.resolve(remoteErr)}},
      ready: Promise.resolve(undefined),
      release: noop,
    }
    const sessions: SessionsClientFace = {create: () => Promise.resolve('s1'), retain: () => ref}
    const listing: DirectoryListingLike = {path: '/p', home: '/h', crumbs: [{name: 'p', path: '/p'}], entries: [{name: 'f', path: '/p/f', hidden: false}]}
    const uiw: UiWorkspaceClientFace = {openSession: noop, listDirectory: () => Promise.resolve(listing), pickDirectory: () => Promise.resolve('/p')}
    const ws: WorkspacesClientFace = {list: {getSnapshot: () => ({items: [{workspaceId: 'w1', path: '/p', title: 'W'}]})}}
    const conv: ConversationClientFace = {input: {requestDraftInitialization: () => 'draft-id'}}
    const loc: LocaleService = {register: noopDisposer, bind: () => (_key, _params) => ''}
    const slotReg: SlotRegistration = {name: 'main', inject: () => ({a: 1})}
    const clientCtx: ClientCtx | null = null

    expect(sp && sk && sub && sq && sh && ag && sec && ctxIn && toolsFace && loc).toBeTruthy()
    expect(connClient.rpc).toBe(connRpc.rpc)
    expect(toolRun.callId).toBe('call1')
    expect(slotReg.inject?.()).toEqual({a: 1})
    expect(clientCtx).toBeNull()
    expect(toolDef.output.render({}, 'hi')[0]?.text).toBe('hi')
    expect(ref.sessionId).toBe('s1')
    expect(sessions && uiw && ws && conv).toBeTruthy()
  })
})
