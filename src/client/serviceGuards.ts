import type {ClientApi, RpcCallFn} from './api'
import type {ConnectionClientFace, ConversationClientFace, SessionsClientFace, UiWorkspaceClientFace, WorkspacesClientFace} from './services'
import type {FlowDeps} from './sessionFlows'
import type {LiveSessionLike} from './views/MemberSessions'

export interface LiveSessionEntry extends LiveSessionLike {
  id: string
}

export interface LiveSessionsSource {
  subscribe: (cb: () => void) => () => void
  getSnapshot: () => ReadonlyMap<string, LiveSessionLike>
}

const SERVICE_UNAVAILABLE = 'Sessions service unavailable'
const EMPTY_LIVE_MAP: ReadonlyMap<string, LiveSessionLike> = new Map()
const NOOP = (): void => {}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

export function getConnectionClient(v: unknown): ConnectionClientFace | null {
  const rec = asRecord(v)
  if (rec === null) return null
  const rpc = asRecord(rec.rpc)
  if (rpc === null || typeof rpc.call !== 'function') return null
  return rec as unknown as ConnectionClientFace
}

export function getSessionsClient(v: unknown): SessionsClientFace | null {
  const rec = asRecord(v)
  if (rec === null || typeof rec.create !== 'function' || typeof rec.retain !== 'function') return null
  return rec as unknown as SessionsClientFace
}

export function ensureSessionsClient(v: unknown): SessionsClientFace {
  const found = getSessionsClient(v)
  if (found !== null) return found
  return {
    create: () => Promise.reject(new Error('Sessions service unavailable')),
    retain: () => {
      throw new Error(SERVICE_UNAVAILABLE)
    },
  }
}

export function getUiWorkspaceClient(v: unknown): UiWorkspaceClientFace | null {
  const rec = asRecord(v)
  if (rec === null || typeof rec.openSession !== 'function' || typeof rec.listDirectory !== 'function') return null
  return rec as unknown as UiWorkspaceClientFace
}

export function getWorkspacesClient(v: unknown): WorkspacesClientFace | null {
  const rec = asRecord(v)
  if (rec === null) return null
  const list = asRecord(rec.list)
  if (list === null || typeof list.getSnapshot !== 'function') return null
  return rec as unknown as WorkspacesClientFace
}

export function getConversationClient(v: unknown): ConversationClientFace | null {
  const rec = asRecord(v)
  if (rec === null) return null
  const input = asRecord(rec.input)
  if (input === null || typeof input.requestDraftInitialization !== 'function') return null
  return rec as unknown as ConversationClientFace
}

export function createRpcCaller(conn: ConnectionClientFace | null): RpcCallFn {
  if (conn === null) return () => Promise.reject(new Error('Connection unavailable'))
  return (channel, endpoint, payload, signal) => conn.rpc.call(channel, endpoint, payload, signal)
}

function narrowLiveEntry(key: string, value: unknown): LiveSessionEntry | null {
  const rec = asRecord(value)
  if (rec === null) return null
  const out: LiveSessionEntry = {id: key}
  if (typeof rec.title === 'string') out.title = rec.title
  if (typeof rec.displayTitle === 'string') out.displayTitle = rec.displayTitle
  if (typeof rec.running === 'boolean') out.running = rec.running
  if (typeof rec.updatedAt === 'number') out.updatedAt = rec.updatedAt
  return out
}

function buildLiveMap(raw: unknown): ReadonlyMap<string, LiveSessionLike> {
  const root = asRecord(raw)
  const map = new Map<string, LiveSessionLike>()
  if (root === null) return map
  const entries = Object.entries(asRecord(root.byId) ?? {})
  for (const [key, value] of entries) {
    const entry = narrowLiveEntry(key, value)
    if (entry !== null) map.set(key, entry)
  }
  return map
}

export function createLiveSessionsSource(sessionsService: unknown): LiveSessionsSource {
  const serviceRec = asRecord(sessionsService)
  const listObj = serviceRec === null ? null : asRecord(serviceRec.list)
  if (listObj === null || typeof listObj.subscribe !== 'function' || typeof listObj.getSnapshot !== 'function') {
    return {subscribe: () => NOOP, getSnapshot: () => EMPTY_LIVE_MAP}
  }
  const subscribeFn = listObj.subscribe as (this: unknown, cb: () => void) => unknown
  const getSnapshotFn = listObj.getSnapshot as (this: unknown) => unknown
  let lastRaw: unknown
  let lastMap: ReadonlyMap<string, LiveSessionLike> | null = null
  return {
    subscribe: cb => {
      const cleanup = subscribeFn.call(listObj, cb)
      return typeof cleanup === 'function' ? (cleanup as () => void) : NOOP
    },
    getSnapshot: () => {
      const raw: unknown = getSnapshotFn.call(listObj)
      if (lastMap !== null && raw === lastRaw) return lastMap
      lastRaw = raw
      lastMap = buildLiveMap(raw)
      return lastMap
    },
  }
}

export function buildFlowDeps(ctxGet: (name: string) => unknown, api: ClientApi): FlowDeps {
  const uiWorkspace = getUiWorkspaceClient(ctxGet('uiWorkspace'))
  const conversation = getConversationClient(ctxGet('conversation'))
  const workspaces = getWorkspacesClient(ctxGet('workspaces'))
  return {
    sessions: ensureSessionsClient(ctxGet('sessions')),
    api,
    ...(uiWorkspace !== null ? {uiWorkspace} : {}),
    ...(conversation !== null ? {conversation} : {}),
    ...(workspaces !== null ? {workspaces} : {}),
  }
}
