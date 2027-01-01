import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import {PLUGIN_NAME, RPC_CHANNEL} from '../shared/constants'
import {Coordinator, type CoordinatorDeps, type CoordinatorHostLike} from './coordinator'
import type {AgentLike, AgentsFace, SessionQueryFace, SessionsHostFace, SubagentsFace, SystemPromptFace, ToolsFace} from './dshTypes'
import {errorMessage} from './errors'
import {registerFetchRoutes, type ConnectionFetchLike} from './http'
import {resolveDataRoot} from './paths'
import {createRpcHandler, type PeerLike, type RpcEnvelope} from './rpc'
import {SseHub} from './sseHub'
import {TeammateStore} from './store'
import type {StoreOptions} from './storeCore'
import {WorkingTreeWatcher, type WorkingTreeWatcherOptions} from './watch'

export const name = PLUGIN_NAME
export const inject: string[] = []

export interface CoordinatorHandle {
  init(): Promise<void>
  dispose(): Promise<void>
  onModeChanged(sessionId: string): void
}

export interface WatcherHandle {
  start(): void
  close(): void
}

export interface PluginFactories {
  createSseHub: () => SseHub
  createStore: (rootDir: string, options: StoreOptions) => TeammateStore
  createCoordinator: (deps: CoordinatorDeps) => CoordinatorHandle
  createWatcher: (options: WorkingTreeWatcherOptions) => WatcherHandle
}

interface CtxBridge {
  get(name: string): unknown
  on(event: string, cb: (...args: unknown[]) => unknown, opts?: unknown): unknown
  emit(...args: unknown[]): unknown
}

interface HostConnectionLike {
  rpc: {handle(channel: string, handler: (endpoint: string, payload: unknown, signal: AbortSignal, peer: PeerLike) => Promise<RpcEnvelope>): () => void | Promise<void>}
  fetch: ConnectionFetchLike
}

const defaultFactories: PluginFactories = {
  createSseHub: () => new SseHub(),
  createStore: (rootDir, options) => new TeammateStore(rootDir, options),
  createCoordinator: deps => new Coordinator(deps),
  createWatcher: options => new WorkingTreeWatcher(options),
}

const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(errorMessage(err)))

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function hasMethods(value: unknown, methods: readonly string[]): boolean {
  const rec = asRecord(value)
  if (rec === null) return false
  return methods.every(method => typeof rec[method] === 'function')
}

function narrowTools(value: unknown): ToolsFace | undefined {
  return hasMethods(value, ['register', 'restrict', 'guard']) ? (value as ToolsFace) : undefined
}

function narrowSystemPrompt(value: unknown): SystemPromptFace | undefined {
  return hasMethods(value, ['section', 'context']) ? (value as SystemPromptFace) : undefined
}

function narrowSubagents(value: unknown): SubagentsFace | undefined {
  return hasMethods(value, ['startActivation']) ? (value as SubagentsFace) : undefined
}

function narrowSessionQuery(value: unknown): SessionQueryFace | undefined {
  return hasMethods(value, ['readSession']) ? (value as SessionQueryFace) : undefined
}

function narrowAgents(value: unknown): AgentsFace | undefined {
  return hasMethods(value, ['get']) ? (value as AgentsFace) : undefined
}

function narrowSessions(value: unknown): SessionsHostFace | undefined {
  return hasMethods(value, ['get']) ? (value as SessionsHostFace) : undefined
}

function narrowConnection(value: unknown): HostConnectionLike | undefined {
  const rec = asRecord(value)
  if (rec === null) return undefined
  const rpc = asRecord(rec.rpc)
  const fetchService = asRecord(rec.fetch)
  if (rpc === null || fetchService === null || typeof rpc.handle !== 'function' || typeof fetchService.register !== 'function') return undefined
  return value as HostConnectionLike
}

function isCordisHostCtx(ctx: Context): boolean {
  return typeof (ctx as unknown as {effect?: unknown}).effect === 'function'
}

function isSessionLive(ctx: Context, sessionId: string): boolean {
  const sessions = narrowSessions((ctx as unknown as CtxBridge).get('sessions'))
  return sessions?.get(sessionId) !== undefined
}

function isSessionRunning(ctx: Context, sessionId: string): boolean {
  const agents = narrowAgents((ctx as unknown as CtxBridge).get('agents'))
  return agents?.get(sessionId)?.status === 'running'
}

export async function applyWithFactories(ctx: Context, factories: Partial<PluginFactories> = {}): Promise<void> {
  const f: PluginFactories = {...defaultFactories, ...factories}
  const dshPath = (ctx as unknown as {dshPath?: unknown}).dshPath
  const rootDir = resolveDataRoot(typeof dshPath === 'function' ? (...segments: string[]): string => (dshPath as (...s: string[]) => string).apply(ctx, segments) : undefined)
  const sseHub = f.createSseHub()
  const bridge = ctx as unknown as CtxBridge
  const hostAdapter: CoordinatorHostLike = {get: name => bridge.get(name), on: (event, cb, opts) => bridge.on(event, cb, opts), emit: (event, ...args) => bridge.emit(event, ...args)}
  let storeRef: TeammateStore | null = null
  let coordinatorRef: CoordinatorHandle | null = null
  let watcherRef: WatcherHandle | null = null
  let unsubscribeStore: (() => void) | null = null
  const routeDisposers: Array<() => void | Promise<void>> = []
  let cleanupPromise: Promise<void> | null = null

  const runCleanupStep = async (step: () => void | Promise<void>): Promise<void> => {
    try {
      await Promise.resolve(step())
    } catch (err) {
      void err
    }
  }

  const runAllCleanup = async (): Promise<void> => {
    const unsub = unsubscribeStore
    unsubscribeStore = null
    if (unsub !== null)
      await runCleanupStep(() => {
        unsub()
      })
    const watcher = watcherRef
    watcherRef = null
    if (watcher !== null)
      await runCleanupStep(() => {
        watcher.close()
      })
    const coordinator = coordinatorRef
    coordinatorRef = null
    if (coordinator !== null) await runCleanupStep(() => coordinator.dispose())
    const store = storeRef
    storeRef = null
    if (store !== null)
      await runCleanupStep(() => {
        store.dispose()
      })
    for (const disposeRoute of routeDisposers.splice(0).reverse()) {
      await runCleanupStep(disposeRoute)
    }
    sseHub.closeAll()
  }

  const cleanup = (): Promise<void> => {
    if (cleanupPromise !== null) return cleanupPromise
    cleanupPromise = runAllCleanup()
    return cleanupPromise
  }

  try {
    const storeOptions: StoreOptions = {
      sessionQuery: narrowSessionQuery(bridge.get('sessionQuery')),
      isSessionLive: id => isSessionLive(ctx, id),
      isSessionRunning: id => isSessionRunning(ctx, id),
      onModeChange: sessionId => {
        coordinatorRef?.onModeChanged(sessionId)
      },
    }
    const createdStore = f.createStore(rootDir, storeOptions)
    storeRef = createdStore
    unsubscribeStore = createdStore.onChange(ev => {
      const frame = {type: 'change' as const, topics: ev.topics, ...(ev.id !== undefined ? {id: ev.id} : {}), ...(ev.sessionId !== undefined ? {sessionId: ev.sessionId} : {})}
      sseHub.publish(frame)
    })
    const createdWatcher = f.createWatcher({rootDir: join(rootDir, 'teammates'), onExternalChange: slug => createdStore.handleExternalWorkingEdit(slug)})
    watcherRef = createdWatcher
    await createdStore.init()
    createdWatcher.start()

    const tools = narrowTools(bridge.get('tools'))
    const systemPrompt = narrowSystemPrompt(bridge.get('systemPrompt'))
    const subagents = narrowSubagents(bridge.get('subagents'))
    if (tools !== undefined && systemPrompt !== undefined && subagents !== undefined) {
      const agents = narrowAgents(bridge.get('agents'))
      const sessionQuery = narrowSessionQuery(bridge.get('sessionQuery'))
      const sessions = narrowSessions(bridge.get('sessions'))
      const coordinatorDeps: CoordinatorDeps = {
        ctx: hostAdapter,
        store: createdStore,
        systemPrompt,
        tools,
        subagents,
        ...(agents !== undefined ? {agents} : {}),
        sessionQuery,
        ...(sessions !== undefined ? {sessions} : {}),
        getLiveAgent: (sessionId: string): AgentLike | undefined => narrowAgents(bridge.get('agents'))?.get(sessionId),
      }
      const coordinator = f.createCoordinator(coordinatorDeps)
      coordinatorRef = coordinator
      await coordinator.init()
    }

    ctx.effect(() => {
      const wireConnection = (connCtx: CtxBridge): (() => Promise<void>) => {
        const connection = narrowConnection(connCtx.get('connection'))
        if (connection === undefined) return () => Promise.resolve()
        const rpcHandler = createRpcHandler(createdStore, {
          onModeChanged: sessionId => {
            coordinatorRef?.onModeChanged(sessionId)
          },
        })
        const disposeRpc = connection.rpc.handle(RPC_CHANNEL, rpcHandler)
        const disposeFetch = registerFetchRoutes(connection.fetch, {store: createdStore, rootDir, sseHub})
        let routesDisposed = false
        const disposeRoutes = async (): Promise<void> => {
          if (routesDisposed) return
          routesDisposed = true
          await runCleanupStep(() => disposeRpc())
          await runCleanupStep(() => disposeFetch())
        }
        routeDisposers.push(disposeRoutes)
        return disposeRoutes
      }
      const rawInject = (ctx as unknown as {inject?: (deps: string[], cb: (scope: Context) => unknown) => unknown}).inject
      if (typeof rawInject === 'function') {
        rawInject.call(ctx, ['connection'], (scope: Context) => {
          if (cleanupPromise !== null) return
          const wireScope = scope as unknown as {effect?: (fn: () => () => Promise<void>, label?: string) => unknown}
          if (typeof wireScope.effect === 'function') {
            wireScope.effect(() => wireConnection(scope), 'dsh-teammate:connection-routes')
          } else {
            wireConnection(scope)
          }
        })
      } else {
        wireConnection(bridge)
      }
      return () => cleanup()
    }, 'dsh-teammate:runtime-cleanup')
  } catch (err) {
    await cleanup()
    throw toError(err)
  }
}

export async function apply(ctx: Context): Promise<void> {
  console.log('hello dsh-teamate')
  if (!isCordisHostCtx(ctx)) return
  await applyWithFactories(ctx)
}
