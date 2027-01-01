import {RPC_ENDPOINTS, type TeamMateApi} from '../shared/api'
import {CLIENT_ROUTES, RPC_CHANNEL} from '../shared/constants'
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
} from '../shared/types'

export type RpcCallFn = (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => Promise<unknown>

export interface ImportZipOptions {
  conflictPolicy?: 'rename' | 'overwrite'
  overwriteConfirmed?: boolean
  restoreArchive?: boolean
}

export interface ExportUrlOptions {
  slug: string
  mode: 'package' | 'archive'
  includeResources: boolean
}

export interface AssetUrlOptions {
  slug: string
  path: string
  version?: string
}

export type ClientApi = TeamMateApi & {
  importZipBytes(bytes: Uint8Array, opts?: ImportZipOptions, signal?: AbortSignal): Promise<ImportResult>
  buildExportUrl(opts: ExportUrlOptions): string
  buildAssetUrl(opts: AssetUrlOptions): string
}

export class ApiError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

export function parseRpcEnvelope<T>(raw: unknown, mapValue: (v: unknown) => T): {ok: true; value: T} | {ok: false; error: {code: string; message: string}} {
  const obj = asObject(raw)
  if (obj === null || typeof obj.ok !== 'boolean') {
    return {ok: false, error: {code: 'tm/invalid-envelope', message: 'Request failed'}}
  }
  if (!obj.ok) {
    const err = asObject(obj.error)
    const code = err !== null && typeof err.code === 'string' && err.code !== '' ? err.code : 'tm/request-failed'
    const message = err !== null && typeof err.message === 'string' && err.message !== '' ? err.message : 'Request failed'
    return {ok: false, error: {code, message}}
  }
  try {
    return {ok: true, value: mapValue(obj.value)}
  } catch (err: unknown) {
    return {ok: false, error: {code: 'tm/map-failed', message: err instanceof Error ? err.message : 'Request failed'}}
  }
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export function createApi(callRpc: RpcCallFn, fetchImpl?: FetchLike): ClientApi {
  const call = async <T>(endpoint: string, payload: unknown, signal?: AbortSignal): Promise<T> => {
    const raw: unknown = await callRpc(RPC_CHANNEL, endpoint, payload, signal)
    const parsed = parseRpcEnvelope<T>(raw, value => value as T)
    if (!parsed.ok) throw new ApiError(parsed.error.code, parsed.error.message)
    return parsed.value
  }
  const f: FetchLike = fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init))

  return {
    getOverview: () => call<HomeData>(RPC_ENDPOINTS.getOverview, {}),
    getMember: (req: {slug: string}) => call<MemberDetailDto>(RPC_ENDPOINTS.getMember, req),
    createQuick: (req: {title: string; summary: string; hue?: string; model?: string; reasoningEffort?: string}) => call<{slug: string; version: string}>(RPC_ENDPOINTS.createQuick, req),
    duplicateMember: (req: {slug: string}) => call<{slug: string; version: string}>(RPC_ENDPOINTS.duplicateMember, req),
    deleteMember: (req: {slug: string}) => call<{deleted: true}>(RPC_ENDPOINTS.deleteMember, req),
    restoreMember: (req: {slug: string}) => call<{slug: string; version: string}>(RPC_ENDPOINTS.restoreMember, req),
    listDrafts: (req: {tmSlug?: string}) => call<{items: DraftSummary[]; stats: {draftCount: number; teammateCount: number; itemCount: number}}>(RPC_ENDPOINTS.listDrafts, req),
    getDraft: (req: {draftId: string}) => call<DraftDetailDto>(RPC_ENDPOINTS.getDraft, req),
    acceptDraft: (req: {draftId: string; changeKeys?: string[]; newVersion?: string; note?: string}) =>
      call<{version: string; remainingChangeCount: number; draftDeleted: boolean; tmSlug: string; slug: string}>(RPC_ENDPOINTS.acceptDraft, req),
    discardDraft: (req: {draftId: string}) => call<{discarded: true; tmSlug: string}>(RPC_ENDPOINTS.discardDraft, req),
    diffVersion: (req: {tmSlug: string; fromVersion: string}) => call<{toVersion: string; files: FileDiffDto[]}>(RPC_ENDPOINTS.diffVersion, req),
    rollbackVersion: (req: {tmSlug: string; version: string; note?: string}) => call<{version: string}>(RPC_ENDPOINTS.rollbackVersion, req),
    listTasks: (req: {tmSlug?: string; version?: string; limit?: number; beforeStartedAt?: number; beforeId?: string}) => call<TaskListResult>(RPC_ENDPOINTS.listTasks, req),
    rateTask: (req: {invocationId: string; score: number; comment?: string}) => call<{invocation: TaskInvocation}>(RPC_ENDPOINTS.rateTask, req),
    getSessionBindings: () => call<{bindings: SessionBindingDto[]}>(RPC_ENDPOINTS.getSessionBindings, {}),
    registerSession: (req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string; activeDraftId?: string}) =>
      call<{binding: SessionBindingDto}>(RPC_ENDPOINTS.registerSession, req),
    getWorkbench: (req: {sessionId: string}) => call<WorkbenchDto>(RPC_ENDPOINTS.getWorkbench, req),
    readTranscript: (req: {sessionId: string; beforeItemIndex?: number; sinceItemIndex?: number; limit?: number}) => call<TranscriptPage>(RPC_ENDPOINTS.readTranscript, req),
    getSessionMode: (req: {sessionId: string}) => call<SessionModeDto>(RPC_ENDPOINTS.getSessionMode, req),
    setSessionMode: (req: {sessionId: string; mode: string}) => call<SessionModeDto>(RPC_ENDPOINTS.setSessionMode, req),
    importFromHostFolder: (req: {path: string; conflictPolicy?: 'rename' | 'overwrite'; overwriteConfirmed?: boolean}) => call<ImportResult>(RPC_ENDPOINTS.importFromHostFolder, req),
    exportToHostFolder: (req: {slug: string; targetDir: string; mode?: 'package' | 'archive'; includeResources?: boolean; overwriteConfirmed?: boolean}) =>
      call<{path: string}>(RPC_ENDPOINTS.exportToHostFolder, req),
    importZipBytes: async (bytes: Uint8Array, opts?: ImportZipOptions, signal?: AbortSignal): Promise<ImportResult> => {
      const params = new URLSearchParams()
      if (opts?.conflictPolicy !== undefined) params.set('conflictPolicy', opts.conflictPolicy)
      if (opts?.overwriteConfirmed !== undefined) params.set('overwriteConfirmed', String(opts.overwriteConfirmed))
      if (opts?.restoreArchive !== undefined) params.set('restoreArchive', String(opts.restoreArchive))
      const query = params.toString()
      const url = query === '' ? CLIENT_ROUTES.import : `${CLIENT_ROUTES.import}?${query}`
      let res: Response
      try {
        res = await f(url, {method: 'POST', headers: {'content-type': 'application/zip'}, body: new Uint8Array(bytes), signal})
      } catch (err: unknown) {
        throw new ApiError('tm/network', err instanceof Error ? err.message : 'Request failed')
      }
      let body: unknown
      try {
        body = (await res.json()) as unknown
      } catch (err: unknown) {
        throw new ApiError('tm/invalid-response', res.ok ? (err instanceof Error ? err.message : 'Request failed') : `HTTP ${String(res.status)}`)
      }
      const parsed = parseRpcEnvelope<ImportResult>(body, value => value as ImportResult)
      if (!parsed.ok) throw new ApiError(parsed.error.code, parsed.error.message)
      if (!res.ok) throw new ApiError('tm/http-error', `HTTP ${String(res.status)}`)
      return parsed.value
    },
    buildExportUrl: (opts: ExportUrlOptions): string => {
      const params = new URLSearchParams()
      params.set('slug', opts.slug)
      params.set('mode', opts.mode)
      params.set('includeResources', opts.includeResources ? 'true' : 'false')
      return `${CLIENT_ROUTES.export}?${params.toString()}`
    },
    buildAssetUrl: (opts: AssetUrlOptions): string => {
      const params = new URLSearchParams()
      params.set('slug', opts.slug)
      params.set('path', opts.path)
      if (opts.version !== undefined) params.set('version', opts.version)
      return `${CLIENT_ROUTES.asset}?${params.toString()}`
    },
  }
}
