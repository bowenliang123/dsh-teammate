import assert from 'node:assert/strict'
import {act, type ReactElement} from 'react'
import type {ClientApi} from '../../src/client/api'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import type {ClientCtx, ConversationClientFace, RemoteResultLike, SessionsClientFace, SessionRefLike, SlotRegistration, SlotsService, UiWorkspaceClientFace} from '../../src/client/services'
import type {FlowDeps} from '../../src/client/sessionFlows'
import {RPC_ENDPOINTS, type TeamMateApi} from '../../src/shared/api'
import type {MemberDetailDto, SessionBindingDto} from '../../src/shared/types'
import {richHome} from './homeTaskFixtures'
import {flush, makeBinding, makeDraftSummary, makeFakeApi, makeMember, makeSummary} from './storeSpecHelpers'

const legacyProto = HTMLElement.prototype as unknown as {attachEvent?: (name: string, fn: unknown) => void; detachEvent?: (name: string, fn: unknown) => void}
const noopLegacy = (): void => {}
legacyProto.attachEvent = noopLegacy
legacyProto.detachEvent = noopLegacy

export function richDetail(slug: string, over: Partial<MemberDetailDto> = {}): MemberDetailDto {
  const base = makeMember(slug)
  return {
    ...base,
    summary: {
      ...base.summary,
      title: `${slug} Expert`,
      tags: ['review', 'ts'],
      model: 'deepseek-v4',
      reasoningEffort: 'high',
      avg: 9.1,
      hasCustomAvatar: true,
      hasLocalResources: true,
      openDraftCount: over.openDrafts?.length ?? 0,
    },
    resumeBody: `# Resume ${slug}\n\nProfile body text`,
    frontMatter: {name: `${slug}-pkg`, title: `${slug} Expert`, summary: 's', version: '1.0.0', hue: 'celadon', tags: ['review', 'ts'], model: 'deepseek-v4', reasoningEffort: 'high'},
    prompts: [
      {file: 'prompts/10-role.md', slug: 'role', title: 'Role prompt', order: 10, text: 'You are a careful reviewer.'},
      {file: 'prompts/20-style.md', slug: 'style', title: 'Style prompt', order: 20, text: 'Be concise and precise.'},
    ],
    contextFiles: [{file: 'context/guide.md', slug: 'guide', text: 'Project context body'}],
    skills: [
      {name: 'code-review', description: 'Review code thoroughly', whenToUse: 'On every diff', path: 'skills/code-review/SKILL.md'},
      {name: 'lint-check', description: 'Lint helper', whenToUse: null, path: 'skills/lint-check/SKILL.md'},
    ],
    resources: [
      {name: 'Logo', kind: 'file', target: 'assets/logo.png', usage: 'Brand asset', mode: 'preload', bundled: true, exists: true, resolvedPath: '/pkg/assets/logo.png'},
      {name: 'Docs dir', kind: 'dir', target: 'docs', usage: 'Reference docs', mode: 'on-demand', bundled: true, exists: false, resolvedPath: null},
      {name: 'Spec site', kind: 'url', target: 'https://example.test/spec', usage: 'External spec', mode: 'on-demand', bundled: false, exists: true, resolvedPath: null},
    ],
    permissions: {allow: ['read_file', 'grep'], deny: ['bash']},
    versions: [
      {version: '1.0.0', note: 'current', origin: 'train', createdAt: 20, current: true, avg: 9.1, ratedCount: 2, taskCount: 2, prevRatedAvg: 8.5, delta: 0.6},
      {version: '0.9.0', note: 'init', origin: 'create', createdAt: 10, current: false, avg: 8.5, ratedCount: 2, taskCount: 3, prevRatedAvg: null, delta: null},
    ],
    validationWarnings: ['Missing optional resource docs'],
    packagePath: `/packages/${slug}`,
    ...over,
  }
}

export interface FakeFlowsOptions {
  api: ClientApi
  sessionIds?: string[]
  createError?: unknown
  draftInitStatus?: string
  withUiWorkspace?: boolean
  withConversation?: boolean
}

export interface FakeFlowsBundle {
  flows: FlowDeps
  openSessionCalls: string[]
  createdOpts: unknown[]
  released: () => number
}

export function makeSessionFlows(opts: FakeFlowsOptions): FakeFlowsBundle {
  const ids = [...(opts.sessionIds ?? ['sess-101', 'sess-102', 'sess-103'])]
  const createdOpts: unknown[] = []
  const openSessionCalls: string[] = []
  let releaseCount = 0
  const okResult: RemoteResultLike = {ok: true}
  const sessions: SessionsClientFace = {
    create: createOpts => {
      createdOpts.push(createOpts)
      if (opts.createError !== undefined) return Promise.reject(opts.createError)
      const next = ids.length > 0 ? (ids.shift() ?? 'sess-fallback') : 'sess-fallback'
      return Promise.resolve(next)
    },
    retain: (id): SessionRefLike => ({
      sessionId: id,
      binding: {session: {prompt: () => Promise.resolve(okResult), rename: () => Promise.resolve(okResult)}},
      ready: Promise.resolve({}),
      release: () => {
        releaseCount += 1
      },
    }),
  }
  const uiWorkspace: UiWorkspaceClientFace = {
    openSession: id => {
      openSessionCalls.push(id)
    },
    listDirectory: () => Promise.resolve({path: '/', home: '/', crumbs: [], entries: []}),
  }
  const conversation: ConversationClientFace = {input: {requestDraftInitialization: () => opts.draftInitStatus ?? 'applied'}}
  const flows: FlowDeps = {sessions, api: opts.api, ...(opts.withUiWorkspace === false ? {} : {uiWorkspace}), ...(opts.withConversation === false ? {} : {conversation})}
  return {flows, openSessionCalls, createdOpts, released: () => releaseCount}
}

export async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 4; i += 1) {
      await flush()
    }
  })
}

export async function pressKeyOn(el: Element, key: string): Promise<void> {
  assert.ok(el instanceof HTMLElement, 'expected element for keydown')
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true}))
    await flush()
  })
}

export async function fireError(el: Element): Promise<void> {
  assert.ok(el instanceof HTMLElement, 'expected element for error event')
  await act(async () => {
    el.dispatchEvent(new Event('error', {bubbles: false}))
    await flush()
  })
}

export function mustQuery<T extends Element = HTMLElement>(scope: ParentNode, selector: string): T {
  const el = scope.querySelector<T>(selector)
  assert.ok(el !== null, `missing selector: ${selector}`)
  return el
}

export function docQuery(selector: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(selector)
  assert.ok(el !== null, `missing document selector: ${selector}`)
  return el
}

export function draftWithSource(id: string, tmSlug: string, sourceSessionId: string) {
  return {...makeDraftSummary(id, tmSlug), sourceSessionId, sourceSessionTitle: `Source ${sourceSessionId}`}
}

export function memberSummaryFor(slug: string) {
  return {...makeSummary(slug), title: `${slug} Expert`, tags: ['review'], hasCustomAvatar: true, hasLocalResources: true}
}

export interface FakeHostState {
  createError: unknown
  draftInitStatus: string
  nextSessionSeq: number
  liveSnapshot: {byId: Record<string, unknown>}
  importResult: {slug: string; version: string}
}

export interface RegisteredSlotEntry {
  reg: SlotRegistration
  comp: (props: never) => ReactElement
}

export interface FakeHostStats {
  localeDisposes: number
  slotDisposes: number
  injectDisposes: number
  sseCancels: number
  sseAborts: number
  importFetchCalls: number
}

export interface FakeHostBundle {
  ctx: ClientCtx
  state: FakeHostState
  stats: FakeHostStats
  cleanups: Array<() => void>
  labels: string[]
  localeRegs: Array<{ns: string; dicts: unknown}>
  injectedNames: string[]
  registrations: RegisteredSlotEntry[]
  rpcCalls: Array<{channel: string; endpoint: string; payload: unknown}>
  openedNative: string[]
  prefillPrompts: string[]
  fakeApi: ClientApi
  apiCalls: ReturnType<typeof makeFakeApi>['calls']
  disposeEffects: () => void
  restoreFetch: () => void
}

export function makeFakeHostCtx(opts: {minimal?: boolean; apiOverrides?: Partial<ClientApi>} = {}): FakeHostBundle {
  const state: FakeHostState = {
    createError: undefined,
    draftInitStatus: 'applied',
    nextSessionSeq: 0,
    liveSnapshot: {byId: {'sess-tr-1': {title: 'Live training title', running: true, updatedAt: 1000}}},
    importResult: {slug: 'imported-member', version: '1.0.0'},
  }
  const stats: FakeHostStats = {localeDisposes: 0, slotDisposes: 0, injectDisposes: 0, sseCancels: 0, sseAborts: 0, importFetchCalls: 0}
  const cleanups: Array<() => void> = []
  const labels: string[] = []
  const localeRegs: Array<{ns: string; dicts: unknown}> = []
  const injectedNames: string[] = []
  const registrations: RegisteredSlotEntry[] = []
  const rpcCalls: Array<{channel: string; endpoint: string; payload: unknown}> = []
  const openedNative: string[] = []
  const prefillPrompts: string[] = []
  const translate = createDictTranslate(en)

  const okResult: RemoteResultLike = {ok: true}
  const draftItems = [draftWithSource('d1', 'alpha', 'sess-src-alpha'), draftWithSource('d-linked', 'beta', 'sess-chat-1')]
  const bindings: SessionBindingDto[] = [
    {...makeBinding('sess-tr-1', 'beta'), title: 'Beta training session', acceptedVersions: ['1.0.0'], lastActivityAt: 50},
    {...makeBinding('sess-chat-1', 'beta'), kind: 'chat', title: 'Beta chat session', activeDraftId: 'd-linked', lastActivityAt: 60},
  ]
  const fakeApiBundle = makeFakeApi({
    getOverview: () => Promise.resolve(richHome()),
    getMember: req => Promise.resolve(richDetail(req.slug)),
    listDrafts: () => Promise.resolve({items: draftItems, stats: {draftCount: 2, teammateCount: 2, itemCount: 4}}),
    getSessionBindings: () => Promise.resolve({bindings}),
    ...opts.apiOverrides,
  })
  const fakeApi = fakeApiBundle.api
  const endpointMap = new Map<string, keyof TeamMateApi>()
  for (const key of Object.keys(RPC_ENDPOINTS) as Array<keyof TeamMateApi>) endpointMap.set(RPC_ENDPOINTS[key], key)

  const rpcCall = (channel: string, endpoint: string, payload: unknown): Promise<unknown> => {
    rpcCalls.push({channel, endpoint, payload})
    const method = endpointMap.get(endpoint)
    if (method === undefined) return Promise.resolve({ok: false, error: {code: 'tm/unknown', message: endpoint}})
    const fn = fakeApi[method] as (req: never) => Promise<unknown>
    return fn(payload as never).then(
      value => ({ok: true, value}),
      (err: unknown) => ({ok: false, error: {code: 'tm/test', message: err instanceof Error ? err.message : 'Request failed'}}),
    )
  }

  const origFetch = globalThis.fetch
  const fetchStub = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (init?.method === 'POST' || url.includes('/import')) {
      stats.importFetchCalls += 1
      return Promise.resolve(new Response(JSON.stringify({ok: true, value: state.importResult}), {status: 200, headers: {'content-type': 'application/json'}}))
    }
    const sig = init?.signal
    sig?.addEventListener('abort', () => {
      stats.sseAborts += 1
    })
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"type":"ready"}\n\n'))
      },
      cancel() {
        stats.sseCancels += 1
      },
    })
    return Promise.resolve(new Response(stream, {status: 200, headers: {'content-type': 'text/event-stream'}}))
  }
  globalThis.fetch = fetchStub as typeof fetch

  const slots: SlotsService = {
    inject: (name, callback) => {
      injectedNames.push(name)
      const inner = callback()
      return () => {
        stats.injectDisposes += 1
        inner()
      }
    },
    register: (reg, component) => {
      registrations.push({reg, comp: component})
      return () => {
        stats.slotDisposes += 1
      }
    },
  }

  const sessions: SessionsClientFace & {list: {subscribe: (cb: () => void) => () => void; getSnapshot: () => {byId: Record<string, unknown>}}} = {
    create: () => {
      if (state.createError !== undefined) return Promise.reject(state.createError)
      state.nextSessionSeq += 1
      return Promise.resolve(`host-sess-${state.nextSessionSeq}`)
    },
    retain: (id): SessionRefLike => ({
      sessionId: id,
      binding: {session: {prompt: () => Promise.resolve(okResult), rename: () => Promise.resolve(okResult)}},
      ready: Promise.resolve({}),
      release: noopLegacy,
    }),
    list: {subscribe: () => noopLegacy, getSnapshot: () => state.liveSnapshot},
  }
  const uiWorkspace: UiWorkspaceClientFace = {
    openSession: id => {
      openedNative.push(id)
    },
    listDirectory: path => Promise.resolve({path: path ?? '/', home: '/', crumbs: [], entries: []}),
  }
  const conversation: ConversationClientFace = {
    input: {
      requestDraftInitialization: (_binding, o) => {
        prefillPrompts.push(o.prompt)
        return state.draftInitStatus
      },
    },
  }
  const services: Record<string, unknown> = opts.minimal
    ? {}
    : {connection: {rpc: {call: rpcCall}}, sessions, uiWorkspace, workspaces: {list: {getSnapshot: () => ({items: [{workspaceId: 'ws-1', path: '/ws', title: 'Workspace'}]})}}, conversation}

  const ctx: ClientCtx = {
    get: name => services[name],
    effect: (fn, label) => {
      const out = fn()
      if (typeof out === 'function') cleanups.push(out as () => void)
      if (label !== undefined) labels.push(label)
      return out
    },
    slots,
    locale: {
      register: (ns, dicts) => {
        localeRegs.push({ns, dicts})
        return () => {
          stats.localeDisposes += 1
        }
      },
      bind: () => translate,
    },
  }

  return {
    ctx,
    state,
    stats,
    cleanups,
    labels,
    localeRegs,
    injectedNames,
    registrations,
    rpcCalls,
    openedNative,
    prefillPrompts,
    fakeApi,
    apiCalls: fakeApiBundle.calls,
    disposeEffects: () => {
      while (cleanups.length > 0) {
        const fn = cleanups.pop()
        if (fn !== undefined) fn()
      }
    },
    restoreFetch: () => {
      globalThis.fetch = origFetch
    },
  }
}
