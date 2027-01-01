import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import {afterEach, describe, expect, test} from 'vitest'
import type {CoordinatorDeps} from '../../src/host/coordinator'
import {apply, applyWithFactories, inject, name, type CoordinatorHandle, type WatcherHandle} from '../../src/host/index'
import {SseHub} from '../../src/host/sseHub'
import type {TeammateStore} from '../../src/host/store'
import type {StoreChangeEvent, StoreOptions} from '../../src/host/storeCore'
import type {WorkingTreeWatcherOptions} from '../../src/host/watch'
import {HOST_ROUTES, RPC_CHANNEL} from '../../src/shared/constants'
import type {HomeData, SessionModeDto} from '../../src/shared/types'
import {createTempTracker, makeFakeAgent, makeFakeHost, preserveDshHome, SseCollector, type RpcCallFn} from './integrationFixtures'

interface FakeStoreHarness {
  store: TeammateStore
  initCalls: number
  disposeCalls: number
  initError: unknown
  externalSlugs: string[]
  changeCb: ((ev: StoreChangeEvent) => void) | null
  unsubCalls: number
  disposeThrows: boolean
  unsubThrows: boolean
  storeOptions: StoreOptions | undefined
  rootDir: string
}

const OVERVIEW: HomeData = {
  teammates: [],
  stats: {teammateCount: 0, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
  recentDrafts: [],
  topTasks: [],
  boardRows: [],
}

const makeFakeStoreHarness = (initError?: unknown): FakeStoreHarness => {
  const h: FakeStoreHarness = {
    store: undefined as unknown as TeammateStore,
    initCalls: 0,
    disposeCalls: 0,
    initError,
    externalSlugs: [],
    changeCb: null,
    unsubCalls: 0,
    disposeThrows: false,
    unsubThrows: false,
    storeOptions: undefined,
    rootDir: '',
  }
  const raw = {
    init: () => {
      h.initCalls += 1
      if (h.initError !== undefined) return Promise.reject(h.initError)
      return Promise.resolve()
    },
    dispose: () => {
      h.disposeCalls += 1
      if (h.disposeThrows) throw new Error('store dispose failed')
    },
    onChange: (cb: (ev: StoreChangeEvent) => void) => {
      h.changeCb = cb
      return () => {
        h.unsubCalls += 1
        if (h.unsubThrows) throw new Error('unsub failed')
      }
    },
    handleExternalWorkingEdit: (slug: string) => {
      h.externalSlugs.push(slug)
      return Promise.resolve()
    },
    getOverview: () => Promise.resolve(OVERVIEW),
    setSessionMode: (req: {sessionId: string; mode: string}): Promise<SessionModeDto> => Promise.resolve({mode: req.mode, locked: false, roleKind: 'normal'}),
  }
  h.store = raw as unknown as TeammateStore
  return h
}

const makeFakeWatcherFactory = () => {
  const state = {startCalls: 0, closeCalls: 0, options: null as WorkingTreeWatcherOptions | null, closeThrows: false}
  const factory = (options: WorkingTreeWatcherOptions): WatcherHandle => {
    state.options = options
    return {
      start: () => {
        state.startCalls += 1
      },
      close: () => {
        state.closeCalls += 1
        if (state.closeThrows) throw new Error('watcher close failed')
      },
    }
  }
  return {state, factory}
}

const makeFakeCoordinatorFactory = (initError?: unknown) => {
  const state = {initCalls: 0, disposeCalls: 0, modeChanges: [] as string[], deps: null as CoordinatorDeps | null, disposeRejects: false}
  const factory = (deps: CoordinatorDeps): CoordinatorHandle => {
    state.deps = deps
    return {
      init: () => {
        state.initCalls += 1
        return initError !== undefined ? Promise.reject(initError) : Promise.resolve()
      },
      dispose: () => {
        state.disposeCalls += 1
        return state.disposeRejects ? Promise.reject(new Error('coord dispose failed')) : Promise.resolve()
      },
      onModeChanged: (sessionId: string) => {
        state.modeChanges.push(sessionId)
      },
    }
  }
  return {state, factory}
}

const captureGreetingSync = (start: () => Promise<void>): {promise: Promise<void>; logs: unknown[][]} => {
  const logs: unknown[][] = []
  const original = console.log
  console.log = (...args: unknown[]): void => {
    logs.push(args)
  }
  let promise: Promise<void>
  try {
    promise = start()
  } finally {
    console.log = original
  }
  return {promise, logs}
}

const asCtx = (ctx: unknown): Context => ctx as Context

const richServices = (): Record<string, unknown> => ({...makeFakeHost().defaults.services})

describe('host entry apply and applyWithFactories', () => {
  const tracker = createTempTracker()
  const hubs: SseHub[] = []

  afterEach(async () => {
    for (const h of hubs.splice(0)) h.closeAll()
    await tracker.cleanup()
  })

  test('exports package identity and empty inject, greeting once on non-Cordis contexts', async () => {
    expect(name).toBe('dsh-teammate')
    expect(inject).toEqual([])
    const first: unknown[][] = []
    const original = console.log
    console.log = (...args: unknown[]): void => {
      first.push(args)
    }
    let p1: Promise<void>
    let p2: Promise<void>
    try {
      p1 = apply({} as Context)
      p2 = apply({effect: 'not-a-function'} as unknown as Context)
    } finally {
      console.log = original
    }
    await Promise.all([p1, p2])
    expect(first).toEqual([['hello dsh-teamate'], ['hello dsh-teamate']])
  })

  test('apply with default factories runs full runtime on rich Cordis ctx and cleans up idempotently', async () => {
    const home = await tracker.make('apply-real-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = join(home, 'unused-dsh-home')
    const dshCalls: string[][] = []
    const dshBase = join(home, 'custom-dsh')
    const host = makeFakeHost({
      dshPath: (...segments: string[]) => {
        dshCalls.push(segments)
        return join(dshBase, ...segments)
      },
    })
    try {
      const run = captureGreetingSync(() => apply(asCtx(host.ctx)))
      await run.promise
      expect(run.logs).toEqual([['hello dsh-teamate']])
      expect(dshCalls).toEqual([['data', 'dsh-teammate']])
      expect(host.defaults.toolsMap.size).toBe(6)
      expect(host.defaults.toolsMap.has('teammate_run')).toBe(true)
      expect(host.defaults.sections.size).toBe(1)
      expect(host.defaults.contexts.size).toBe(1)
      expect(host.rpcHandlers.has(RPC_CHANNEL)).toBe(true)
      expect(host.routes.size).toBe(4)
      expect(host.effectLabels).toContain('dsh-teammate:runtime-cleanup')
      expect(host.effectDisposers.length).toBe(1)
      const dispose = host.effectDisposers.at(0)
      if (dispose === undefined) throw new Error('Missing effect disposer')
      let collector: SseCollector | null = null
      try {
        const created = await host.callRpc('teammates/createQuick', {title: 'Real TM', summary: 'Real summary'})
        expect(created.ok).toBe(true)
        if (created.ok) {
          const val = created.value as {slug: string; version: string}
          expect(val.version).toBe('0.1.0')
        }

        const eventsRes = await host.callRoute(HOST_ROUTES.events, {method: 'GET'})
        expect(eventsRes.status).toBe(200)
        const body = eventsRes.body
        expect(body).not.toBeNull()
        if (body === null) throw new Error('Expected SSE body')
        collector = new SseCollector(body)
        await collector.waitForCount(1)
        expect(collector.messages.at(0)).toEqual({type: 'ready'})

        const exportRes = await host.callRoute(`${HOST_ROUTES.export}?slug=nonexistent`, {method: 'GET'})
        expect(exportRes.status).toBe(404)
        const assetRes = await host.callRoute(HOST_ROUTES.asset, {method: 'GET'})
        expect(assetRes.status).toBe(400)
        const importRes = await host.callRoute(HOST_ROUTES.import, {method: 'POST', body: 'not a zip'})
        expect(importRes.status).toBe(400)
      } finally {
        await dispose()
        await dispose()
        if (collector !== null) await collector.close()
      }
      expect(host.defaults.toolsMap.size).toBe(0)
      expect(host.defaults.sections.size).toBe(0)
      expect(host.defaults.contexts.size).toBe(0)
      expect(host.routes.size).toBe(0)
      expect(host.rpcHandlers.size).toBe(0)
      let listenerTotal = 0
      for (const set of host.listeners.values()) listenerTotal += set.size
      expect(listenerTotal).toBe(0)
    } finally {
      restoreEnv()
    }
  })

  test('minimal host without coordinator or connection services still inits store, skips optional wiring, and cleans up', async () => {
    const home = await tracker.make('minimal-env')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    const hub = new SseHub()
    hubs.push(hub)
    const h = makeFakeStoreHarness()
    const watcher = makeFakeWatcherFactory()
    const coord = makeFakeCoordinatorFactory()
    const host = makeFakeHost({defaultsServices: false, services: {connection: undefined, webServer: undefined}})
    try {
      await applyWithFactories(asCtx(host.ctx), {
        createSseHub: () => hub,
        createStore: (rootDir, options) => {
          h.rootDir = rootDir
          h.storeOptions = options
          return h.store
        },
        createWatcher: watcher.factory,
        createCoordinator: coord.factory,
      })
      expect(h.rootDir).toBe(join(home, 'data', 'dsh-teammate'))
      expect(h.initCalls).toBe(1)
      expect(watcher.state.startCalls).toBe(1)
      expect(watcher.state.options?.rootDir).toBe(join(home, 'data', 'dsh-teammate', 'teammates'))
      expect(coord.state.initCalls).toBe(0)
      expect(host.routes.size).toBe(0)
      expect(host.rpcHandlers.size).toBe(0)

      const opts = h.storeOptions
      expect(opts).toBeDefined()
      if (opts === undefined) throw new Error('Missing store options')
      expect(opts.sessionQuery).toBeUndefined()
      expect(opts.isSessionLive?.('s1')).toBe(false)
      expect(opts.isSessionRunning?.('s1')).toBe(false)
      opts.onModeChange?.('s1')
      expect(coord.state.modeChanges).toEqual([])

      const dispose = host.effectDisposers.at(0)
      if (dispose === undefined) throw new Error('Missing disposer')
      await dispose()
      expect(h.disposeCalls).toBe(1)
      expect(h.unsubCalls).toBe(1)
      expect(watcher.state.closeCalls).toBe(1)
    } finally {
      restoreEnv()
    }
  })

  test('service guards handle malformed values and missing connection or webServer services', async () => {
    const home = await tracker.make('guards-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const variants: Array<Record<string, unknown>> = [
        {tools: []},
        {tools: {register: 1, restrict: () => {}, guard: () => {}}},
        {tools: {register: () => {}, restrict: () => {}, guard: () => {}}, systemPrompt: {section: () => {}}, subagents: {startActivation: () => Promise.resolve({})}},
        {tools: {register: () => {}, restrict: () => {}, guard: () => {}}, systemPrompt: {section: () => {}, context: () => {}}, subagents: {}},
      ]
      for (const variant of variants) {
        const h = makeFakeStoreHarness()
        const coord = makeFakeCoordinatorFactory()
        const host = makeFakeHost({services: {...richServices(), ...variant, connection: 'bad-connection', webServer: 'bad-web'}})
        await applyWithFactories(asCtx(host.ctx), {
          createStore: (_root, options) => {
            h.storeOptions = options
            return h.store
          },
          createWatcher: makeFakeWatcherFactory().factory,
          createCoordinator: coord.factory,
        })
        expect(coord.state.initCalls).toBe(0)
        expect(host.routes.size).toBe(0)
        const dispose = host.effectDisposers.at(0)
        if (dispose !== undefined) await dispose()
      }

      const partialConnCases = [
        {connection: undefined, webServer: undefined},
        {connection: {rpc: {}}, webServer: {}},
      ]
      for (const c of partialConnCases) {
        const h = makeFakeStoreHarness()
        const host = makeFakeHost({services: {connection: c.connection, webServer: c.webServer, tools: undefined}})
        await applyWithFactories(asCtx(host.ctx), {
          createStore: (_root, options) => {
            h.storeOptions = options
            return h.store
          },
          createWatcher: makeFakeWatcherFactory().factory,
          createCoordinator: makeFakeCoordinatorFactory().factory,
        })
        expect(host.routes.size).toBe(0)
        expect(host.rpcHandlers.size).toBe(0)
        const dispose = host.effectDisposers.at(0)
        if (dispose !== undefined) await dispose()
      }

      const noWeb = makeFakeHost({services: {webServer: undefined, tools: undefined}})
      await applyWithFactories(asCtx(noWeb.ctx), {
        createStore: () => makeFakeStoreHarness().store,
        createWatcher: makeFakeWatcherFactory().factory,
        createCoordinator: makeFakeCoordinatorFactory().factory,
      })
      expect(noWeb.routes.size).toBe(4)
      expect(noWeb.rpcHandlers.size).toBe(1)
      const noWebDispose = noWeb.effectDisposers.at(0)
      if (noWebDispose !== undefined) await noWebDispose()
    } finally {
      restoreEnv()
    }
  })

  test('coordinator creation with partial optional services covers deps callbacks and emit failure fallback', async () => {
    const home = await tracker.make('partial-coord-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const services: Record<string, unknown> = {
        tools: {register: () => () => {}, restrict: () => () => {}, guard: () => () => {}},
        systemPrompt: {section: () => () => {}, context: () => () => {}},
        subagents: {startActivation: () => Promise.resolve({childId: 'c', name: 'n', result: Promise.resolve({})})},
        sessionQuery: undefined,
        agents: undefined,
        sessions: undefined,
        connection: undefined,
      }
      const h = makeFakeStoreHarness()
      const coord = makeFakeCoordinatorFactory()
      const watcher = makeFakeWatcherFactory()
      const host = makeFakeHost({services, dshPath: 'not-a-function'})
      await applyWithFactories(asCtx(host.ctx), {
        createStore: (rootDir, options) => {
          h.rootDir = rootDir
          h.storeOptions = options
          return h.store
        },
        createWatcher: watcher.factory,
        createCoordinator: coord.factory,
      })
      expect(coord.state.initCalls).toBe(1)
      const deps = coord.state.deps
      expect(deps).not.toBeNull()
      if (deps === null) throw new Error('Missing coordinator deps')
      expect(deps.agents).toBeUndefined()
      expect(deps.sessions).toBeUndefined()
      expect(deps.sessionQuery).toBeUndefined()
      expect(deps.getLiveAgent?.('nobody')).toBeUndefined()
      expect(deps.ctx.get('tools')).toBe(services.tools)
      const listener = (): undefined => void 0
      deps.ctx.on('custom-evt', listener, {global: true})
      deps.ctx.emit?.('tools/change')

      const opts = h.storeOptions
      if (opts === undefined) throw new Error('Missing store options')
      opts.onModeChange?.('sess-mode')
      expect(coord.state.modeChanges).toEqual(['sess-mode'])
      expect(opts.sessionQuery).toBeUndefined()
      expect(opts.isSessionLive?.('x')).toBe(false)
      expect(opts.isSessionRunning?.('x')).toBe(false)

      const wopts = watcher.state.options
      if (wopts === null) throw new Error('Watcher options missing')
      await wopts.onExternalChange('ext-from-watcher')
      expect(h.externalSlugs).toEqual(['ext-from-watcher'])

      const dispose = host.effectDisposers.at(0)
      if (dispose !== undefined) await dispose()
    } finally {
      restoreEnv()
    }
  })

  test('session callbacks reflect live sessions and running agent states across combinations', async () => {
    const home = await tracker.make('session-cb-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const liveSession = {id: 'live-s', events: []}
      const runAgent = makeFakeAgent('run-a', {status: 'running'})
      const idleAgent = makeFakeAgent('idle-a', {status: 'idle'})
      const agentsMap = new Map<string, unknown>()
      agentsMap.set('run-a', runAgent)
      agentsMap.set('idle-a', idleAgent)
      const sessionsMap = new Map<string, unknown>()
      sessionsMap.set('live-s', liveSession)
      const services: Record<string, unknown> = {
        sessions: {get: (id: string) => sessionsMap.get(id)},
        agents: {get: (id: string) => agentsMap.get(id)},
        sessionQuery: {readSession: () => Promise.resolve({events: []})},
      }
      const h = makeFakeStoreHarness()
      const coord = makeFakeCoordinatorFactory()
      const host = makeFakeHost({services})
      await applyWithFactories(asCtx(host.ctx), {
        createStore: (_root, options) => {
          h.storeOptions = options
          return h.store
        },
        createWatcher: makeFakeWatcherFactory().factory,
        createCoordinator: coord.factory,
      })
      const opts = h.storeOptions
      if (opts === undefined) throw new Error('Missing store options')
      expect(opts.sessionQuery).toBe(services.sessionQuery)
      expect(opts.isSessionLive?.('live-s')).toBe(true)
      expect(opts.isSessionLive?.('missing-s')).toBe(false)
      expect(opts.isSessionRunning?.('run-a')).toBe(true)
      expect(opts.isSessionRunning?.('idle-a')).toBe(false)
      expect(opts.isSessionRunning?.('missing-a')).toBe(false)

      const deps = coord.state.deps
      if (deps === null) throw new Error('Missing coordinator deps')
      expect(deps.getLiveAgent?.('run-a')).toBe(runAgent)
      expect(deps.agents).toBe(services.agents)
      expect(deps.sessions).toBe(services.sessions)
      expect(deps.sessionQuery).toBe(services.sessionQuery)

      host.services.sessions = {get: 123}
      host.services.agents = {get: 'not-fn'}
      expect(opts.isSessionLive?.('live-s')).toBe(false)
      expect(opts.isSessionRunning?.('run-a')).toBe(false)
      expect(deps.getLiveAgent?.('run-a')).toBeUndefined()
      const dispose = host.effectDisposers.at(0)
      if (dispose !== undefined) await dispose()
    } finally {
      restoreEnv()
    }
  })

  test('SSE bridge publishes change frames with and without id and sessionId', async () => {
    const home = await tracker.make('sse-bridge-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    const hub = new SseHub()
    hubs.push(hub)
    try {
      const h = makeFakeStoreHarness()
      const host = makeFakeHost()
      await applyWithFactories(asCtx(host.ctx), {
        createSseHub: () => hub,
        createStore: (_root, options) => {
          h.storeOptions = options
          return h.store
        },
        createWatcher: makeFakeWatcherFactory().factory,
        createCoordinator: makeFakeCoordinatorFactory().factory,
      })
      expect(hub.size).toBe(0)
      const sub = hub.subscribe(new AbortController().signal)
      const collector = new SseCollector(sub.stream)
      await collector.waitForCount(1)
      const cb = h.changeCb
      if (cb === null) throw new Error('onChange callback not registered')
      cb({topics: ['teammates', 'versions'], id: 'slug-a'})
      cb({topics: ['modes'], sessionId: 'sess-b'})
      cb({topics: ['drafts']})
      await collector.waitForCount(4)
      expect(collector.messages.slice(1)).toEqual([
        {type: 'change', topics: ['teammates', 'versions'], id: 'slug-a'},
        {type: 'change', topics: ['modes'], sessionId: 'sess-b'},
        {type: 'change', topics: ['drafts']},
      ])
      await collector.close()
      const dispose = host.effectDisposers.at(0)
      if (dispose !== undefined) await dispose()
      expect(hub.size).toBe(0)
    } finally {
      restoreEnv()
    }
  })

  test('bootstrap failure paths dispose hub, store, watcher and rethrow Error values', async () => {
    const home = await tracker.make('fail-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const hub1 = new SseHub()
      hubs.push(hub1)
      hub1.subscribe(new AbortController().signal)
      expect(hub1.size).toBe(1)
      const h1 = makeFakeStoreHarness(new Error('store init disk failure'))
      const w1 = makeFakeWatcherFactory()
      const f1 = makeFakeHost({services: {connection: undefined}})
      await expect(
        applyWithFactories(asCtx(f1.ctx), {createSseHub: () => hub1, createStore: () => h1.store, createWatcher: w1.factory, createCoordinator: makeFakeCoordinatorFactory().factory}),
      ).rejects.toThrow('store init disk failure')
      expect(hub1.size).toBe(0)
      expect(h1.disposeCalls).toBe(1)
      expect(w1.state.closeCalls).toBe(1)
      expect(h1.unsubCalls).toBe(1)
      expect(f1.effectDisposers.length).toBe(0)

      const h2 = makeFakeStoreHarness('string init failure')
      await expect(
        applyWithFactories(asCtx(makeFakeHost().ctx), {createStore: () => h2.store, createWatcher: makeFakeWatcherFactory().factory, createCoordinator: makeFakeCoordinatorFactory().factory}),
      ).rejects.toThrow('string init failure')
      expect(h2.disposeCalls).toBe(1)

      const h3 = makeFakeStoreHarness()
      const coord3 = makeFakeCoordinatorFactory(new Error('coord init failed'))
      await expect(
        applyWithFactories(asCtx(makeFakeHost({services: richServices()}).ctx), {
          createStore: (_r, options) => {
            h3.storeOptions = options
            return h3.store
          },
          createWatcher: makeFakeWatcherFactory().factory,
          createCoordinator: coord3.factory,
        }),
      ).rejects.toThrow('coord init failed')
      expect(coord3.state.disposeCalls).toBe(1)
      expect(h3.disposeCalls).toBe(1)

      const sseBefore = new SseHub()
      hubs.push(sseBefore)
      sseBefore.subscribe(new AbortController().signal)
      await expect(
        applyWithFactories(asCtx(makeFakeHost().ctx), {
          createSseHub: () => sseBefore,
          createStore: () => {
            throw new Error('store factory boom')
          },
        }),
      ).rejects.toThrow('store factory boom')
      expect(sseBefore.size).toBe(0)
    } finally {
      restoreEnv()
    }
  })

  test('cleanup isolates throwing sync and async disposers, disposes routes, and handles token write errors', async () => {
    const home = await tracker.make('cleanup-throw-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const hub = new SseHub()
      hubs.push(hub)
      hub.subscribe(new AbortController().signal)
      const h = makeFakeStoreHarness()
      h.disposeThrows = true
      h.unsubThrows = true
      const watcher = makeFakeWatcherFactory()
      watcher.state.closeThrows = true
      const coord = makeFakeCoordinatorFactory()
      coord.state.disposeRejects = true
      const disposeOrder: string[] = []
      const rpcBox: {handler: RpcCallFn | null} = {handler: null}
      const connCustom = {
        rpc: {
          handle: (_channel: string, handler: RpcCallFn) => {
            rpcBox.handler = handler
            return () => {
              disposeOrder.push('rpc-sync')
            }
          },
        },
        fetch: {
          register: (route: {path: string}) => {
            if (route.path === HOST_ROUTES.events) {
              return () => {
                disposeOrder.push('fetch-events-sync')
              }
            }
            if (route.path === HOST_ROUTES.import) {
              return () => Promise.reject(new Error('import dispose rejected'))
            }
            return () => Promise.resolve()
          },
        },
      }
      const host = makeFakeHost({services: {...richServices(), connection: connCustom, webServer: {port: 'not-a-number'}}})
      await applyWithFactories(asCtx(host.ctx), {
        createSseHub: () => hub,
        createStore: (_r, options) => {
          h.storeOptions = options
          return h.store
        },
        createWatcher: watcher.factory,
        createCoordinator: coord.factory,
      })
      expect(coord.state.modeChanges).toEqual([])
      const rpcHandler = rpcBox.handler
      if (rpcHandler === null) throw new Error('Expected RPC handler captured')
      const rpcRes = await rpcHandler('sessionMode/set', {sessionId: 's-x', mode: 'auto'}, new AbortController().signal, {principal: {kind: 'owner'}})
      expect(rpcRes.ok).toBe(true)
      expect(coord.state.modeChanges).toEqual(['s-x'])
      h.storeOptions?.onModeChange?.('s-y')
      expect(coord.state.modeChanges).toEqual(['s-x', 's-y'])

      const dispose = host.effectDisposers.at(0)
      if (dispose === undefined) throw new Error('Missing disposer')
      await dispose()
      await dispose()
      expect(hub.size).toBe(0)
      expect(coord.state.disposeCalls).toBe(1)
      expect(h.disposeCalls).toBe(1)
      expect(h.unsubCalls).toBe(1)
      expect(watcher.state.closeCalls).toBe(1)
      expect(disposeOrder).toContain('rpc-sync')
      expect(disposeOrder).toContain('fetch-events-sync')
    } finally {
      restoreEnv()
    }
  })

  test('RPC extras onModeChanged tolerates null coordinator and non-owner peers rejected', async () => {
    const home = await tracker.make('rpc-null-coord-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const h = makeFakeStoreHarness()
      const host = makeFakeHost({services: {tools: undefined}})
      await applyWithFactories(asCtx(host.ctx), {
        createStore: (_r, options) => {
          h.storeOptions = options
          return h.store
        },
        createWatcher: makeFakeWatcherFactory().factory,
        createCoordinator: makeFakeCoordinatorFactory().factory,
      })
      const res = await host.callRpc('sessionMode/set', {sessionId: 's-null-coord', mode: 'off'})
      expect(res).toEqual({ok: true, value: {mode: 'off', locked: false, roleKind: 'normal'}})
      const nonOwner = await host.callRpc('overview/get', {}, 'guest')
      expect(nonOwner.ok).toBe(false)
      if (!nonOwner.ok) expect(nonOwner.error.code).toBe('tm/forbidden-peer')
      const okOverview = await host.callRpc('overview/get', {})
      expect(okOverview).toEqual({ok: true, value: OVERVIEW})
      const dispose = host.effectDisposers.at(0)
      if (dispose !== undefined) await dispose()
      expect(host.rpcHandlers.size).toBe(0)
      expect(host.routes.size).toBe(0)
    } finally {
      restoreEnv()
    }
  })

  test('applyWithFactories wires RPC and fetch routes through ctx.inject connection scope with clean disposal', async () => {
    const home = await tracker.make('ctx-inject-routes')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    try {
      const h = makeFakeStoreHarness()
      const getConn = (hObj: {ctx: unknown}): unknown => (hObj.ctx as {get: (n: string) => unknown}).get('connection')
      const hostInject1 = makeFakeHost()
      expect(getConn(hostInject1)).toBeDefined()
      let capturedDeps: readonly string[] = []
      let scopeDisposer: (() => Promise<void>) | undefined
      const rootCtxObj = hostInject1.ctx as unknown as Record<string, unknown>
      rootCtxObj.inject = (deps: string[], cb: (scope: unknown) => void) => {
        capturedDeps = deps
        cb({
          get: (n: string) => (n === 'connection' ? getConn(hostInject1) : undefined),
          effect: (fn: () => () => Promise<void>) => {
            scopeDisposer = fn()
            return scopeDisposer
          },
        })
      }
      await applyWithFactories(hostInject1.ctx as never, {createStore: () => h.store, createWatcher: makeFakeWatcherFactory().factory, createCoordinator: makeFakeCoordinatorFactory().factory})
      expect(capturedDeps).toEqual(['connection'])
      expect(hostInject1.routes.size).toBe(4)
      expect(scopeDisposer).toBeDefined()
      if (scopeDisposer !== undefined) await scopeDisposer()
      expect(hostInject1.routes.size).toBe(0)
      const d1 = hostInject1.effectDisposers.at(0)
      if (d1 !== undefined) await d1()
      if (scopeDisposer !== undefined) await scopeDisposer()

      const h2 = makeFakeStoreHarness()
      const hostInject2 = makeFakeHost()
      const root2 = hostInject2.ctx as unknown as Record<string, unknown>
      root2.inject = (_deps: string[], cb: (scope: unknown) => void) => {
        cb({get: (n: string) => (n === 'connection' ? getConn(hostInject2) : undefined)})
      }
      await applyWithFactories(hostInject2.ctx as never, {createStore: () => h2.store, createWatcher: makeFakeWatcherFactory().factory, createCoordinator: makeFakeCoordinatorFactory().factory})
      expect(hostInject2.routes.size).toBe(4)
      const d2 = hostInject2.effectDisposers.at(0)
      if (d2 !== undefined) await d2()
      expect(hostInject2.routes.size).toBe(0)

      const h3 = makeFakeStoreHarness()
      const hostLate = makeFakeHost()
      let lateCb: ((scope: unknown) => void) | undefined
      const rootLate = hostLate.ctx as unknown as Record<string, unknown>
      rootLate.inject = (_deps: string[], cb: (scope: unknown) => void) => {
        lateCb = cb
      }
      await applyWithFactories(hostLate.ctx as never, {createStore: () => h3.store, createWatcher: makeFakeWatcherFactory().factory, createCoordinator: makeFakeCoordinatorFactory().factory})
      expect(hostLate.routes.size).toBe(0)
      const dLate = hostLate.effectDisposers.at(0)
      if (dLate !== undefined) await dLate()
      if (lateCb !== undefined) lateCb({get: () => getConn(hostLate), effect: (fn: () => unknown) => fn()})
      expect(hostLate.routes.size).toBe(0)

      const h4 = makeFakeStoreHarness()
      const hostNoConn = makeFakeHost({services: {connection: undefined}})
      let noopScopeDisp: (() => unknown) | undefined
      const rootNC = hostNoConn.ctx as unknown as Record<string, unknown>
      rootNC.inject = (_deps: string[], cb: (scope: unknown) => void) => {
        cb({
          get: () => void 0,
          effect: (fn: () => () => unknown) => {
            noopScopeDisp = fn()
          },
        })
      }
      await applyWithFactories(hostNoConn.ctx as never, {createStore: () => h4.store, createWatcher: makeFakeWatcherFactory().factory, createCoordinator: makeFakeCoordinatorFactory().factory})
      expect(noopScopeDisp).toBeDefined()
      if (noopScopeDisp !== undefined) noopScopeDisp()
      expect(hostNoConn.routes.size).toBe(0)
      const dNC = hostNoConn.effectDisposers.at(0)
      if (dNC !== undefined) await dNC()
    } finally {
      restoreEnv()
    }
  })
})
