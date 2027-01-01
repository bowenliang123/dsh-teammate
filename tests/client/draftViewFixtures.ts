import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import type {ClientApi} from '../../src/client/api'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import type {SelectionAction} from '../../src/client/selection'
import {TeamStore} from '../../src/client/store'
import type {ChangeItemDto, DraftDetailDto, DraftSummary, FileDiffDto, VersionSummary} from '../../src/shared/types'
import {contextFixture, permissionFixture, promptFixture, SAMPLE_DIFF_LINES} from './changeCardFixtures'
import {makeDraftSummary, makeFakeApi as makeBaseFakeApi, makeMember, makeSseFake, type CallRec} from './storeSpecHelpers'

export {makeMember, type CallRec}

export const t = createDictTranslate(en)

export function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label}`)
  return value
}

export const noop = (): void => {}

export function emptyDiffLoader(): Promise<{files: FileDiffDto[]}> {
  return Promise.resolve({files: []})
}

export function makeFakeApi(overrides: Partial<ClientApi> = {}): {api: ClientApi; calls: CallRec[]} {
  return makeBaseFakeApi(overrides)
}

const stores: TeamStore[] = []
const cleanups: Array<() => Promise<void>> = []

export function setupStore(overrides: Partial<ClientApi> = {}): {store: TeamStore; calls: CallRec[]} {
  const {api, calls} = makeFakeApi(overrides)
  const sse = makeSseFake()
  const store = new TeamStore({api, makeSse: sse.makeSse, now: () => 1_700_000_000_000})
  stores.push(store)
  return {store, calls}
}

export function deferredValue<T>(): {promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void} {
  let resolveFn: ((value: T) => void) | undefined
  let rejectFn: ((reason: unknown) => void) | undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  return {
    promise,
    resolve: value => {
      resolveFn?.(value)
    },
    reject: reason => {
      rejectFn?.(reason)
    },
  }
}

export function itemsFor(prefix: string): ChangeItemDto[] {
  return [
    promptFixture({changeKey: `${prefix}-p`, title: `${prefix} prompt`}),
    contextFixture({changeKey: `${prefix}-c`, title: `${prefix} context`}),
    permissionFixture({changeKey: `${prefix}-k`, title: `${prefix} perm`}),
  ]
}

export function makeFileDiff(path: string): FileDiffDto {
  return {path, oldText: 'old text', newText: 'new text', added: 2, removed: 1, lines: SAMPLE_DIFF_LINES}
}

export function makeDraft(id: string, over: Partial<DraftSummary> = {}): DraftSummary {
  const tmSlug = over.tmSlug ?? 'm1'
  return {
    ...makeDraftSummary(id, tmSlug),
    title: `Draft ${id}`,
    memberTitle: `Member ${tmSlug}`,
    changeSummary: [
      {kind: 'prompt', count: 1},
      {kind: 'context', count: 1},
    ],
    itemCount: 3,
    ...over,
  }
}

export interface DetailOverrides {
  items?: ChangeItemDto[]
  fileDiffs?: FileDiffDto[]
  baseVersion?: string | null
  currentVersion?: string | null
  overlapCount?: number
  tmSlug?: string
}

export function makeDetail(id: string, over: DetailOverrides = {}): DraftDetailDto {
  const items = over.items ?? itemsFor(id)
  const tmSlug = over.tmSlug ?? 'm1'
  const baseVersion = over.baseVersion === undefined ? '1.0.0' : over.baseVersion
  const currentVersion = over.currentVersion === undefined ? '1.0.0' : over.currentVersion
  return {
    meta: {id, kind: 'train', tmSlug, title: `Draft ${id}`, sourceSessionId: null, sourceSessionTitle: null, baseVersion, createdAt: 1, updatedAt: 2},
    currentVersion,
    memberTitle: `Member ${tmSlug}`,
    memberHue: 'celadon',
    items,
    fileDiffs: over.fileDiffs ?? [makeFileDiff('TEAMMATE.md'), makeFileDiff('skills/review/SKILL.md')],
    stats: {itemCount: items.length, added: 4, removed: 2, overlapCount: over.overlapCount ?? 0},
    suggestedVersion: '1.1.0',
  }
}

export function makeVersion(version: string, over: Partial<VersionSummary> = {}): VersionSummary {
  return {version, note: `Note ${version}`, origin: 'training', createdAt: 100, current: false, avg: 8.5, ratedCount: 4, taskCount: 6, prevRatedAvg: 8, delta: 0.5, ...over}
}

export async function mountNode(node: ReactElement): Promise<{host: HTMLElement; root: Root; rerender: (next: ReactElement) => Promise<void>}> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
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
    root,
    rerender: async next => {
      await act(async () => {
        root.render(next)
      })
    },
  }
}

export async function settle(ticks = 24): Promise<void> {
  await act(async () => {
    for (let i = 0; i < ticks; i += 1) {
      await Promise.resolve()
    }
  })
}

export async function click(el: Element): Promise<void> {
  if (!(el instanceof HTMLElement)) throw new Error('Expected HTMLElement')
  await act(async () => {
    el.click()
  })
}

export async function typeInto(el: HTMLInputElement, value: string): Promise<void> {
  const view = must(el.ownerDocument.defaultView, 'view')
  const d = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')
  const setter: unknown = d === undefined ? undefined : Reflect.get(d, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  await act(async () => {
    Reflect.apply(setter, el, [value])
    el.dispatchEvent(new view.Event('input', {bubbles: true}))
    await Promise.resolve()
  })
}

export function byRole(scope: ParentNode, role: string): HTMLElement {
  return must(scope.querySelector<HTMLElement>(`[data-role="${role}"]`), `data-role=${role}`)
}

export function allByRole(scope: ParentNode, role: string): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(`[data-role="${role}"]`)]
}

export function asButton(el: Element): HTMLButtonElement {
  if (!(el instanceof HTMLButtonElement)) throw new Error('Expected button')
  return el
}

export function roleButton(scope: ParentNode, role: string): HTMLButtonElement {
  return asButton(byRole(scope, role))
}

export function buttonWithText(text: string, scope: ParentNode = document.body): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(b => (b.textContent ?? '').trim() === text)
  return must(found ? asButton(found) : undefined, `button ${text}`)
}

export function dialogs(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')]
}

export function lastDialog(): HTMLElement {
  return must(dialogs().at(-1), 'open dialog')
}

export async function cleanupAll(): Promise<void> {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  while (stores.length > 0) {
    const s = stores.pop()
    if (s !== undefined) s.dispose()
  }
  for (const el of [...document.querySelectorAll('[role="dialog"]')]) el.remove()
}

export function detailByRequest(req: {draftId: string}): Promise<DraftDetailDto> {
  return Promise.resolve(makeDetail(req.draftId))
}

export async function dispatchAct(store: TeamStore, action: SelectionAction): Promise<void> {
  await act(async () => {
    store.dispatchSelection(action)
  })
}

export async function setAllKeysAct(store: TeamStore, draftId: string, selected: boolean): Promise<void> {
  await act(async () => {
    store.setAllDraftKeys(draftId, selected)
  })
}

export function recorder<T>(): {items: T[]; push: (item: T) => void} {
  const items: T[] = []
  return {
    items,
    push: item => {
      items.push(item)
    },
  }
}

export function draftListResult(items: DraftSummary[]): {items: DraftSummary[]; stats: {draftCount: number; teammateCount: number; itemCount: number}} {
  const slugs = new Set<string>()
  let itemCount = 0
  for (const d of items) {
    slugs.add(d.tmSlug)
    itemCount += d.itemCount
  }
  return {items, stats: {draftCount: items.length, teammateCount: slugs.size, itemCount}}
}
export function listOf(items: DraftSummary[]): () => Promise<ReturnType<typeof draftListResult>> {
  return () => Promise.resolve(draftListResult(items))
}
export function elWithData(scope: ParentNode, role: string, attr: string, value: string): HTMLElement {
  return must(
    allByRole(scope, role).find(el => el.getAttribute(attr) === value),
    `${role} ${attr}=${value}`,
  )
}
