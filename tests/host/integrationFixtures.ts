import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import type {SessionEventLike} from '../../src/host/dshTypes'
import type {CapabilityTree} from '../../src/host/fsTree'
import type {FetchRouteRegistration} from '../../src/host/http'
import type {PeerLike, RpcEnvelope} from '../../src/host/rpc'
import {serializeTeammateMd} from '../../src/host/spec'
import {RPC_CHANNEL} from '../../src/shared/constants'

export type RpcCallFn = (endpoint: string, payload: unknown, signal: AbortSignal, peer: PeerLike) => Promise<RpcEnvelope>
type ListenerFn = (...args: unknown[]) => unknown
type DisposerFn = () => void | Promise<void>
type EffectBody = () => unknown

export const enc = (text: string): Uint8Array => new TextEncoder().encode(text)
export const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

export const tmRaw = (name: string, version = '0.1.0', body = 'Body text\n'): string =>
  serializeTeammateMd({name, title: `Title ${name}`, summary: 'Summary text', version, hue: 'mist', tags: []}, body)

export const skillRaw = (name: string, description = 'Skill description'): string => `---\nname: ${name}\ndescription: ${description}\n---\n\nSkill body for ${name}\n`

export function validTreeFor(slug: string): CapabilityTree {
  return {'TEAMMATE.md': enc(tmRaw(slug)), 'prompts/10-identity.md': enc(`# Identity\nYou are ${slug}.\n`)}
}

export async function writeTreeToDir(dir: string, tree: CapabilityTree): Promise<void> {
  for (const [rel, bytes] of Object.entries(tree)) {
    const full = join(dir, ...rel.split('/'))
    await mkdir(dirname(full), {recursive: true})
    await writeFile(full, bytes)
  }
}

export interface TempTracker {
  make: (tag?: string) => Promise<string>
  cleanup: () => Promise<void>
}

export function createTempTracker(): TempTracker {
  const dirs: string[] = []
  return {
    make: async (tag = 'data'): Promise<string> => {
      const dir = await mkdtemp(join(tmpdir(), `tm-t14-${tag}-`))
      dirs.push(dir)
      return dir
    },
    cleanup: async (): Promise<void> => {
      for (const dir of dirs.splice(0)) await rm(dir, {recursive: true, force: true})
    },
  }
}

export function preserveDshHome(): () => void {
  const original = process.env.DSH_HOME
  return () => {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
  }
}

export const runWithGreetingCapture = async (run: () => Promise<void>): Promise<unknown[][]> => {
  const logs: unknown[][] = []
  const original = console.log
  console.log = (...args: unknown[]): void => {
    logs.push(args)
  }
  let promise: Promise<void>
  try {
    promise = run()
  } finally {
    console.log = original
  }
  await promise
  return logs
}
export const delay = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms)
  })

export async function waitUntil(cond: () => boolean, timeoutMs = 8000): Promise<void> {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error('Timed out waiting for condition')
    await delay(40)
  }
}

export class SseCollector {
  readonly messages: Array<Record<string, unknown>> = []
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>
  private readonly bufferState = {text: ''}
  private readonly done: Promise<void>
  pumpError: unknown = null
  closed = false

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader()
    this.done = this.pump().catch((err: unknown) => {
      this.pumpError = err
      this.closed = true
    })
  }

  private async pump(): Promise<void> {
    const decoder = new TextDecoder()
    for (;;) {
      const {done, value} = await this.reader.read()
      if (done) {
        this.closed = true
        return
      }
      if (value !== undefined) {
        this.bufferState.text += decoder.decode(value, {stream: true})
        const parts = this.bufferState.text.split('\n\n')
        this.bufferState.text = parts.pop() ?? ''
        for (const part of parts) {
          for (const line of part.split('\n')) {
            if (line.startsWith('data: ')) {
              const parsed = JSON.parse(line.slice(6)) as unknown
              if (typeof parsed === 'object' && parsed !== null) this.messages.push(parsed as Record<string, unknown>)
            }
          }
        }
      }
    }
  }

  async waitForCount(count: number): Promise<void> {
    await waitUntil(() => this.messages.length >= count || this.closed)
    if (this.messages.length < count) throw new Error(`SSE stream closed after ${this.messages.length} messages, expected ${count}`)
  }

  async close(): Promise<void> {
    this.closed = true
    await this.reader.cancel()
    await this.done
  }
}

export interface FakeHostOptions {
  defaultsServices?: boolean
  services?: Record<string, unknown>
  dshPath?: unknown
  onEmit?: (args: unknown[]) => void
}

export interface FakeAgent {
  id: string
  status: string
  session: {id: string; header: {origin?: string; cwd?: string}; events: SessionEventLike[]}
  ctx: unknown
}

export function makeFakeAgent(id: string, opts?: {origin?: string; status?: string; cwd?: string}): FakeAgent & {tools: {restrictCalls: unknown[]; guardCalls: unknown[]}} {
  const restrictCalls: unknown[] = []
  const guardCalls: unknown[] = []
  const agent = {
    id,
    status: opts?.status ?? 'idle',
    session: {id, header: {...(opts?.origin !== undefined ? {origin: opts.origin} : {}), ...(opts?.cwd !== undefined ? {cwd: opts.cwd} : {})}, events: [] as SessionEventLike[]},
    ctx: {
      systemPrompt: {section: () => () => {}, context: () => () => {}},
      tools: {
        register: () => () => {},
        restrict: (filter: unknown) => {
          restrictCalls.push(filter)
          return () => {}
        },
        guard: (guard: unknown) => {
          guardCalls.push(guard)
          return () => {}
        },
      },
      skills: {register: () => () => {}},
    },
  }
  return Object.assign(agent, {tools: {restrictCalls, guardCalls}})
}

export function makeDefaultServices() {
  const toolsMap = new Map<string, {name: string}>()
  const sections = new Map<string, {name: string}>()
  const contexts = new Map<string, {name: string}>()
  const activeRestricts = new Set<unknown>()
  const activeGuards = new Set<unknown>()
  const liveAgents = new Map<string, FakeAgent>()
  const liveSessions = new Map<string, {id: string; events: SessionEventLike[]}>()
  const sessionEvents = new Map<string, SessionEventLike[]>()
  const services = {
    tools: {
      register: (tool: {name: string}) => {
        toolsMap.set(tool.name, tool)
        return () => {
          toolsMap.delete(tool.name)
        }
      },
      restrict: (filter: unknown) => {
        activeRestricts.add(filter)
        return () => {
          activeRestricts.delete(filter)
        }
      },
      guard: (guard: unknown) => {
        activeGuards.add(guard)
        return () => {
          activeGuards.delete(guard)
        }
      },
    },
    systemPrompt: {
      section: (input: {name: string}) => {
        sections.set(input.name, input)
        return () => {
          sections.delete(input.name)
        }
      },
      context: (input: {name: string}) => {
        contexts.set(input.name, input)
        return () => {
          contexts.delete(input.name)
        }
      },
    },
    subagents: {
      startActivation: (spec: {childId?: string}) =>
        Promise.resolve({childId: spec.childId ?? 'child-default', name: 'agent-child', result: Promise.resolve({stopReason: 'completed'}), dispose: () => Promise.resolve()}),
    },
    agents: {get: (id: string): FakeAgent | undefined => liveAgents.get(id)},
    sessions: {get: (id: string): {id: string; events: SessionEventLike[]} | undefined => liveSessions.get(id)},
    sessionQuery: {readSession: (id: string) => Promise.resolve({events: sessionEvents.get(id) ?? []})},
  }
  return {services, toolsMap, sections, contexts, activeRestricts, activeGuards, liveAgents, liveSessions, sessionEvents}
}

export function makeFakeHost(opts: FakeHostOptions = {}) {
  const defaults = makeDefaultServices()
  const services: Record<string, unknown> = {...(opts.defaultsServices === false ? {} : defaults.services), ...opts.services}
  const listeners = new Map<string, Set<ListenerFn>>()
  const effectDisposers: DisposerFn[] = []
  const effectLabels: string[] = []
  const emitted: unknown[][] = []
  const rpcHandlers = new Map<string, RpcCallFn>()
  const routes = new Map<string, FetchRouteRegistration>()

  const connectionService = {
    rpc: {
      handle: (channel: string, handler: RpcCallFn) => {
        if (rpcHandlers.has(channel)) throw new Error(`Channel already registered: ${channel}`)
        rpcHandlers.set(channel, handler)
        return async () => {
          rpcHandlers.delete(channel)
        }
      },
    },
    fetch: {
      register: (route: FetchRouteRegistration) => {
        if (routes.has(route.path)) throw new Error(`Route already registered: ${route.path}`)
        routes.set(route.path, route)
        return async () => {
          routes.delete(route.path)
        }
      },
    },
  }
  if (!Object.hasOwn(services, 'connection')) services.connection = connectionService
  if (!Object.hasOwn(services, 'webServer')) services.webServer = {port: 4321}

  const ctx = {
    get: (name: string): unknown => (Object.hasOwn(services, name) ? services[name] : undefined),
    effect: (fn: EffectBody, label?: string) => {
      const ret: unknown = fn()
      effectLabels.push(label ?? '')
      if (typeof ret === 'function') {
        const dispose = ret as DisposerFn
        effectDisposers.push(dispose)
      }
      return () => {}
    },
    on: (event: string, cb: ListenerFn): (() => boolean) => {
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      const target: Set<ListenerFn> = set
      target.add(cb)
      return () => {
        target.delete(cb)
        return true
      }
    },
    emit: (...args: unknown[]): void => {
      emitted.push(args)
      if (opts.onEmit !== undefined) {
        opts.onEmit(args)
      }
    },
  }
  if (opts.dshPath !== undefined) Object.assign(ctx, {dshPath: opts.dshPath})

  const fire = async (event: string, ...args: unknown[]): Promise<void> => {
    for (const cb of [...(listeners.get(event) ?? [])]) await cb(...args)
  }

  const callRpc = async (endpoint: string, payload: unknown, peerKind = 'owner'): Promise<RpcEnvelope> => {
    const handler = rpcHandlers.get(RPC_CHANNEL)
    if (handler === undefined) throw new Error(`RPC handler not registered for ${RPC_CHANNEL}`)
    return handler(endpoint, payload, new AbortController().signal, {principal: {kind: peerKind}})
  }

  const callRoute = async (urlPath: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(urlPath, 'http://localhost')
    const route = routes.get(url.pathname)
    if (route === undefined) throw new Error(`Fetch route not registered: ${url.pathname}`)
    return route.fetch(new Request(url.href, init))
  }

  return {ctx, services, defaults, listeners, effectDisposers, effectLabels, emitted, rpcHandlers, routes, fire, callRpc, callRoute}
}
