export const PLUGIN_NAME = 'dsh-teammate'
export const RPC_CHANNEL = '/dsh-teammate'

export const HOST_ROUTES = {import: '/api/dsh-teammate/import', export: '/api/dsh-teammate/export', events: '/api/dsh-teammate/events', asset: '/api/dsh-teammate/asset'} as const

export const CLIENT_ROUTES = {import: 'api/dsh-teammate/import', export: 'api/dsh-teammate/export', events: 'api/dsh-teammate/events', asset: 'api/dsh-teammate/asset'} as const

export const PANEL_KEY = 'dsh-teammate'
export const COMPOSER_SLOT = 'conversation.input.right'

export const HUE_KEYS = ['mist', 'celadon', 'terracotta', 'iris', 'moss', 'ochre', 'petrol', 'rosewood'] as const
export type HueKey = (typeof HUE_KEYS)[number]

export const CHANGE_KINDS = ['prompt', 'skill', 'context', 'resource', 'permission', 'profile'] as const
export type ChangeKind = (typeof CHANGE_KINDS)[number]
export const CHANGE_KIND_ORDER: readonly ChangeKind[] = CHANGE_KINDS

export const PERMISSION_EXEMPT_TOOLS = ['run_code', 'send_message', 'list_agents', 'wait_agent', 'skill']
export const RUNTIME_TM_TOOLS = ['teammate_run', 'teammate_rate']
export const DRAFT_TOOLS = ['teammate_draft_write', 'teammate_draft_delete', 'teammate_draft_list', 'teammate_draft_read']
export const ALL_TM_TOOLS = [...RUNTIME_TM_TOOLS, ...DRAFT_TOOLS]
export const NATIVE_SUBAGENT_TOOLS = ['subagent', 'subagent_fork']
export const INITIAL_VERSION = '0.1.0'

export const LIMITS = {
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
}
