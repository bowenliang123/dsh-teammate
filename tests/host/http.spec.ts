import {spyOn} from 'bun:test'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {parseZipBundle} from '../../src/host/archive'
import {StoreError} from '../../src/host/errors'
import type {CapabilityTree} from '../../src/host/fsTree'
import {
  contentDispositionHeader,
  handleAssetRequest,
  handleEventsRequest,
  handleExportRequest,
  handleImportRequest,
  httpErrorResponse,
  registerFetchRoutes,
  type FetchRouteRegistration,
} from '../../src/host/http'
import {SseHub} from '../../src/host/sseHub'
import {TeammateStore} from '../../src/host/store'
import {getExportZip, importCapabilityTree} from '../../src/host/storeImport'
import {HOST_ROUTES, LIMITS} from '../../src/shared/constants'
import type {TaskInvocation} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const BASE_URL = 'http://127.0.0.1:3080'
const pkgTm = (name: string): string => `---\nname: ${name}\ntitle: Test TM\nsummary: Summary text\nversion: 0.1.0\nhue: mist\ntags: []\n---\n\nBody\n`

const sampleInv = (id: string, tmSlug: string, tmVersion: string): TaskInvocation => ({
  id,
  tmSlug,
  tmVersion,
  rootSessionId: 'root-1',
  childSessionId: null,
  childAgentName: null,
  segment: 1,
  startEventIndex: 0,
  endEventIndex: 5,
  taskSummary: 'task',
  startedAt: 100,
  endedAt: 200,
  status: 'completed',
  metrics: null,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 200,
})

describe('http', () => {
  const tempDirs: string[] = []
  const stores: TeammateStore[] = []
  const hubs: SseHub[] = []

  const makeTemp = async (tag: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), `tm-http-${tag}-`))
    tempDirs.push(dir)
    return dir
  }

  const makeStore = async (): Promise<TeammateStore> => {
    const base = await makeTemp('data')
    const store = new TeammateStore(join(base, 'store'))
    await store.init()
    stores.push(store)
    return store
  }

  const makeHub = (opts?: ConstructorParameters<typeof SseHub>[0]): SseHub => {
    const hub = new SseHub(opts)
    hubs.push(hub)
    return hub
  }

  afterEach(async () => {
    for (const h of hubs.splice(0)) h.closeAll()
    for (const s of stores.splice(0)) s.dispose()
    for (const dir of tempDirs.splice(0)) await rm(dir, {recursive: true, force: true})
  })

  test('contentDispositionHeader encodes UTF-8 RFC 5987 and httpErrorResponse maps statuses and payloads', async () => {
    const utf8 = contentDispositionHeader('中文助手-档案.zip')
    expect(utf8).toContain(`filename*=UTF-8''${encodeURIComponent('中文助手-档案.zip')}`)
    expect(/[^\x20-\x7e]/.test(utf8)).toBe(false)
    const ascii = contentDispositionHeader('alpha-package.zip')
    expect(ascii).toBe('attachment; filename="alpha-package.zip"; filename*=UTF-8\'\'alpha-package.zip')

    const cases: Array<[unknown, number | undefined, number, string, string]> = [
      [new StoreError('tm/too-large', 'too big'), undefined, 413, 'tm/too-large', 'too big'],
      [new StoreError('tm/slug-exists', 'slug'), undefined, 409, 'tm/slug-exists', 'slug'],
      [new StoreError('tm/conflict-path', 'path'), undefined, 409, 'tm/conflict-path', 'path'],
      [new StoreError('tm/version-exists', 'ver'), undefined, 409, 'tm/version-exists', 'ver'],
      [new StoreError('tm/not-found', 'nf'), undefined, 404, 'tm/not-found', 'nf'],
      [new StoreError('tm/not-found', 'nf400'), 400, 400, 'tm/not-found', 'nf400'],
      [new StoreError('tm/invalid-request', 'inv'), undefined, 400, 'tm/invalid-request', 'inv'],
      [new StoreError('tm/invalid-spec', 'spec'), undefined, 400, 'tm/invalid-spec', 'spec'],
      [new Error('boom'), undefined, 500, 'tm/io-error', 'boom'],
      ['plain string error', undefined, 500, 'tm/io-error', 'plain string error'],
      [null, undefined, 500, 'tm/io-error', 'Unknown error'],
    ]
    for (const [err, nfStatus, wantStatus, wantCode, wantMsg] of cases) {
      const res = nfStatus === undefined ? httpErrorResponse(err) : httpErrorResponse(err, nfStatus)
      expect(res.status).toBe(wantStatus)
      expect(res.headers.get('content-type')).toContain('application/json')
      const json = (await res.json()) as {ok: boolean; error: {code: string; message: string; details: Record<string, unknown>}}
      expect(json).toEqual({ok: false, error: {code: wantCode, message: wantMsg, details: {}}})
    }
  })

  test('handleImportRequest imports package and archive zips with query flags, size caps, and errors', async () => {
    const srcStore = await makeStore()
    await importCapabilityTree(srcStore, {slug: 'zip-src', tree: {'TEAMMATE.md': enc(pkgTm('zip-src')), 'prompts/01-a.md': enc('hello')}, conflictPolicy: 'rename'})
    const pkgZip = await getExportZip(srcStore, 'zip-src', 'package', false)

    const dstStore = await makeStore()
    const post = (body: Uint8Array, query = '', headers?: Record<string, string>): Request =>
      new Request(`${BASE_URL}${HOST_ROUTES.import}${query}`, {method: 'POST', body: new Uint8Array(body), headers})

    const res1 = await handleImportRequest(post(new Uint8Array(pkgZip)), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(res1.status).toBe(200)
    expect(res1.headers.get('content-type')).toContain('application/json')
    const j1 = (await res1.json()) as {ok: boolean; value: {slug: string; version: string}}
    expect(j1).toEqual({ok: true, value: {slug: 'zip-src', version: '0.1.0'}})

    const resRename = await handleImportRequest(post(new Uint8Array(pkgZip), '?conflictPolicy=bogus'), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resRename.status).toBe(200)
    const jRename = (await resRename.json()) as {value: {slug: string}}
    expect(jRename.value.slug).toBe('zip-src-2')

    const resNoConfirm = await handleImportRequest(post(new Uint8Array(pkgZip), '?conflictPolicy=overwrite&overwriteConfirmed=1'), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resNoConfirm.status).toBe(409)
    const jNoConfirm = (await resNoConfirm.json()) as {error: {code: string}}
    expect(jNoConfirm.error.code).toBe('tm/slug-exists')

    const resOver = await handleImportRequest(post(new Uint8Array(pkgZip), '?conflictPolicy=overwrite&overwriteConfirmed=true'), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resOver.status).toBe(200)
    expect(((await resOver.json()) as {value: {slug: string}}).value.slug).toBe('zip-src')

    const resTooHeader = await handleImportRequest(post(new Uint8Array(pkgZip), '', {'content-length': String(LIMITS.maxZipBytes + 10)}), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resTooHeader.status).toBe(413)
    expect(((await resTooHeader.json()) as {error: {code: string}}).error.code).toBe('tm/too-large')

    const resNaNHeader = await handleImportRequest(post(new Uint8Array(pkgZip), '?conflictPolicy=rename', {'content-length': 'not-a-number'}), {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resNaNHeader.status).toBe(200)

    const fakeBytesReq = new Request(`${BASE_URL}${HOST_ROUTES.import}?conflictPolicy=rename`, {method: 'POST'})
    expect(fakeBytesReq.headers.get('content-length')).toBeNull()
    Object.defineProperty(fakeBytesReq, 'arrayBuffer', {value: () => Promise.resolve({byteLength: LIMITS.maxZipBytes + 1})})
    const resFakeBig = await handleImportRequest(fakeBytesReq, {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resFakeBig.status).toBe(413)

    const fakeOkSizeBadZip = new Request(`${BASE_URL}${HOST_ROUTES.import}`, {method: 'POST'})
    Object.defineProperty(fakeOkSizeBadZip, 'arrayBuffer', {value: () => Promise.resolve(enc('not a zip at all').buffer as ArrayBuffer)})
    const resBadZip = await handleImportRequest(fakeOkSizeBadZip, {store: dstStore, rootDir: dstStore.getRootDir()})
    expect(resBadZip.status).toBe(400)
    expect(((await resBadZip.json()) as {error: {code: string}}).error.code).toBe('tm/invalid-spec')

    await srcStore.saveInvocation(sampleInv('arch-inv-1', 'zip-src', '0.1.0'))
    const realArchiveZip = await getExportZip(srcStore, 'zip-src', 'archive', false)
    const archDst = await makeStore()

    const resRestoreFalse = await handleImportRequest(post(realArchiveZip, '?restoreArchive=false'), {store: archDst, rootDir: archDst.getRootDir()})
    expect(resRestoreFalse.status).toBe(200)
    expect((await archDst.listInvocationsFromDisk({tmSlug: 'zip-src'})).length).toBe(0)

    const resRestoreTrue = await handleImportRequest(post(realArchiveZip, '?restoreArchive=true&overwriteConfirmed=false'), {store: archDst, rootDir: archDst.getRootDir(), now: () => 55555})
    expect(resRestoreTrue.status).toBe(200)
    const restoredSlug = ((await resRestoreTrue.json()) as {value: {slug: string}}).value.slug
    expect(restoredSlug).toBe('zip-src-2')
    const restoredInvs = await archDst.listInvocationsFromDisk({tmSlug: restoredSlug})
    expect(restoredInvs.length).toBeGreaterThan(0)
    expect(restoredInvs.at(0)?.updatedAt).toBe(55555)

    const brokenStore = {
      getContext: () => {
        throw new Error('ctx failed')
      },
    } as unknown as TeammateStore
    const res500 = await handleImportRequest(post(realArchiveZip), {store: brokenStore, rootDir: '/tmp/x'})
    expect(res500.status).toBe(500)
    expect(((await res500.json()) as {error: {code: string}}).error.code).toBe('tm/io-error')
  })

  test('handleExportRequest serves GET zip with headers, HEAD without building bytes, and error statuses', async () => {
    const store = await makeStore()
    await store.createQuick({title: 'Export Target', summary: 'Summary'})
    const slug = store.listTeammateSummariesCached().at(0)?.slug ?? ''

    const getRes = await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=${slug}`), {store})
    expect(getRes.status).toBe(200)
    expect(getRes.headers.get('content-type')).toBe('application/zip')
    expect(getRes.headers.get('cache-control')).toBe('no-store')
    expect(getRes.headers.get('content-disposition')).toContain(`${slug}-package.zip`)
    const parsedPkg = await parseZipBundle(new Uint8Array(await getRes.arrayBuffer()))
    expect(parsedPkg.slug).toBe(slug)
    expect(parsedPkg.manifestPresent).toBe(false)

    const archRes = await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=${slug}&mode=archive&includeResources=true`), {store})
    expect(archRes.status).toBe(200)
    expect(archRes.headers.get('content-disposition')).toContain(`${slug}-archive.zip`)
    expect((await parseZipBundle(new Uint8Array(await archRes.arrayBuffer()))).manifestPresent).toBe(true)

    const spy = spyOn(store, 'getActiveTree')
    try {
      const headRes = await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=${slug}&mode=archive`, {method: 'HEAD'}), {store})
      expect(headRes.status).toBe(200)
      expect(headRes.body).toBeNull()
      expect(headRes.headers.get('content-type')).toBe('application/zip')
      expect(headRes.headers.get('content-disposition')).toContain(`${slug}-archive.zip`)
      expect(spy.mock.calls.length).toBe(0)
    } finally {
      spy.mockRestore()
    }

    expect((await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}`), {store})).status).toBe(400)
    expect((await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=Bad`), {store})).status).toBe(400)
    expect((await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=missing-slug`), {store})).status).toBe(404)

    const errStore = {getActiveTree: () => Promise.reject(new Error('io error'))} as unknown as TeammateStore
    const resErr = await handleExportRequest(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=alpha-1`), {store: errStore})
    expect(resErr.status).toBe(500)
  })

  test('handleEventsRequest streams SSE headers and ready frame and closes on cancel and abort', async () => {
    const hub = makeHub()
    const ac1 = new AbortController()
    const res1 = handleEventsRequest(new Request(`${BASE_URL}${HOST_ROUTES.events}`, {signal: ac1.signal}), {sseHub: hub})
    expect(res1.status).toBe(200)
    expect(res1.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(res1.headers.get('cache-control')).toBe('no-store')
    expect(hub.size).toBe(1)
    const stream1 = res1.body
    if (stream1 === null) throw new Error('Expected SSE body stream')
    const reader1 = stream1.getReader()
    const first = await reader1.read()
    expect(first.done).toBe(false)
    expect(new TextDecoder().decode(first.value)).toContain('ready')
    await reader1.cancel()
    expect(hub.size).toBe(0)

    const ac2 = new AbortController()
    const res2 = handleEventsRequest(new Request(`${BASE_URL}${HOST_ROUTES.events}`, {signal: ac2.signal}), {sseHub: hub})
    expect(hub.size).toBe(1)
    ac2.abort()
    expect(hub.size).toBe(0)
    const stream2 = res2.body
    if (stream2 !== null) await stream2.cancel()
  })

  test('handleAssetRequest serves MIME/CSP/nosniff headers, HEAD, and 400/404/500 branches', async () => {
    const store = await makeStore()
    const tree: CapabilityTree = {'TEAMMATE.md': enc(pkgTm('asset-http')), 'avatar.svg': enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'resources/pic.png': new Uint8Array([10, 20, 30])}
    await importCapabilityTree(store, {slug: 'asset-http', tree, conflictPolicy: 'rename'})
    const url = (q: string): string => `${BASE_URL}${HOST_ROUTES.asset}${q}`

    const svgRes = await handleAssetRequest(new Request(url('?slug=asset-http&path=avatar.svg')), {store})
    expect(svgRes.status).toBe(200)
    expect(svgRes.headers.get('content-type')).toBe('image/svg+xml')
    expect(svgRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(svgRes.headers.get('cache-control')).toBe('no-cache')
    expect(svgRes.headers.get('content-security-policy')).toBe("script-src 'none'")
    expect(await svgRes.text()).toContain('<svg')

    const pngRes = await handleAssetRequest(new Request(url('?slug=asset-http&path=resources/pic.png&version=')), {store})
    expect(pngRes.status).toBe(200)
    expect(pngRes.headers.get('content-type')).toBe('image/png')
    expect(pngRes.headers.get('content-security-policy')).toBeNull()
    expect(new Uint8Array(await pngRes.arrayBuffer())).toEqual(new Uint8Array([10, 20, 30]))

    const snapRes = await handleAssetRequest(new Request(url('?slug=asset-http&path=avatar.svg&version=0.1.0')), {store})
    expect(snapRes.status).toBe(200)
    if (snapRes.body !== null) await snapRes.body.cancel()

    const headRes = await handleAssetRequest(new Request(url('?slug=asset-http&path=avatar.svg'), {method: 'HEAD'}), {store})
    expect(headRes.status).toBe(200)
    expect(headRes.body).toBeNull()
    expect(headRes.headers.get('content-type')).toBe('image/svg+xml')

    expect((await handleAssetRequest(new Request(url('?path=avatar.svg')), {store})).status).toBe(400)
    expect((await handleAssetRequest(new Request(url('?slug=asset-http')), {store})).status).toBe(400)
    expect((await handleAssetRequest(new Request(url('?slug=asset-http&path=..%2Fsecret.png')), {store})).status).toBe(400)
    expect((await handleAssetRequest(new Request(url('?slug=asset-http&path=TEAMMATE.md')), {store})).status).toBe(400)
    expect((await handleAssetRequest(new Request(url('?slug=asset-http&path=resources/missing.png')), {store})).status).toBe(404)
    expect((await handleAssetRequest(new Request(url('?slug=asset-http&path=avatar.svg&version=bad')), {store})).status).toBe(400)

    const errStore = {
      getContext: () => {
        throw new Error('ctx err')
      },
    } as unknown as TeammateStore
    const resErr = await handleAssetRequest(new Request(url('?slug=asset-http&path=avatar.svg')), {store: errStore})
    expect(resErr.status).toBe(500)
  })

  test('registerFetchRoutes registers all 4 HOST_ROUTES with methods and disposes sync and async disposers', async () => {
    const store = await makeStore()
    await store.createQuick({title: 'Routes Member', summary: 'Summary'})
    const slug = store.listTeammateSummariesCached().at(0)?.slug ?? ''
    const zipBytes = await getExportZip(store, slug, 'package', false)
    const hub = makeHub()
    const deps = {store, rootDir: store.getRootDir(), sseHub: hub, now: () => 123}

    const registered: FetchRouteRegistration[] = []
    const syncDisposed: number[] = []
    const asyncDisposed: number[] = []
    const connectionFetch = {
      register: (route: FetchRouteRegistration): (() => void | Promise<void>) => {
        const index = registered.length
        registered.push(route)
        if (index % 2 === 0)
          return () => {
            syncDisposed.push(index)
          }
        return async () => {
          await Promise.resolve()
          asyncDisposed.push(index)
        }
      },
    }

    const dispose = registerFetchRoutes(connectionFetch, deps)
    expect(registered).toHaveLength(4)
    expect(registered.map(r => r.path)).toEqual([HOST_ROUTES.import, HOST_ROUTES.export, HOST_ROUTES.events, HOST_ROUTES.asset])
    expect(registered.at(0)?.methods).toEqual(['POST'])
    expect(registered.at(1)?.methods).toEqual(['GET', 'HEAD'])
    expect(registered.at(2)?.methods).toEqual(['GET'])
    expect(registered.at(3)?.methods).toEqual(['GET', 'HEAD'])
    for (const r of registered) expect(r.requestBody).toBe('buffered')

    const importRes = await registered.at(0)?.fetch(new Request(`${BASE_URL}${HOST_ROUTES.import}`, {method: 'POST', body: new Uint8Array(zipBytes)}))
    expect(importRes?.status).toBe(200)
    const exportRes = await registered.at(1)?.fetch(new Request(`${BASE_URL}${HOST_ROUTES.export}?slug=${slug}`))
    expect(exportRes?.status).toBe(200)
    const eventsRes = await registered.at(2)?.fetch(new Request(`${BASE_URL}${HOST_ROUTES.events}`))
    expect(eventsRes?.status).toBe(200)
    if (eventsRes !== undefined && eventsRes.body !== null) await eventsRes.body.cancel()
    const assetRes = await registered.at(3)?.fetch(new Request(`${BASE_URL}${HOST_ROUTES.asset}?slug=${slug}&path=TEAMMATE.md`))
    expect(assetRes?.status).toBe(400)

    expect(syncDisposed).toEqual([])
    await dispose()
    expect(syncDisposed).toEqual([0, 2])
    expect(asyncDisposed).toEqual([1, 3])
  })
})
