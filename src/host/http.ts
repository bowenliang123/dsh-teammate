import {HOST_ROUTES, LIMITS} from '../shared/constants'
import {parseZipBundle} from './archive'
import {errorMessage, StoreError} from './errors'
import {isValidSlug} from './paths'
import type {SseHub} from './sseHub'
import type {TeammateStore} from './store'
import {getExportZip, importArchiveBundle, readAssetBytes} from './storeImport'

export interface ImportHttpDeps {
  store: TeammateStore
  rootDir: string
  now?: () => number
}

export interface ExportHttpDeps {
  store: TeammateStore
}

export interface AssetHttpDeps {
  store: TeammateStore
}

export interface EventsHttpDeps {
  sseHub: SseHub
}

export interface FetchRouteDeps {
  store: TeammateStore
  rootDir: string
  sseHub: SseHub
  now?: () => number
}

export type FetchRouteMethod = 'GET' | 'HEAD' | 'POST'

export interface FetchRouteRegistration {
  path: string
  methods: FetchRouteMethod[]
  requestBody: 'buffered'
  fetch: (req: Request) => Promise<Response>
}

export interface ConnectionFetchLike {
  register(route: FetchRouteRegistration): () => void | Promise<void>
}

const JSON_HEADERS = {'content-type': 'application/json; charset=utf-8'}

export function httpErrorResponse(err: unknown, notFoundStatus = 404): Response {
  const isStore = err instanceof StoreError
  const code = err instanceof StoreError ? err.code : 'tm/io-error'
  let status = 400
  if (!isStore) status = 500
  else if (code === 'tm/too-large') status = 413
  else if (code === 'tm/slug-exists' || code === 'tm/conflict-path' || code === 'tm/version-exists') status = 409
  else if (code === 'tm/not-found') status = notFoundStatus
  const body = {ok: false as const, error: {code, message: errorMessage(err), details: {}}}
  return new Response(JSON.stringify(body), {status, headers: JSON_HEADERS})
}

const jsonOkResponse = (value: unknown): Response => {
  const body = JSON.stringify({ok: true, value})
  return new Response(body, {status: 200, headers: JSON_HEADERS})
}

export function contentDispositionHeader(filename: string): string {
  const ascii = filename.replace(/[^A-Za-z0-9._-]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

export async function handleImportRequest(request: Request, deps: ImportHttpDeps): Promise<Response> {
  const declaredHeader = request.headers.get('content-length')
  if (declaredHeader !== null) {
    const declared = Number.parseInt(declaredHeader, 10)
    if (!Number.isNaN(declared) && declared > LIMITS.maxZipBytes) {
      return httpErrorResponse(new StoreError('tm/too-large', 'Zip upload exceeds maximum compressed size'), 400)
    }
  }
  try {
    const buffer = await request.arrayBuffer()
    if (buffer.byteLength > LIMITS.maxZipBytes) throw new StoreError('tm/too-large', 'Zip upload exceeds maximum compressed size')
    const params = new URL(request.url).searchParams
    const conflictPolicy: 'rename' | 'overwrite' = params.get('conflictPolicy') === 'overwrite' ? 'overwrite' : 'rename'
    const overwriteConfirmed = params.get('overwriteConfirmed') === 'true'
    const restoreArchive = params.get('restoreArchive') !== 'false'
    const parsed = await parseZipBundle(new Uint8Array(buffer))
    const result = await importArchiveBundle(deps.store, parsed, {conflictPolicy, overwriteConfirmed, restoreArchive, ...(deps.now !== undefined ? {now: deps.now} : {})})
    return jsonOkResponse(result)
  } catch (err) {
    return httpErrorResponse(err, 400)
  }
}

export async function handleExportRequest(request: Request, deps: ExportHttpDeps): Promise<Response> {
  const params = new URL(request.url).searchParams
  const slug = params.get('slug')
  if (slug === null || !isValidSlug(slug)) {
    return httpErrorResponse(new StoreError('tm/invalid-request', 'Invalid or missing teammate slug'), 400)
  }
  const mode: 'package' | 'archive' = params.get('mode') === 'archive' ? 'archive' : 'package'
  const includeResources = params.get('includeResources') === 'true'
  const headers: Record<string, string> = {'content-type': 'application/zip', 'cache-control': 'no-store', 'content-disposition': contentDispositionHeader(`${slug}-${mode}.zip`)}
  if (request.method === 'HEAD') return new Response(null, {status: 200, headers})
  try {
    const zipBytes = await getExportZip(deps.store, slug, mode, includeResources)
    return new Response(new Uint8Array(zipBytes), {status: 200, headers})
  } catch (err) {
    return httpErrorResponse(err, 404)
  }
}

export function handleEventsRequest(request: Request, deps: EventsHttpDeps): Response {
  const {stream} = deps.sseHub.subscribe(request.signal)
  return new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store'}})
}

export async function handleAssetRequest(request: Request, deps: AssetHttpDeps): Promise<Response> {
  const params = new URL(request.url).searchParams
  const slug = params.get('slug')
  const relPath = params.get('path')
  if (slug === null || relPath === null) {
    return httpErrorResponse(new StoreError('tm/invalid-request', 'Missing slug or path query parameter'), 400)
  }
  const versionParam = params.get('version')
  const version = versionParam === null || versionParam === '' ? undefined : versionParam
  try {
    const asset = await readAssetBytes(deps.store, slug, relPath, version)
    if (asset === null) return httpErrorResponse(new StoreError('tm/not-found', 'Asset not found'), 404)
    const headers: Record<string, string> = {'content-type': asset.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache'}
    if (asset.mime === 'image/svg+xml') headers['content-security-policy'] = "script-src 'none'"
    const body = request.method === 'HEAD' ? null : new Uint8Array(asset.data)
    return new Response(body, {status: 200, headers})
  } catch (err) {
    return httpErrorResponse(err, 404)
  }
}

export function registerFetchRoutes(connectionFetch: ConnectionFetchLike, deps: FetchRouteDeps): () => Promise<void> {
  const routes: FetchRouteRegistration[] = [
    {path: HOST_ROUTES.import, methods: ['POST'], requestBody: 'buffered', fetch: req => handleImportRequest(req, deps)},
    {path: HOST_ROUTES.export, methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: req => handleExportRequest(req, deps)},
    {path: HOST_ROUTES.events, methods: ['GET'], requestBody: 'buffered', fetch: req => Promise.resolve(handleEventsRequest(req, deps))},
    {path: HOST_ROUTES.asset, methods: ['GET', 'HEAD'], requestBody: 'buffered', fetch: req => handleAssetRequest(req, deps)},
  ]
  const disposers = routes.map(route => connectionFetch.register(route))
  return async () => {
    await Promise.all(disposers.map(d => Promise.resolve(d())))
  }
}
