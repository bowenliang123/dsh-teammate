import {afterEach, describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {createRpcHandler, type PeerLike, type RpcEnvelope} from '../../src/host/rpc'
import {RPC_ENDPOINTS, type TeamMateApi} from '../../src/shared/api'
import type {HomeData} from '../../src/shared/types'

const ownerPeer: PeerLike = {principal: {kind: 'owner'}}
const otherPeer: PeerLike = {principal: {kind: 'guest'}}

interface FakeHarness {
  api: TeamMateApi
  calls: Array<{method: string; args: unknown[]}>
  results: Map<string, unknown>
  errors: Map<string, unknown>
}

const makeFakeApi = (): FakeHarness => {
  const calls: Array<{method: string; args: unknown[]}> = []
  const results = new Map<string, unknown>()
  const errors = new Map<string, unknown>()
  const invoke = <T>(name: string, args: unknown[]): Promise<T> => {
    calls.push({method: name, args})
    if (errors.has(name)) return Promise.reject(errors.get(name))
    return Promise.resolve(results.get(name) as T)
  }
  for (const key of Object.keys(RPC_ENDPOINTS)) {
    results.set(key, {marker: key})
  }
  const api: TeamMateApi = {
    getOverview: () => invoke('getOverview', []),
    getMember: req => invoke('getMember', [req]),
    createQuick: req => invoke('createQuick', [req]),
    duplicateMember: req => invoke('duplicateMember', [req]),
    deleteMember: req => invoke('deleteMember', [req]),
    restoreMember: req => invoke('restoreMember', [req]),
    listDrafts: req => invoke('listDrafts', [req]),
    getDraft: req => invoke('getDraft', [req]),
    acceptDraft: req => invoke('acceptDraft', [req]),
    discardDraft: req => invoke('discardDraft', [req]),
    diffVersion: req => invoke('diffVersion', [req]),
    rollbackVersion: req => invoke('rollbackVersion', [req]),
    listTasks: req => invoke('listTasks', [req]),
    rateTask: req => invoke('rateTask', [req]),
    getSessionBindings: () => invoke('getSessionBindings', []),
    registerSession: req => invoke('registerSession', [req]),
    getWorkbench: req => invoke('getWorkbench', [req]),
    readTranscript: req => invoke('readTranscript', [req]),
    getSessionMode: req => invoke('getSessionMode', [req]),
    setSessionMode: req => invoke('setSessionMode', [req]),
    importFromHostFolder: req => invoke('importFromHostFolder', [req]),
    exportToHostFolder: req => invoke('exportToHostFolder', [req]),
  }
  return {api, calls, results, errors}
}

interface EndpointCase {
  key: keyof TeamMateApi
  method: string
  minimal: Record<string, unknown>
  minimalArgs: unknown[]
  full: Record<string, unknown>
  fullArgs: unknown[]
}

const CASES: EndpointCase[] = [
  {key: 'getOverview', method: 'getOverview', minimal: {}, minimalArgs: [], full: {}, fullArgs: []},
  {key: 'getMember', method: 'getMember', minimal: {slug: 'alpha'}, minimalArgs: [{slug: 'alpha'}], full: {slug: 'beta-2'}, fullArgs: [{slug: 'beta-2'}]},
  {
    key: 'createQuick',
    method: 'createQuick',
    minimal: {title: 'Alpha', summary: ''},
    minimalArgs: [{title: 'Alpha', summary: ''}],
    full: {title: 'Alpha', summary: 'Sum', hue: 'celadon', model: 'p/m', reasoningEffort: 'high'},
    fullArgs: [{title: 'Alpha', summary: 'Sum', hue: 'celadon', model: 'p/m', reasoningEffort: 'high'}],
  },
  {key: 'duplicateMember', method: 'duplicateMember', minimal: {slug: 'alpha'}, minimalArgs: [{slug: 'alpha'}], full: {slug: 'beta'}, fullArgs: [{slug: 'beta'}]},
  {key: 'deleteMember', method: 'deleteMember', minimal: {slug: 'alpha'}, minimalArgs: [{slug: 'alpha'}], full: {slug: 'beta'}, fullArgs: [{slug: 'beta'}]},
  {key: 'restoreMember', method: 'restoreMember', minimal: {slug: 'alpha'}, minimalArgs: [{slug: 'alpha'}], full: {slug: 'beta'}, fullArgs: [{slug: 'beta'}]},
  {key: 'listDrafts', method: 'listDrafts', minimal: {}, minimalArgs: [{}], full: {tmSlug: 'alpha'}, fullArgs: [{tmSlug: 'alpha'}]},
  {key: 'getDraft', method: 'getDraft', minimal: {draftId: 'd1'}, minimalArgs: [{draftId: 'd1'}], full: {draftId: 'd2'}, fullArgs: [{draftId: 'd2'}]},
  {
    key: 'acceptDraft',
    method: 'acceptDraft',
    minimal: {draftId: 'd1'},
    minimalArgs: [{draftId: 'd1'}],
    full: {draftId: 'd1', changeKeys: ['k1', 'k2'], newVersion: '0.2.0', note: 'ship'},
    fullArgs: [{draftId: 'd1', changeKeys: ['k1', 'k2'], newVersion: '0.2.0', note: 'ship'}],
  },
  {key: 'discardDraft', method: 'discardDraft', minimal: {draftId: 'd1'}, minimalArgs: [{draftId: 'd1'}], full: {draftId: 'd2'}, fullArgs: [{draftId: 'd2'}]},
  {
    key: 'diffVersion',
    method: 'diffVersion',
    minimal: {tmSlug: 'alpha', fromVersion: '0.1.0'},
    minimalArgs: [{tmSlug: 'alpha', fromVersion: '0.1.0'}],
    full: {tmSlug: 'beta', fromVersion: '1.0.0'},
    fullArgs: [{tmSlug: 'beta', fromVersion: '1.0.0'}],
  },
  {
    key: 'rollbackVersion',
    method: 'rollbackVersion',
    minimal: {tmSlug: 'alpha', version: '0.1.0'},
    minimalArgs: [{tmSlug: 'alpha', version: '0.1.0'}],
    full: {tmSlug: 'alpha', version: '0.2.0', note: 'back'},
    fullArgs: [{tmSlug: 'alpha', version: '0.2.0', note: 'back'}],
  },
  {
    key: 'listTasks',
    method: 'listTasks',
    minimal: {},
    minimalArgs: [{}],
    full: {tmSlug: 'alpha', version: '0.1.0', limit: 25, beforeStartedAt: 12345, beforeId: 'inv-b'},
    fullArgs: [{tmSlug: 'alpha', version: '0.1.0', limit: 25, beforeStartedAt: 12345, beforeId: 'inv-b'}],
  },
  {
    key: 'rateTask',
    method: 'rateTask',
    minimal: {invocationId: 'inv1', score: 8},
    minimalArgs: [{invocationId: 'inv1', score: 8}],
    full: {invocationId: 'inv1', score: 1, comment: 'ok'},
    fullArgs: [{invocationId: 'inv1', score: 1, comment: 'ok'}],
  },
  {key: 'getSessionBindings', method: 'getSessionBindings', minimal: {}, minimalArgs: [], full: {}, fullArgs: []},
  {
    key: 'registerSession',
    method: 'registerSession',
    minimal: {sessionId: 's1', tmSlug: 'alpha', kind: 'training', title: 'Train'},
    minimalArgs: [{sessionId: 's1', tmSlug: 'alpha', kind: 'training', title: 'Train'}],
    full: {sessionId: 's2', tmSlug: 'alpha', kind: 'chat', purpose: 'train', title: 'Chat', activeDraftId: 'd1'},
    fullArgs: [{sessionId: 's2', tmSlug: 'alpha', kind: 'chat', purpose: 'train', title: 'Chat', activeDraftId: 'd1'}],
  },
  {key: 'getWorkbench', method: 'getWorkbench', minimal: {sessionId: 's1'}, minimalArgs: [{sessionId: 's1'}], full: {sessionId: 's2'}, fullArgs: [{sessionId: 's2'}]},
  {
    key: 'readTranscript',
    method: 'readTranscript',
    minimal: {sessionId: 's1'},
    minimalArgs: [{sessionId: 's1'}],
    full: {sessionId: 's1', beforeItemIndex: 10, sinceItemIndex: 2, limit: 50},
    fullArgs: [{sessionId: 's1', beforeItemIndex: 10, sinceItemIndex: 2, limit: 50}],
  },
  {key: 'getSessionMode', method: 'getSessionMode', minimal: {sessionId: 's1'}, minimalArgs: [{sessionId: 's1'}], full: {sessionId: 's2'}, fullArgs: [{sessionId: 's2'}]},
  {
    key: 'setSessionMode',
    method: 'setSessionMode',
    minimal: {sessionId: 's1', mode: 'auto'},
    minimalArgs: [{sessionId: 's1', mode: 'auto'}],
    full: {sessionId: 's1', mode: 'off'},
    fullArgs: [{sessionId: 's1', mode: 'off'}],
  },
  {
    key: 'importFromHostFolder',
    method: 'importFromHostFolder',
    minimal: {path: '/tmp/in'},
    minimalArgs: [{path: '/tmp/in'}],
    full: {path: '/tmp/in', conflictPolicy: 'overwrite', overwriteConfirmed: true},
    fullArgs: [{path: '/tmp/in', conflictPolicy: 'overwrite', overwriteConfirmed: true}],
  },
  {
    key: 'exportToHostFolder',
    method: 'exportToHostFolder',
    minimal: {slug: 'alpha', targetDir: '/tmp/out'},
    minimalArgs: [{slug: 'alpha', targetDir: '/tmp/out'}],
    full: {slug: 'alpha', targetDir: '/tmp/out', mode: 'archive', includeResources: false, overwriteConfirmed: true},
    fullArgs: [{slug: 'alpha', targetDir: '/tmp/out', mode: 'archive', includeResources: false, overwriteConfirmed: true}],
  },
]

describe('rpc', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    for (const c of cleanups.splice(0)) c()
  })

  test('fixture table covers every RPC_ENDPOINTS key and endpoint string', () => {
    expect(CASES).toHaveLength(22)
    expect(new Set(CASES.map(c => c.key)).size).toBe(22)
    for (const c of CASES) {
      expect(RPC_ENDPOINTS[c.key]).toBeDefined()
      expect(c.method).toBe(c.key)
    }
  })

  test('all 22 endpoints dispatch minimal and full payloads to matching store methods with validated args', async () => {
    for (const c of CASES) {
      const h = makeFakeApi()
      const modeIds: string[] = []
      const handler = createRpcHandler(h.api, {
        onModeChanged: id => {
          modeIds.push(id)
        },
      })
      const endpoint = RPC_ENDPOINTS[c.key]
      const r1 = await handler(endpoint, c.minimal, new AbortController().signal, ownerPeer)
      expect(r1).toEqual({ok: true, value: {marker: c.method}})
      expect(h.calls).toEqual([{method: c.method, args: c.minimalArgs}])
      h.calls.length = 0
      const r2 = await handler(endpoint, c.full, new AbortController().signal, ownerPeer)
      expect(r2).toEqual({ok: true, value: {marker: c.method}})
      expect(h.calls).toEqual([{method: c.method, args: c.fullArgs}])
      if (c.key === 'setSessionMode') {
        expect(modeIds).toEqual(['s1', 's1'])
      } else {
        expect(modeIds).toEqual([])
      }
    }
  })

  test('rejects extra unknown keys and non-object payloads on every endpoint before touching store', async () => {
    for (const c of CASES) {
      const h = makeFakeApi()
      const handler = createRpcHandler(h.api, {
        onModeChanged: () => {
          throw new Error('should not run')
        },
      })
      const ep = RPC_ENDPOINTS[c.key]
      for (const bad of [{...c.minimal, unexpectedKey: 1}, null, undefined, 42, 'str', [1]]) {
        const r = await handler(ep, bad, new AbortController().signal, ownerPeer)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.code).toBe('tm/invalid-request')
      }
      expect(h.calls).toEqual([])
    }
  })

  test('rejects invalid field types, formats, enums, and bounds per endpoint', async () => {
    const invalidByKey: Partial<Record<keyof TeamMateApi, unknown[]>> = {
      getMember: [{slug: 123}, {slug: 'Bad Slug!'}, {}],
      createQuick: [{title: ''}, {title: 'A'}, {title: 'A', summary: 5}, {title: 'A', summary: 'x'.repeat(4001)}, {title: 'A', summary: '', hue: 1}],
      duplicateMember: [{slug: 'a b'}],
      deleteMember: [{slug: ''}],
      restoreMember: [{slug: 7}],
      listDrafts: [{tmSlug: 'Bad!'}, {tmSlug: 1}],
      getDraft: [{draftId: ''}],
      acceptDraft: [
        {draftId: 'd1', changeKeys: 'k'},
        {draftId: 'd1', changeKeys: [2]},
        {draftId: 'd1', note: 3},
      ],
      discardDraft: [{draftId: null}],
      diffVersion: [{tmSlug: 'ok-slug', fromVersion: ''}],
      rollbackVersion: [{tmSlug: 'alpha', version: 12}],
      listTasks: [{limit: 0}, {limit: 101}, {limit: '5'}, {beforeStartedAt: -1}, {version: 3}, {beforeId: 12}],
      rateTask: [
        {invocationId: 'i', score: 0},
        {invocationId: 'i', score: 11},
        {invocationId: 'i', score: 10.5},
        {invocationId: 'i', score: '5'},
        {invocationId: 'i', score: 5, comment: 'x'.repeat(501)},
      ],
      registerSession: [
        {sessionId: 's', tmSlug: '', kind: 'training', title: 'T'},
        {sessionId: 's', tmSlug: '', kind: 'training', purpose: 'train', title: 'T'},
        {sessionId: 's', tmSlug: '', kind: 'chat', purpose: 'create', title: 'T'},
        {sessionId: 's', tmSlug: 'Bad Slug', kind: 'training', purpose: 'create', title: 'T'},
        {sessionId: 's', tmSlug: 'ok-slug', kind: 'other', title: 'T'},
        {sessionId: 's', tmSlug: 'ok-slug', kind: 'training', purpose: 'other', title: 'T'},
        {sessionId: 's', tmSlug: 'ok-slug', kind: 'training', title: ''},
        {sessionId: '', tmSlug: 'ok-slug', kind: 'training', title: 'T'},
      ],
      getWorkbench: [{sessionId: 1}],
      readTranscript: [
        {sessionId: 's', limit: 0},
        {sessionId: 's', limit: 201},
        {sessionId: 's', beforeItemIndex: -1},
        {sessionId: 's', sinceItemIndex: -5},
      ],
      getSessionMode: [{sessionId: ''}],
      setSessionMode: [{sessionId: 's', mode: ''}, {sessionId: 's'}],
      importFromHostFolder: [{path: ''}, {path: '/p', conflictPolicy: 'merge'}, {path: '/p', overwriteConfirmed: 'yes'}],
      exportToHostFolder: [
        {slug: 'Bad', targetDir: '/t'},
        {slug: 'ok', targetDir: ''},
        {slug: 'ok', targetDir: '/t', mode: 'zip'},
        {slug: 'ok', targetDir: '/t', includeResources: 1},
      ],
      getOverview: [{extra: true}],
      getSessionBindings: [{extra: true}],
    }
    for (const c of CASES) {
      const badList = invalidByKey[c.key] ?? []
      expect(badList.length).toBeGreaterThan(0)
      const h = makeFakeApi()
      const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
      for (const payload of badList) {
        const r = await handler(RPC_ENDPOINTS[c.key], payload, new AbortController().signal, ownerPeer)
        expect(r.ok).toBe(false)
        if (!r.ok) expect(r.error.code).toBe('tm/invalid-request')
      }
      expect(h.calls).toEqual([])
    }
  })

  test('registerSession allows empty tmSlug for training create purpose', async () => {
    const h = makeFakeApi()
    const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
    const payload = {sessionId: 's1', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create flow'}
    const r = await handler(RPC_ENDPOINTS.registerSession, payload, new AbortController().signal, ownerPeer)
    expect(r.ok).toBe(true)
    expect(h.calls).toEqual([{method: 'registerSession', args: [payload]}])
  })

  test('non-owner peer returns tm/forbidden-peer before cancelled check or dispatch', async () => {
    const h = makeFakeApi()
    const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
    const ac = new AbortController()
    ac.abort()
    const r = await handler(RPC_ENDPOINTS.getOverview, {}, ac.signal, otherPeer)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('tm/forbidden-peer')
      expect(typeof r.error.message).toBe('string')
      expect(r.error.details).toEqual({})
    }
    const r2 = await handler('unknown/ep', {}, new AbortController().signal, otherPeer)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error.code).toBe('tm/forbidden-peer')
    expect(h.calls).toEqual([])
  })

  test('aborted owner signal returns gateway/cancelled without dispatch', async () => {
    const h = makeFakeApi()
    const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
    const ac = new AbortController()
    ac.abort()
    const r = await handler(RPC_ENDPOINTS.getOverview, {}, ac.signal, ownerPeer)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('gateway/cancelled')
      expect(typeof r.error.message).toBe('string')
      expect(r.error.details).toEqual({})
    }
    expect(h.calls).toEqual([])
  })

  test('unknown endpoint returns tm/invalid-request and never throws', async () => {
    const h = makeFakeApi()
    const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
    const r = await handler('bogus/endpoint', {}, new AbortController().signal, ownerPeer)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error.code).toBe('tm/invalid-request')
      expect(r.error.message).toContain('bogus/endpoint')
      expect(r.error.details).toEqual({})
    }
    expect(h.calls).toEqual([])
  })

  test('StoreError preserves code and message, Error maps to tm/io-error, non-Error maps to fallback', async () => {
    const cases: Array<{thrown: unknown; code: string; message: string}> = [
      {thrown: new StoreError('tm/not-found', 'Missing member'), code: 'tm/not-found', message: 'Missing member'},
      {thrown: new Error('disk full'), code: 'tm/io-error', message: 'disk full'},
      {thrown: 'plain string failure', code: 'tm/io-error', message: 'Request failed'},
      {thrown: {weird: true}, code: 'tm/io-error', message: 'Request failed'},
      {thrown: null, code: 'tm/io-error', message: 'Request failed'},
    ]
    for (const c of cases) {
      const h = makeFakeApi()
      h.errors.set('getMember', c.thrown)
      const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
      const r = await handler(RPC_ENDPOINTS.getMember, {slug: 'alpha'}, new AbortController().signal, ownerPeer)
      expect(r).toEqual({ok: false, error: {code: c.code, message: c.message, details: {}}})
    }
  })

  test('sessionMode/set calls onModeChanged only on store success and multiple handlers keep separate extras', async () => {
    const h1 = makeFakeApi()
    const h2 = makeFakeApi()
    const ids1: string[] = []
    const ids2: string[] = []
    const handler1 = createRpcHandler(h1.api, {
      onModeChanged: id => {
        ids1.push(id)
      },
    })
    const handler2 = createRpcHandler(h2.api, {
      onModeChanged: id => {
        ids2.push(id)
      },
    })
    const r1 = await handler1(RPC_ENDPOINTS.setSessionMode, {sessionId: 's-a', mode: 'auto'}, new AbortController().signal, ownerPeer)
    expect(r1.ok).toBe(true)
    expect(ids1).toEqual(['s-a'])
    expect(ids2).toEqual([])
    h2.errors.set('setSessionMode', new StoreError('tm/mode-locked', 'Locked'))
    const r2 = await handler2(RPC_ENDPOINTS.setSessionMode, {sessionId: 's-b', mode: 'off'}, new AbortController().signal, ownerPeer)
    expect(r2).toEqual({ok: false, error: {code: 'tm/mode-locked', message: 'Locked', details: {}}})
    expect(ids2).toEqual([])
    const r3 = await handler1(RPC_ENDPOINTS.setSessionMode, {sessionId: 's-c', mode: 'off'}, new AbortController().signal, ownerPeer)
    expect(r3.ok).toBe(true)
    expect(ids1).toEqual(['s-a', 's-c'])
    expect(ids2).toEqual([])
  })

  test('envelope types and HomeData fake marker typecheck', async () => {
    const h = makeFakeApi()
    const home = {teammates: [], stats: {}, recentDrafts: [], topTasks: [], boardRows: []} as unknown as HomeData
    h.results.set('getOverview', home)
    const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
    const env: RpcEnvelope = await handler(RPC_ENDPOINTS.getOverview, {}, new AbortController().signal, ownerPeer)
    expect(env).toEqual({ok: true, value: home})
  })
})

test('rateTask accepts decimal scores from 1 to 10', async () => {
  const h = makeFakeApi()
  const handler = createRpcHandler(h.api, {onModeChanged: () => {}})
  const r = await handler(RPC_ENDPOINTS.rateTask, {invocationId: 'i', score: 8.5}, new AbortController().signal, ownerPeer)
  expect(r.ok).toBe(true)
  expect(h.calls.at(-1)).toEqual({method: 'rateTask', args: [{invocationId: 'i', score: 8.5}]})
})
