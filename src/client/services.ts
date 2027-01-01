import type {ReactElement} from 'react'
import type {SessionPromptPart} from '../shared/types'

export interface SlotRegistration {
  name: string
  id?: string
  order?: number
  key?: string
  label?: () => string
  locale?: string
  inject?: () => Record<string, unknown>
}

export interface SlotsService {
  inject(name: string, callback: () => () => void): () => void
  register(registration: SlotRegistration, component: (props: never) => ReactElement): () => void
}

export interface LocaleService {
  register(ns: string, localeOrDicts: string | Record<string, Record<string, string>>, dict?: Record<string, string>): () => void
  bind(ns: string): (key: string, params?: Record<string, unknown>) => string
}

export interface ClientCtx {
  inject?(deps: readonly string[], callback: (scope: ClientCtx) => void): unknown
  get(name: string): unknown
  effect(fn: () => unknown, label?: string): unknown
  slots: SlotsService
  locale: LocaleService
}

export interface ConnectionRpcFace {
  rpc: {call(channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown>}
}

export interface ConnectionClientFace {
  rpc: ConnectionRpcFace['rpc']
}

export type RemoteResultLike = {ok: true} | {ok: false; error: {message: string}}

export interface SessionRefLike {
  sessionId: string
  binding: {session: {prompt(content: SessionPromptPart[], mode: 'queue' | 'steer'): Promise<RemoteResultLike>; rename(title: string): Promise<RemoteResultLike>}}
  ready: Promise<unknown>
  release(): void
}

export interface SessionsClientFace {
  create(opts?: {workspaceId?: string; cwd?: string}): Promise<string>
  retain(id: string, opts: {source: 'controllerOperation'}): SessionRefLike
}

export interface DirectoryListingLike {
  path: string
  home: string
  crumbs: Array<{name: string; path: string}>
  entries: Array<{name: string; path: string; hidden: boolean}>
}

export interface UiWorkspaceClientFace {
  openSession(id: string): void
  listDirectory(path?: string): Promise<DirectoryListingLike>
  pickDirectory?(): Promise<string | null>
}

export interface WorkspacesClientFace {
  list: {getSnapshot(): {items: Array<{workspaceId: string; path?: string; title: string}>}}
}

export interface ConversationClientFace {
  input: {requestDraftInitialization(binding: unknown, opts: {prompt: string; whenDraftExists: 'keep' | 'append'}): string}
}
