import {describe, expect, test, vi} from 'vitest'
import {createApi} from '../../src/client/api'
import {
  asRecord,
  buildFlowDeps,
  createLiveSessionsSource,
  createRpcCaller,
  ensureSessionsClient,
  getConnectionClient,
  getConversationClient,
  getSessionsClient,
  getUiWorkspaceClient,
  getWorkspacesClient,
} from '../../src/client/serviceGuards'

describe('serviceGuards', () => {
  test('asRecord accepts plain objects and rejects null arrays and primitives', () => {
    const obj = {a: 1}
    expect(asRecord(obj)).toBe(obj)
    expect(asRecord(null)).toBeNull()
    expect(asRecord(undefined)).toBeNull()
    expect(asRecord([1, 2])).toBeNull()
    expect(asRecord('x')).toBeNull()
    expect(asRecord(42)).toBeNull()
  })

  test('getConnectionClient narrows rpc.call presence', () => {
    const conn = {rpc: {call: vi.fn()}}
    expect(getConnectionClient(conn)).toBe(conn)
    expect(getConnectionClient(null)).toBeNull()
    expect(getConnectionClient({})).toBeNull()
    expect(getConnectionClient({rpc: null})).toBeNull()
    expect(getConnectionClient({rpc: {call: 'no'}})).toBeNull()
  })

  test('getSessionsClient and ensureSessionsClient handle valid and fallback services', async () => {
    const good = {create: vi.fn(() => Promise.resolve('s1')), retain: vi.fn()}
    expect(getSessionsClient(good)).toBe(good)
    expect(getSessionsClient(null)).toBeNull()
    expect(getSessionsClient({create: good.create})).toBeNull()
    expect(getSessionsClient({retain: good.retain})).toBeNull()
    expect(ensureSessionsClient(good)).toBe(good)
    const fallback = ensureSessionsClient(undefined)
    await expect(fallback.create()).rejects.toThrow('Sessions service unavailable')
    expect(() => fallback.retain('s', {source: 'controllerOperation'})).toThrow('Sessions service unavailable')
  })

  test('getUiWorkspaceClient requires openSession and listDirectory', () => {
    const ui = {openSession: vi.fn(), listDirectory: vi.fn()}
    expect(getUiWorkspaceClient(ui)).toBe(ui)
    expect(getUiWorkspaceClient(null)).toBeNull()
    expect(getUiWorkspaceClient({})).toBeNull()
    expect(getUiWorkspaceClient({openSession: ui.openSession})).toBeNull()
    expect(getUiWorkspaceClient({listDirectory: ui.listDirectory})).toBeNull()
  })

  test('getWorkspacesClient requires list.getSnapshot', () => {
    const ws = {list: {getSnapshot: () => ({items: []})}}
    expect(getWorkspacesClient(ws)).toBe(ws)
    expect(getWorkspacesClient(null)).toBeNull()
    expect(getWorkspacesClient({list: null})).toBeNull()
    expect(getWorkspacesClient({list: {}})).toBeNull()
  })

  test('getConversationClient requires input.requestDraftInitialization', () => {
    const conv = {input: {requestDraftInitialization: () => 'applied'}}
    expect(getConversationClient(conv)).toBe(conv)
    expect(getConversationClient(null)).toBeNull()
    expect(getConversationClient({input: null})).toBeNull()
    expect(getConversationClient({input: {}})).toBeNull()
  })

  test('createRpcCaller forwards calls or rejects when connection missing', async () => {
    const call = vi.fn((ch: string, ep: string, payload: unknown) => Promise.resolve({ch, ep, payload}))
    const caller = createRpcCaller({rpc: {call}})
    const ac = new AbortController()
    const out = await caller('/ch', 'ep', {x: 1}, ac.signal)
    expect(out).toEqual({ch: '/ch', ep: 'ep', payload: {x: 1}})
    expect(call).toHaveBeenCalledWith('/ch', 'ep', {x: 1}, ac.signal)
    const missing = createRpcCaller(null)
    await expect(missing('/ch', 'ep', {})).rejects.toThrow('Connection unavailable')
  })

  test('createLiveSessionsSource maps list snapshots, caches reference, and cleans up', () => {
    let snap: unknown = {byId: {s1: {title: 'One', displayTitle: 'Display One', running: true, updatedAt: 12}, s2: {title: 99, running: 'yes', updatedAt: 'bad'}, s3: null}}
    const unsub = vi.fn()
    const listeners = new Set<() => void>()
    const list = {
      subscribe: vi.fn((cb: () => void) => {
        listeners.add(cb)
        return unsub
      }),
      getSnapshot: vi.fn(() => snap),
    }
    const src = createLiveSessionsSource({list})
    const cb = vi.fn()
    const dispose = src.subscribe(cb)
    expect(listeners.has(cb)).toBe(true)
    dispose()
    expect(unsub).toHaveBeenCalledTimes(1)
    const m1 = src.getSnapshot()
    const m2 = src.getSnapshot()
    expect(m1).toBe(m2)
    expect(m1.size).toBe(2)
    expect(m1.get('s1')).toEqual({id: 's1', title: 'One', displayTitle: 'Display One', running: true, updatedAt: 12})
    expect(m1.get('s2')).toEqual({id: 's2'})
    snap = {byId: {s9: {running: false}, s10: 'bad'}}
    const m3 = src.getSnapshot()
    expect(m3).not.toBe(m1)
    expect(m3.get('s9')).toEqual({id: 's9', running: false})
    snap = null
    expect(src.getSnapshot().size).toBe(0)
  })

  test('createLiveSessionsSource handles non-function unsubscribe return and missing list', () => {
    const list = {subscribe: () => 'not-fn', getSnapshot: () => ({byId: {}})}
    const src = createLiveSessionsSource({list})
    const d = src.subscribe(() => {})
    expect(() => {
      d()
    }).not.toThrow()
    for (const bad of [null, undefined, {}, {list: null}, {list: {}}, {list: {subscribe: () => () => {}}}, {list: {getSnapshot: () => ({})}}]) {
      const empty = createLiveSessionsSource(bad)
      const noopDispose = empty.subscribe(() => {})
      noopDispose()
      expect(empty.getSnapshot()).toBe(empty.getSnapshot())
      expect(empty.getSnapshot().size).toBe(0)
    }
  })

  test('buildFlowDeps includes present optional services and omits absent ones', async () => {
    const rpc = vi.fn(() => Promise.resolve({ok: true, value: {}}))
    const api = createApi(rpc)
    const sessions = {
      create: () => Promise.resolve('s'),
      retain: () => {
        throw new Error('x')
      },
    }
    const all: Record<string, unknown> = {
      sessions,
      uiWorkspace: {openSession: () => {}, listDirectory: () => Promise.resolve({path: '/', home: '/', crumbs: [], entries: []})},
      conversation: {input: {requestDraftInitialization: () => 'applied'}},
      workspaces: {list: {getSnapshot: () => ({items: []})}},
    }
    const full = buildFlowDeps(name => all[name], api)
    expect(full.sessions).toBe(sessions)
    expect(full.api).toBe(api)
    expect(full.uiWorkspace).toBe(all.uiWorkspace)
    expect(full.conversation).toBe(all.conversation)
    expect(full.workspaces).toBe(all.workspaces)
    const none = buildFlowDeps(() => void 0, api)
    expect(none.uiWorkspace).toBeUndefined()
    expect(none.conversation).toBeUndefined()
    expect(none.workspaces).toBeUndefined()
    await expect(none.sessions.create()).rejects.toThrow('Sessions service unavailable')
  })
})
