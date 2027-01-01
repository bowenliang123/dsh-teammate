import assert from 'node:assert/strict'
import {act, type ReactElement} from 'react'
import {createRoot} from 'react-dom/client'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import type {DirectoryListingLike, UiWorkspaceClientFace} from '../../src/client/services'
import type {FlowDeps} from '../../src/client/sessionFlows'
import type {TeamStore} from '../../src/client/store'
import type {ZipUploadFileLike} from '../../src/client/zipUpload'
import type {TeamMateApi} from '../../src/shared/api'
import type {SessionBindingDto} from '../../src/shared/types'

export const t = createDictTranslate(en)
export const cleanups: Array<() => Promise<void>> = []

type RootHandle = ReturnType<typeof createRoot>
type RegisterReq = Parameters<TeamMateApi['registerSession']>[0]

export function must<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined)
  return value
}

export function deferred<T>() {
  let resolveFn: (value: T) => void = () => {}
  let rejectFn: (reason: unknown) => void = () => {}
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  return {
    promise,
    resolve: (value: T): void => {
      resolveFn(value)
    },
    reject: (reason: unknown): void => {
      rejectFn(reason)
    },
  }
}

export function clearDialogNodes(): void {
  for (const el of [...document.querySelectorAll('[data-primitive=modal]')]) el.remove()
}

export async function mountNode(node: ReactElement): Promise<{host: HTMLElement; update: (next: ReactElement) => Promise<void>}> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: RootHandle = createRoot(host)
  await act(async () => {
    root.render(node)
  })
  cleanups.push(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  return {
    host,
    update: async (next: ReactElement): Promise<void> => {
      await act(async () => {
        root.render(next)
      })
    },
  }
}

export async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

export function queryEl(selector: string): HTMLElement {
  const el = document.querySelector(selector)
  assert.ok(el !== null, `Missing element: ${selector}`)
  assert.ok(el instanceof HTMLElement)
  return el
}

export function queryOpt(selector: string): HTMLElement | null {
  const el = document.querySelector(selector)
  if (el === null) return null
  assert.ok(el instanceof HTMLElement)
  return el
}

export function queryAll(selector: string): HTMLElement[] {
  const out: HTMLElement[] = []
  for (const el of document.querySelectorAll(selector)) {
    if (el instanceof HTMLElement) out.push(el)
  }
  return out
}

export function inputEl(selector: string): HTMLInputElement {
  const el = document.querySelector(selector)
  assert.ok(el instanceof HTMLInputElement, `Expected input: ${selector}`)
  return el
}

export function selectEl(selector: string): HTMLSelectElement {
  const el = document.querySelector(selector)
  assert.ok(el instanceof HTMLSelectElement, `Expected select: ${selector}`)
  return el
}

export function buttonEl(selector: string): HTMLButtonElement {
  const el = document.querySelector(selector)
  assert.ok(el instanceof HTMLButtonElement, `Expected button: ${selector}`)
  return el
}

export async function clickEl(el: Element): Promise<void> {
  assert.ok(el instanceof HTMLElement)
  await act(async () => {
    el.click()
  })
  await flush()
}

export async function typeText(el: HTMLInputElement, value: string): Promise<void> {
  const d1 = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  const setter: unknown = d1 === undefined ? undefined : Reflect.get(d1, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new Event('input', {bubbles: true}))
  })
  await flush()
}

export async function selectOption(el: HTMLSelectElement, value: string): Promise<void> {
  const d2 = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
  const setter: unknown = d2 === undefined ? undefined : Reflect.get(d2, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new Event('change', {bubbles: true}))
  })
  await flush()
}

export async function setFiles(input: HTMLInputElement, files: File[] | null | undefined): Promise<void> {
  Object.defineProperty(input, 'files', {configurable: true, value: files})
  await act(async () => {
    input.dispatchEvent(new Event('change', {bubbles: true}))
  })
  await flush()
}

export function makeFile(name: string, content: string, relativePath?: string): File {
  const file = new File([content], name, {type: 'application/octet-stream'})
  if (relativePath !== undefined) {
    Object.defineProperty(file, 'webkitRelativePath', {configurable: true, value: relativePath})
  }
  return file
}

export function zipFileLike(name: string, text: string, relativePath?: string): ZipUploadFileLike {
  return {name, ...(relativePath === undefined ? {} : {webkitRelativePath: relativePath}), arrayBuffer: () => Promise.resolve(new TextEncoder().encode(text).buffer)}
}

export function pathSel(path: string): string {
  return `[data-path='${path}']`
}

export function listingOf(path: string, home: string, names: string[], hiddenNames: string[] = []): DirectoryListingLike {
  const parts = path.split('/').filter(part => part !== '')
  const builtCrumbs = parts.map((part, index) => ({name: index === 0 ? 'Home' : part, path: `/${parts.slice(0, index + 1).join('/')}`}))
  const crumbs = builtCrumbs.length === 0 ? [{name: 'Home', path: home}] : builtCrumbs
  return {
    path,
    home,
    crumbs,
    entries: [
      ...names.map(name => ({name, path: `${path === '/' ? '' : path}/${name}`, hidden: false})),
      ...hiddenNames.map(name => ({name, path: `${path === '/' ? '' : path}/${name}`, hidden: true})),
    ],
  }
}

export interface FakeFlowsOptions {
  sessionId?: string
  createImpl?: (opts?: {workspaceId?: string; cwd?: string}) => Promise<string>
  registerImpl?: TeamMateApi['registerSession']
  uiWorkspace?: UiWorkspaceClientFace
  withWorkspaces?: boolean
}

export function makeFlowDeps(opts: FakeFlowsOptions = {}) {
  const createCalls: Array<{workspaceId?: string; cwd?: string}> = []
  const registerCalls: RegisterReq[] = []
  const createImpl = opts.createImpl
  const registerImpl = opts.registerImpl
  const uiWorkspace = opts.uiWorkspace
  const workspaces = opts.withWorkspaces === true ? {list: {getSnapshot: () => ({items: [{workspaceId: 'ws-1', path: '/ws', title: 'WS'}]})}} : undefined
  const flows: FlowDeps = {
    sessions: {
      create: async (createOpts?: {workspaceId?: string; cwd?: string}): Promise<string> => {
        createCalls.push(createOpts ?? {})
        if (createImpl !== undefined) return createImpl(createOpts)
        return opts.sessionId ?? 's-guided'
      },
      retain: () => {
        throw new Error('retain not used')
      },
    },
    api: {
      setSessionMode: () => Promise.reject(new Error('unused mode')),
      registerSession: async req => {
        registerCalls.push(req)
        if (registerImpl !== undefined) return registerImpl(req)
        return {binding: {sessionId: req.sessionId} as unknown as SessionBindingDto}
      },
    },
    ...(uiWorkspace === undefined ? {} : {uiWorkspace}),
    ...(workspaces === undefined ? {} : {workspaces}),
  }
  return {flows, createCalls, registerCalls}
}

export function fakeStore(handler: (req: unknown) => Promise<{slug: string; version: string}>): TeamStore {
  return {createQuickMember: (req: unknown) => handler(req)} as unknown as TeamStore
}

export function noopFn(): void {}

export function collectSpy<T>() {
  const items: T[] = []
  return {
    items,
    push: (item: T): void => {
      items.push(item)
    },
  }
}

export function countSpy() {
  let count = 0
  return {
    get: (): number => count,
    bump: (): void => {
      count += 1
    },
  }
}

const inputProto = HTMLInputElement.prototype as unknown as {attachEvent?: unknown; detachEvent?: unknown}
inputProto.attachEvent = noopFn
inputProto.detachEvent = noopFn
const selectProto = HTMLSelectElement.prototype as unknown as {attachEvent?: unknown; detachEvent?: unknown}
selectProto.attachEvent = noopFn
selectProto.detachEvent = noopFn
