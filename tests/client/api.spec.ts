import {mock, spyOn} from 'bun:test'
import {afterEach, describe, expect, test} from 'vitest'
import {ApiError, createApi, parseRpcEnvelope} from '../../src/client/api'
import {RPC_ENDPOINTS, type TeamMateApi} from '../../src/shared/api'
import {CLIENT_ROUTES, RPC_CHANNEL} from '../../src/shared/constants'

interface CapturedCall {
  channel: string
  endpoint: string
  payload: unknown
  signal: AbortSignal | undefined
}

function makeRpc(result: unknown) {
  const calls: CapturedCall[] = []
  const callRpc = mock(async (channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown> => {
    calls.push({channel, endpoint, payload, signal})
    if (typeof result === 'function') return (result as () => Promise<unknown>)()
    return result
  })
  return {callRpc, calls}
}

const sampleArgs: {[K in keyof TeamMateApi]: Parameters<TeamMateApi[K]> extends [] ? Record<string, never> : Parameters<TeamMateApi[K]>[0]} = {
  getOverview: {},
  getMember: {slug: 'alpha'},
  createQuick: {title: 'T', summary: 'S', hue: 'mist'},
  duplicateMember: {slug: 'alpha'},
  deleteMember: {slug: 'alpha'},
  restoreMember: {slug: 'alpha'},
  listDrafts: {tmSlug: 'alpha'},
  getDraft: {draftId: 'd1'},
  acceptDraft: {draftId: 'd1', changeKeys: ['k1'], newVersion: '0.2.0', note: 'ok'},
  discardDraft: {draftId: 'd1'},
  diffVersion: {tmSlug: 'alpha', fromVersion: '0.1.0'},
  rollbackVersion: {tmSlug: 'alpha', version: '0.1.0', note: 'back'},
  listTasks: {tmSlug: 'alpha', limit: 10},
  rateTask: {invocationId: 'i1', score: 5, comment: 'nice'},
  getSessionBindings: {},
  registerSession: {sessionId: 's1', tmSlug: 'alpha', kind: 'training', title: 'Train'},
  getWorkbench: {sessionId: 's1'},
  readTranscript: {sessionId: 's1', limit: 20},
  getSessionMode: {sessionId: 's1'},
  setSessionMode: {sessionId: 's1', mode: 'auto'},
  importFromHostFolder: {path: 'C:/tmp/tm', conflictPolicy: 'rename'},
  exportToHostFolder: {slug: 'alpha', targetDir: 'C:/tmp/out', mode: 'package'},
}

const sampleValues: {[K in keyof TeamMateApi]: Awaited<ReturnType<TeamMateApi[K]>>} = {
  getOverview: {
    teammates: [],
    stats: {teammateCount: 0, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
    recentDrafts: [],
    topTasks: [],
    boardRows: [],
  },
  getMember: {packagePath: '/p'} as Awaited<ReturnType<TeamMateApi['getMember']>>,
  createQuick: {slug: 'alpha', version: '0.1.0'},
  duplicateMember: {slug: 'alpha-2', version: '0.1.0'},
  deleteMember: {deleted: true},
  restoreMember: {slug: 'alpha', version: '0.1.1'},
  listDrafts: {items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}},
  getDraft: {suggestedVersion: '0.1.1'} as Awaited<ReturnType<TeamMateApi['getDraft']>>,
  acceptDraft: {version: '0.2.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'alpha', slug: 'alpha'},
  discardDraft: {discarded: true, tmSlug: 'alpha'},
  diffVersion: {toVersion: '0.1.0', files: []},
  rollbackVersion: {version: '0.1.2'},
  listTasks: {items: [], total: 0, stats: {taskCount: 0, ratedCount: 0, avg: null, sparkScores: [], versions: []}},
  rateTask: {invocation: {id: 'i1', userScore: 5} as Awaited<ReturnType<TeamMateApi['rateTask']>>['invocation']},
  getSessionBindings: {bindings: []},
  registerSession: {binding: {sessionId: 's1'} as Awaited<ReturnType<TeamMateApi['registerSession']>>['binding']},
  getWorkbench: {binding: null, activeDraft: null, archived: false},
  readTranscript: {items: [], totalItems: 0, startItemIndex: 0, endItemIndex: 0, hasMoreBefore: false, running: false},
  getSessionMode: {mode: 'auto', locked: false, roleKind: 'normal'},
  setSessionMode: {mode: 'alpha', locked: true, roleKind: 'training'},
  importFromHostFolder: {slug: 'alpha', version: '0.1.0'},
  exportToHostFolder: {path: 'C:/tmp/out/alpha'},
}

const identity = (v: unknown): unknown => v

const jsonResponse = (body: unknown, init?: {ok?: boolean; status?: number}): Response => ({ok: init?.ok ?? true, status: init?.status ?? 200, json: async () => body}) as unknown as Response

afterEach(() => {
  mock.restore()
})

describe('ApiError', () => {
  test('carries code, message and name', () => {
    const err = new ApiError('tm/conflict', 'Conflict occurred')
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(ApiError)
    expect(err.code).toBe('tm/conflict')
    expect(err.message).toBe('Conflict occurred')
    expect(err.name).toBe('ApiError')
  })
})

describe('parseRpcEnvelope', () => {
  test('unwraps ok value via mapper', () => {
    const out = parseRpcEnvelope({ok: true, value: '42'}, v => Number(v) + 1)
    expect(out).toEqual({ok: true, value: 43})
  })
  test('rejects non-object and array and missing ok', () => {
    for (const raw of [null, undefined, 5, 'x', [], {value: 1}, {ok: 'yes', value: 1}]) {
      const out = parseRpcEnvelope(raw, identity)
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.error.message).toBe('Request failed')
    }
  })
  test('parses error envelope and malformed error fallbacks', () => {
    expect(parseRpcEnvelope({ok: false, error: {code: 'tm/bad', message: 'Bad input'}}, identity)).toEqual({ok: false, error: {code: 'tm/bad', message: 'Bad input'}})
    expect(parseRpcEnvelope({ok: false, error: null}, identity)).toEqual({ok: false, error: {code: 'tm/request-failed', message: 'Request failed'}})
    expect(parseRpcEnvelope({ok: false, error: 'oops'}, identity)).toEqual({ok: false, error: {code: 'tm/request-failed', message: 'Request failed'}})
    expect(parseRpcEnvelope({ok: false, error: {code: '', message: ''}}, identity)).toEqual({ok: false, error: {code: 'tm/request-failed', message: 'Request failed'}})
    expect(parseRpcEnvelope({ok: false, error: {code: 7, message: 9}}, identity)).toEqual({ok: false, error: {code: 'tm/request-failed', message: 'Request failed'}})
    expect(parseRpcEnvelope({ok: false, error: {code: 'tm/x', message: 1}}, identity)).toEqual({ok: false, error: {code: 'tm/x', message: 'Request failed'}})
    expect(parseRpcEnvelope({ok: false, error: {code: 1, message: 'msg'}}, identity)).toEqual({ok: false, error: {code: 'tm/request-failed', message: 'msg'}})
  })
  test('catches mapper Error and non-Error throw', () => {
    const e1 = parseRpcEnvelope({ok: true, value: 1}, () => {
      throw new Error('mapper boom')
    })
    expect(e1).toEqual({ok: false, error: {code: 'tm/map-failed', message: 'mapper boom'}})
    const e2 = parseRpcEnvelope({ok: true, value: 1}, (): number => {
      throw 'string failure'
    })
    expect(e2).toEqual({ok: false, error: {code: 'tm/map-failed', message: 'Request failed'}})
  })
})

describe('createApi RPC wrappers', () => {
  test('all 22 methods call RPC_CHANNEL with RPC_ENDPOINTS, payload and return value', async () => {
    const keys = Object.keys(RPC_ENDPOINTS) as Array<keyof TeamMateApi>
    expect(keys).toHaveLength(22)
    for (const key of keys) {
      const expected = sampleValues[key]
      const {callRpc, calls} = makeRpc({ok: true, value: expected})
      const api = createApi(callRpc)
      const ac = new AbortController()
      const fn = api[key] as unknown as (...args: unknown[]) => Promise<unknown>
      const value = await fn(sampleArgs[key], ac.signal)
      expect(value).toBe(expected)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.channel).toBe(RPC_CHANNEL)
      expect(calls[0]?.endpoint).toBe(RPC_ENDPOINTS[key])
      expect(calls[0]?.payload).toEqual(sampleArgs[key])
      expect(calls[0]?.signal).toBeUndefined()
    }
  })
  test('methods forward payload and envelope errors throw ApiError', async () => {
    const {callRpc, calls} = makeRpc({ok: false, error: {code: 'tm/not-found', message: 'Missing teammate'}})
    const api = createApi(callRpc)
    const err = await api.getMember({slug: 'missing'}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('tm/not-found')
    expect((err as ApiError).message).toBe('Missing teammate')
    expect(calls[0]?.payload).toEqual({slug: 'missing'})
    expect(calls[0]?.signal).toBeUndefined()
  })
  test('malformed envelope throws ApiError with fallback code', async () => {
    const {callRpc} = makeRpc('not an envelope')
    const api = createApi(callRpc)
    const err = await api.getOverview().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('tm/invalid-envelope')
  })
  test('rejected callRpc promise propagates original error', async () => {
    const boom = new Error('transport down')
    const callRpc = async () => Promise.reject(boom)
    const api = createApi(callRpc)
    await expect(api.listTasks({})).rejects.toBe(boom)
  })
})

describe('importZipBytes', () => {
  test('POSTs zip bytes with query opts and returns parsed result', async () => {
    const seen: Array<{url: string; init: RequestInit | undefined}> = []
    const fakeFetch = mock(async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init})
      return jsonResponse({ok: true, value: {slug: 'imported', version: '1.2.3'}})
    })
    const {callRpc} = makeRpc({})
    const api = createApi(callRpc, fakeFetch)
    const out = await api.importZipBytes(new Uint8Array([80, 75, 3, 4]), {conflictPolicy: 'overwrite', overwriteConfirmed: true, restoreArchive: false})
    expect(out).toEqual({slug: 'imported', version: '1.2.3'})
    expect(seen).toHaveLength(1)
    expect(seen[0]?.url.startsWith(`${CLIENT_ROUTES.import}?`)).toBe(true)
    const qs = new URLSearchParams(seen[0]?.url.split('?')[1] ?? '')
    expect(qs.get('conflictPolicy')).toBe('overwrite')
    expect(qs.get('overwriteConfirmed')).toBe('true')
    expect(qs.get('restoreArchive')).toBe('false')
    expect(seen[0]?.init?.method).toBe('POST')
    expect((seen[0]?.init?.headers as Record<string, string>)['content-type']).toBe('application/zip')
  })
  test('omits undefined opts and empty query when opts absent or empty', async () => {
    const urls: string[] = []
    const fakeFetch = async (input: RequestInfo | URL) => {
      urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      return jsonResponse({ok: true, value: {slug: 's', version: '0.1.0'}})
    }
    const api = createApi(makeRpc({}).callRpc, fakeFetch)
    await api.importZipBytes(new Uint8Array([1]))
    await api.importZipBytes(new Uint8Array([1]), {})
    await api.importZipBytes(new Uint8Array([1]), {restoreArchive: true})
    expect(urls[0]).toBe(CLIENT_ROUTES.import)
    expect(urls[1]).toBe(CLIENT_ROUTES.import)
    expect(urls[2]).toBe(`${CLIENT_ROUTES.import}?restoreArchive=true`)
  })
  test('uses default globalThis.fetch wrapper when fetchImpl omitted', async () => {
    const spy = spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse({ok: true, value: {slug: 'def', version: '0.2.0'}}))
    try {
      const api = createApi(makeRpc({}).callRpc)
      const out = await api.importZipBytes(new Uint8Array([9]), undefined, new AbortController().signal)
      expect(out).toEqual({slug: 'def', version: '0.2.0'})
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })
  test('throws ApiError on HTTP error with ok:false envelope', async () => {
    const fakeFetch = async () => jsonResponse({ok: false, error: {code: 'tm/conflict-slug', message: 'Slug exists'}}, {ok: false, status: 409})
    const api = createApi(makeRpc({}).callRpc, fakeFetch)
    const err = await api.importZipBytes(new Uint8Array([1]), {conflictPolicy: 'rename', overwriteConfirmed: false}).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('tm/conflict-slug')
    expect((err as ApiError).message).toBe('Slug exists')
  })
  test('throws ApiError on HTTP error with ok:true body', async () => {
    const fakeFetch = async () => jsonResponse({ok: true, value: {slug: 'x', version: '1'}}, {ok: false, status: 500})
    const api = createApi(makeRpc({}).callRpc, fakeFetch)
    const err = await api.importZipBytes(new Uint8Array([1])).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).code).toBe('tm/http-error')
    expect((err as ApiError).message).toBe('HTTP 500')
  })
  test('throws ApiError on ok:false body with HTTP 200', async () => {
    const fakeFetch = async () => jsonResponse({ok: false, error: {code: 'tm/bad-zip', message: 'Invalid zip'}})
    const api = createApi(makeRpc({}).callRpc, fakeFetch)
    await expect(api.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/bad-zip', message: 'Invalid zip'})
  })
  test('wraps network rejection into ApiError with Error and non-Error causes', async () => {
    const f1 = async () => Promise.reject(new Error('socket closed'))
    const api1 = createApi(makeRpc({}).callRpc, f1)
    await expect(api1.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/network', message: 'socket closed'})
    const f2 = async () => Promise.reject('offline')
    const api2 = createApi(makeRpc({}).callRpc, f2)
    await expect(api2.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/network', message: 'Request failed'})
  })
  test('wraps json parse failure for ok and non-ok responses', async () => {
    const okRes = {ok: true, status: 200, json: async () => Promise.reject(new Error('bad json'))} as unknown as Response
    const api1 = createApi(makeRpc({}).callRpc, async () => okRes)
    await expect(api1.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/invalid-response', message: 'bad json'})
    const badStatusRes = {ok: false, status: 502, json: async () => Promise.reject('html')} as unknown as Response
    const api2 = createApi(makeRpc({}).callRpc, async () => badStatusRes)
    await expect(api2.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/invalid-response', message: 'HTTP 502'})
    const nonErrRes = {ok: true, status: 200, json: async () => Promise.reject(123)} as unknown as Response
    const api3 = createApi(makeRpc({}).callRpc, async () => nonErrRes)
    await expect(api3.importZipBytes(new Uint8Array([1]))).rejects.toMatchObject({code: 'tm/invalid-response', message: 'Request failed'})
  })
})

describe('buildExportUrl and buildAssetUrl', () => {
  test('buildExportUrl encodes slug, mode and includeResources', () => {
    const api = createApi(makeRpc({}).callRpc)
    const u1 = api.buildExportUrl({slug: '研究员', mode: 'archive', includeResources: true})
    expect(u1.startsWith(`${CLIENT_ROUTES.export}?`)).toBe(true)
    const q1 = new URLSearchParams(u1.split('?')[1] ?? '')
    expect(q1.get('slug')).toBe('研究员')
    expect(q1.get('mode')).toBe('archive')
    expect(q1.get('includeResources')).toBe('true')
    const u2 = api.buildExportUrl({slug: 'alpha', mode: 'package', includeResources: false})
    const q2 = new URLSearchParams(u2.split('?')[1] ?? '')
    expect(q2.get('includeResources')).toBe('false')
    expect(q2.get('mode')).toBe('package')
  })
  test('buildAssetUrl encodes slug, path and optional version', () => {
    const api = createApi(makeRpc({}).callRpc)
    const u1 = api.buildAssetUrl({slug: 'alpha', path: 'resources/图标 logo.svg', version: '0.3.0'})
    expect(u1.startsWith(`${CLIENT_ROUTES.asset}?`)).toBe(true)
    const q1 = new URLSearchParams(u1.split('?')[1] ?? '')
    expect(q1.get('slug')).toBe('alpha')
    expect(q1.get('path')).toBe('resources/图标 logo.svg')
    expect(q1.get('version')).toBe('0.3.0')
    const u2 = api.buildAssetUrl({slug: 'alpha', path: 'avatar.svg'})
    const q2 = new URLSearchParams(u2.split('?')[1] ?? '')
    expect(q2.has('version')).toBe(false)
  })
})
