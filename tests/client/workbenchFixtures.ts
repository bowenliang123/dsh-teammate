import assert from 'node:assert/strict'
import {act, createElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import type {ClientApi} from '../../src/client/api'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {DefaultPortal, type PortalComp} from '../../src/client/popover'
import type {RemoteResultLike, SessionsClientFace, SessionRefLike, UiWorkspaceClientFace} from '../../src/client/services'
import type {FlowDeps} from '../../src/client/sessionFlows'
import {TeamStore} from '../../src/client/store'
import {TrainingWorkbench, type TrainingWorkbenchProps} from '../../src/client/views/TrainingWorkbench'
import type {DraftDetailDto, FileDiffDto, SessionBindingDto, TranscriptPage, WorkbenchDto} from '../../src/shared/types'
import {promptFixture} from './changeCardFixtures'
import {makeBinding, makeFakeApi, makeTranscriptPage, type CallRec} from './storeSpecHelpers'

const legacyEventProto = HTMLElement.prototype as unknown as {attachEvent?: (name: string, fn: unknown) => void; detachEvent?: (name: string, fn: unknown) => void}
const noopLegacyEvent = (): void => {}
legacyEventProto.attachEvent = noopLegacyEvent
legacyEventProto.detachEvent = noopLegacyEvent

export const OK_RESULT: RemoteResultLike = {ok: true}
export const t = createDictTranslate(en)

const okResultPromise: () => Promise<RemoteResultLike> = () => Promise.resolve(OK_RESULT)

export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason: unknown) => void
}

export function deferred<T>(): Deferred<T> {
  let resolveFn: ((value: T) => void) | undefined
  let rejectFn: ((reason: unknown) => void) | undefined
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res
    rejectFn = rej
  })
  return {
    promise,
    resolve: value => {
      if (resolveFn !== undefined) resolveFn(value)
    },
    reject: reason => {
      if (rejectFn !== undefined) rejectFn(reason)
    },
  }
}

export function makeFileDiff(path = 'skills/log-check/SKILL.md'): FileDiffDto {
  return {
    path,
    oldText: 'old line',
    newText: 'new line',
    added: 1,
    removed: 1,
    lines: [
      {kind: 'ctx', on: 1, nn: 1, text: 'context line'},
      {kind: 'pair', on: 2, nn: 2, text: 'new line', oldText: 'old line', newText: 'new line'},
    ],
  }
}

export function makeDraft(id = 'draft-1', tmSlug = 'alpha', over: Partial<DraftDetailDto> = {}): DraftDetailDto {
  const items = over.items ?? [
    promptFixture({changeKey: `${id}-k1`, title: 'Prompt delivery rule', subPath: 'units/delivery.md'}),
    {
      changeKey: `${id}-k2`,
      kind: 'permission' as const,
      op: 'modify' as const,
      title: 'Tool permission bash',
      subPath: null,
      stats: {added: 1, removed: 0},
      overlap: false,
      baseText: null,
      currentText: null,
      lines: [],
      tool: 'bash',
      fromText: 'a',
      toText: 'b',
      toAllowed: true,
    },
  ]
  const base: DraftDetailDto = {
    meta: {id, kind: 'train', tmSlug, title: `Draft ${id}`, sourceSessionId: null, sourceSessionTitle: null, baseVersion: '1.0.0', createdAt: 1, updatedAt: 2},
    currentVersion: '1.0.0',
    memberTitle: 'Alpha Coach',
    memberHue: 'celadon',
    items,
    fileDiffs: [],
    stats: {itemCount: items.length, added: 2, removed: 1, overlapCount: 0},
    suggestedVersion: '1.1.0',
  }
  return {...base, ...over}
}

export function makeWb(sessionId = 'sess-1', tmSlug = 'alpha', draft: DraftDetailDto | null = null, archived = false, bindingOver: Partial<SessionBindingDto> = {}): WorkbenchDto {
  return {binding: {...makeBinding(sessionId, tmSlug), title: `Session ${sessionId}`, ...bindingOver}, activeDraft: draft, archived}
}

export interface StoreHandle {
  store: TeamStore
  calls: CallRec[]
  state: {workbench: WorkbenchDto; page: TranscriptPage; bindings: SessionBindingDto[]}
}

export function makeStoreHandle(overrides: {workbench?: WorkbenchDto; page?: TranscriptPage; bindings?: SessionBindingDto[]; api?: Partial<ClientApi>} = {}): StoreHandle {
  const initialWb = overrides.workbench ?? makeWb()
  const sessionId = initialWb.binding?.sessionId ?? 'sess-1'
  const tmSlug = initialWb.binding?.tmSlug ?? 'alpha'
  const state = {workbench: initialWb, page: overrides.page ?? makeTranscriptPage([]), bindings: overrides.bindings ?? [makeBinding(sessionId, tmSlug)]}
  const custom: Partial<ClientApi> = {
    getWorkbench: () => Promise.resolve(state.workbench),
    readTranscript: () => Promise.resolve(state.page),
    getSessionBindings: () => Promise.resolve({bindings: state.bindings}),
    getDraft: req => {
      const active = state.workbench.activeDraft
      if (active === null) return Promise.resolve(makeDraft(req.draftId, tmSlug))
      if (active.meta.id === req.draftId) return Promise.resolve(active)
      return Promise.resolve(makeDraft(req.draftId, tmSlug))
    },
    discardDraft: () => Promise.resolve({discarded: true as const, tmSlug}),
    ...overrides.api,
  }
  const {api, calls} = makeFakeApi(custom)
  const store = new TeamStore({api})
  storesToDispose.push(store)
  return {store, calls, state}
}

export interface FakeSessionsHandle {
  sessions: SessionsClientFace
  retained: string[]
  released: string[]
  prompts: Array<{text: string; mode: string}>
}

export function makeFakeSessions(promptFn: (text: string) => Promise<RemoteResultLike> = okResultPromise): FakeSessionsHandle {
  const retained: string[] = []
  const released: string[] = []
  const prompts: Array<{text: string; mode: string}> = []
  const sessions: SessionsClientFace = {
    create: () => Promise.resolve('unused-created'),
    retain: id => {
      retained.push(id)
      const ref: SessionRefLike = {
        sessionId: id,
        binding: {
          session: {
            prompt: (content, mode) => {
              const first = content.at(0)
              prompts.push({text: first?.type === 'text' ? first.text : '', mode})
              return promptFn(first?.text ?? '')
            },
            rename: okResultPromise,
          },
        },
        ready: Promise.resolve(OK_RESULT),
        release: () => {
          released.push(id)
        },
      }
      return ref
    },
  }
  return {sessions, retained, released, prompts}
}

export function makeUiWorkspaceSpy(): {ui: UiWorkspaceClientFace; opened: string[]} {
  const opened: string[] = []
  return {
    opened,
    ui: {
      openSession: id => {
        opened.push(id)
      },
      listDirectory: () => Promise.resolve({path: '/', home: '/', crumbs: [], entries: []}),
    },
  }
}

export function makeFlows(sessions: SessionsClientFace, uiWorkspace?: UiWorkspaceClientFace): FlowDeps {
  return {
    sessions,
    ...(uiWorkspace !== undefined ? {uiWorkspace} : {}),
    api: {setSessionMode: req => Promise.resolve({mode: req.mode, locked: false, roleKind: 'normal'}), registerSession: req => Promise.resolve({binding: makeBinding(req.sessionId, req.tmSlug)})},
  }
}

const mounted: Array<{host: HTMLElement; root: Root}> = []
const storesToDispose: TeamStore[] = []

export interface MountedView {
  host: HTMLElement
  root: Root
}

export async function runInAct(fn: () => void): Promise<void> {
  await act(async () => {
    fn()
    await Promise.resolve()
  })
}

export async function flushAct(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 14; i += 1) await Promise.resolve()
  })
}

async function unmountItem(item: {host: HTMLElement; root: Root}): Promise<void> {
  await act(async () => {
    item.root.unmount()
  })
  item.host.remove()
}

export async function cleanupWorkbenchTests(): Promise<void> {
  while (mounted.length > 0) {
    const item = mounted.pop()
    if (item !== undefined) await unmountItem(item)
  }
  while (storesToDispose.length > 0) {
    const s = storesToDispose.pop()
    if (s !== undefined) s.dispose()
  }
}

export function makeProps(store: TeamStore, sessionId: string, over: Partial<TrainingWorkbenchProps> = {}): TrainingWorkbenchProps {
  const flows = over.flows ?? makeFlows(makeFakeSessions().sessions)
  const portal: PortalComp = over.portal ?? DefaultPortal
  return {store, t: over.t ?? t, portal, flows, sessionId: over.sessionId ?? sessionId}
}

export async function mountWb(props: TrainingWorkbenchProps): Promise<MountedView> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const item = {host, root}
  mounted.push(item)
  await act(async () => {
    root.render(createElement(TrainingWorkbench, props))
  })
  await flushAct()
  return item
}

export async function rerenderWb(item: MountedView, props: TrainingWorkbenchProps): Promise<void> {
  await act(async () => {
    item.root.render(createElement(TrainingWorkbench, props))
  })
  await flushAct()
}

export async function unmountWb(item: MountedView): Promise<void> {
  await unmountItem(item)
  const idx = mounted.findIndex(m => m.root === item.root)
  if (idx >= 0) mounted.splice(idx, 1)
}

export async function clickEl(el: Element | null): Promise<void> {
  assert.ok(el instanceof HTMLElement, `expected HTMLElement, got ${el === null ? 'null' : el.nodeName}`)
  await act(async () => {
    el.click()
  })
  await flushAct()
}

export function mustQuery<T extends Element = HTMLElement>(scope: ParentNode, selector: string): T {
  const el = scope.querySelector<T>(selector)
  assert.ok(el !== null, `missing selector ${selector}`)
  return el
}

export function byTestId(id: string, scope: ParentNode = document): HTMLElement {
  return mustQuery(scope, `[data-testid="${id}"]`)
}

export function byTestIdOrNull(id: string, scope: ParentNode = document): HTMLElement | null {
  return scope.querySelector<HTMLElement>(`[data-testid="${id}"]`)
}

export function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(b => (b.textContent ?? '').trim() === text)
  assert.ok(found instanceof HTMLButtonElement, `missing button ${text}`)
  return found
}

export async function inputText(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await flushAct()
}

export async function selectValue(el: HTMLSelectElement, value: string): Promise<void> {
  const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new Event('change', {bubbles: true}))
  })
  await flushAct()
}

export async function pressKey(el: Element | Document, init: {key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number}): Promise<void> {
  const ev = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    key: init.key,
    ...(init.shiftKey === undefined ? {} : {shiftKey: init.shiftKey}),
    ...(init.isComposing === undefined ? {} : {isComposing: init.isComposing}),
  })
  if (init.keyCode !== undefined) Object.defineProperty(ev, 'keyCode', {value: init.keyCode})
  await act(async () => {
    el.dispatchEvent(ev)
  })
  await flushAct()
}

export async function fireScroll(el: HTMLElement, scrollTop: number): Promise<void> {
  await act(async () => {
    el.scrollTop = scrollTop
    el.dispatchEvent(new Event('scroll', {bubbles: false}))
  })
  await flushAct()
}
