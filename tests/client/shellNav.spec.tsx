// @vitest-environment jsdom
import {spyOn} from 'bun:test'
import assert from 'node:assert/strict'
import {unzipSync} from 'fflate'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import type {ClientApi} from '../../src/client/api'
import {TopBar, loadUploadZipBytes, topbarCrumbKey, topbarDetailText, type TopBarProps} from '../../src/client/components/TopBar'
import {cssMap} from '../../src/client/cssMap'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import ja from '../../src/client/locales/ja'
import type {PortalComp} from '../../src/client/popover'
import type {MainView} from '../../src/client/selection'
import type {SessionsClientFace, UiWorkspaceClientFace} from '../../src/client/services'
import type {FlowDeps} from '../../src/client/sessionFlows'
import {TeamStore} from '../../src/client/store'
import {NavColumn, buildNavSessionRows, parseNavWidth, type LiveSessionSummary, type NavColumnProps} from '../../src/client/views/NavColumn'
import type {ZipUploadFileLike} from '../../src/client/zipUpload'
import type {HomeData, SessionBindingDto, TeammateSummary} from '../../src/shared/types'
import topCssMod from '../../src/client/styles/topbar.module.css'

const t = createDictTranslate(en)
const topCss = cssMap(topCssMod)
const NOW = Date.now()
const cleanups: Array<() => Promise<void>> = []
const noopFn = (): void => {}

const portal: PortalComp = ({children}) => <div data-testid="test-portal">{children}</div>

function member(partial: Partial<TeammateSummary> & {slug: string; title: string}): TeammateSummary {
  return {
    summary: `${partial.title} summary`,
    hue: 'celadon',
    version: '1.0.0',
    tags: [],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: null,
    ratedCount: 0,
    taskCount: 0,
    updatedAt: NOW - 10_000,
    ...partial,
  }
}

function teammatesFixture(): TeammateSummary[] {
  return [
    member({slug: 'alpha', title: 'Alpha Dev', summary: 'TypeScript and API specialist', hue: 'celadon', tags: ['api', 'typescript'], openDraftCount: 2, openDraftItemCount: 4, avg: 9.4}),
    member({slug: 'beta', title: 'Beta Writer', summary: 'Docs and release notes', hue: 'ochre', tags: ['docs'], avg: 8.5}),
    member({slug: 'gamma', title: 'Gamma Ops', summary: 'Incident and infra runbooks', hue: 'terracotta', tags: ['ops'], openDraftCount: 1}),
    member({slug: 'delta', title: 'Delta Design', summary: 'Visual systems', hue: 'iris', tags: ['ui'], avg: 9.8}),
  ]
}

function binding(partial: Partial<SessionBindingDto> & {sessionId: string; tmSlug: string}): SessionBindingDto {
  return {
    kind: 'training',
    purpose: 'train',
    title: `Session ${partial.sessionId}`,
    activeDraftId: null,
    acceptedVersions: [],
    createdAt: NOW - 60_000,
    lastActivityAt: NOW - 120_000,
    live: true,
    memberDeleted: false,
    ...partial,
  }
}

function bindingsFixture(): SessionBindingDto[] {
  return [
    binding({sessionId: 'sess-t1', tmSlug: 'alpha', kind: 'training', title: 'Refine timeout rules', lastActivityAt: NOW - 120_000}),
    binding({sessionId: 'sess-c1', tmSlug: 'beta', kind: 'chat', title: 'Release notes chat', lastActivityAt: NOW - 7_200_000}),
    binding({sessionId: 'sess-t2', tmSlug: 'ghost-slug', kind: 'training', title: '', lastActivityAt: NOW - 2 * 86_400_000, live: false, memberDeleted: true}),
  ]
}

function overviewFixture(members = teammatesFixture()): HomeData {
  const drafts = 4
  return {
    teammates: members,
    stats: {
      teammateCount: members.length,
      draftBatchCount: members.reduce((acc, m) => acc + m.openDraftCount, 0) || drafts,
      draftItemCount: 5,
      totalTaskCount: 20,
      ratedTaskCount: 10,
      weightedAvg: 9.1,
      sparkScores: [8, 9],
    },
    recentDrafts: [],
    topTasks: [],
    boardRows: [],
  }
}

interface FakeApiHandles {
  api: ClientApi
  overviewCalls: () => number
  registered: Array<{sessionId: string; tmSlug: string; kind: 'training' | 'chat'; title: string}>
}

function makeFakeApi(opts?: {overview?: HomeData; bindings?: SessionBindingDto[]}): FakeApiHandles {
  let overviewCalls = 0
  const registered: Array<{sessionId: string; tmSlug: string; kind: 'training' | 'chat'; title: string}> = []
  const home = opts?.overview ?? overviewFixture()
  const binds = opts?.bindings ?? bindingsFixture()
  const base: Record<string, unknown> = {
    getOverview: async (): Promise<HomeData> => {
      overviewCalls += 1
      return home
    },
    listDrafts: async () => ({items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}}),
    getSessionBindings: async () => ({bindings: binds}),
    registerSession: async (req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string}) => {
      registered.push({sessionId: req.sessionId, tmSlug: req.tmSlug, kind: req.kind, title: req.title})
      return {binding: binding({sessionId: req.sessionId, tmSlug: req.tmSlug, kind: req.kind, title: req.title})}
    },
    setSessionMode: async (req: {sessionId: string; mode: string}) => ({mode: req.mode, locked: false, roleKind: 'normal'}),
  }
  const target: Record<string, unknown> = {...base}
  const proxy = new Proxy(target, {
    get(obj, key) {
      if (typeof key === 'string' && key in obj) return obj[key]
      return async (): Promise<never> => {
        throw new Error(`Unexpected API call: ${typeof key === 'string' ? key : 'symbol'}`)
      }
    },
  })
  return {api: proxy as unknown as ClientApi, overviewCalls: () => overviewCalls, registered}
}

function makeStore(fake: FakeApiHandles = makeFakeApi()): TeamStore {
  const store = new TeamStore({api: fake.api, makeSse: () => ({start: () => {}, dispose: () => {}}), now: () => NOW})
  cleanups.push(async () => {
    store.dispose()
  })
  return store
}

interface FakeFlows extends FlowDeps {
  openedChats: string[]
  createCalls: number
  registered: Array<{sessionId: string; tmSlug: string}>
}

function makeFlows(opts?: {createError?: unknown; prefillStatus?: string; omitConversation?: boolean; omitWorkspace?: boolean}): FakeFlows {
  const state = {counter: 0, openedChats: [] as string[], createCalls: 0}
  const sessions: SessionsClientFace = {
    create: async () => {
      state.createCalls += 1
      if (opts?.createError !== undefined) return Promise.reject(opts.createError)
      state.counter += 1
      return `new-sess-${state.counter}`
    },
    retain: (id: string) => ({
      sessionId: id,
      binding: {session: {prompt: async () => ({ok: true as const}), rename: async () => ({ok: true as const})}},
      ready: Promise.resolve({}),
      release: () => {},
    }),
  }
  const uiWorkspace: UiWorkspaceClientFace = {
    openSession: id => {
      state.openedChats.push(id)
    },
    listDirectory: async () => ({path: '/', home: '/', crumbs: [], entries: []}),
  }
  const registered: Array<{sessionId: string; tmSlug: string}> = []
  const flows: FakeFlows = {
    sessions,
    api: {
      setSessionMode: async req => ({mode: req.mode, locked: false, roleKind: 'normal'}),
      registerSession: async req => {
        registered.push({sessionId: req.sessionId, tmSlug: req.tmSlug})
        return {binding: binding({sessionId: req.sessionId, tmSlug: req.tmSlug, kind: req.kind, title: req.title})}
      },
    },
    ...(opts?.omitWorkspace === true ? {} : {uiWorkspace}),
    ...(opts?.omitConversation === true ? {} : {conversation: {input: {requestDraftInitialization: () => opts?.prefillStatus ?? 'inserted'}}}),
    get openedChats() {
      return state.openedChats
    },
    get createCalls() {
      return state.createCalls
    },
    registered,
  }
  return flows
}

async function mountNode(node: ReactElement): Promise<{host: HTMLElement; root: Root}> {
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
  return {host, root}
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve()
  })
}

afterEach(async () => {
  const proto = HTMLInputElement.prototype as unknown as {attachEvent?: unknown; detachEvent?: unknown}
  proto.attachEvent = noopFn
  proto.detachEvent = noopFn
  const active = document.activeElement
  if (active instanceof HTMLElement) {
    await act(async () => {
      active.dispatchEvent(new FocusEvent('focusout', {bubbles: true}))
    })
  }
  delete proto.attachEvent
  delete proto.detachEvent
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  window.localStorage.clear()
  for (const el of [...document.querySelectorAll('[role="menu"]')]) el.remove()
})

function must<T>(value: T | null | undefined): T {
  assert.ok(value !== null && value !== undefined, 'expected value to be present')
  return value
}

function click(el: Element): void {
  act(() => {
    ;(el as HTMLElement).click()
  })
}

function byTestId(root: ParentNode, id: string): HTMLElement {
  return must(root.querySelector(`[data-testid="${id}"]`) as HTMLElement | null)
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('missing setter')
  Reflect.apply(setter, input, [value])
}

function installInputStubs(): void {
  const proto = HTMLInputElement.prototype as unknown as {attachEvent?: unknown; detachEvent?: unknown}
  proto.attachEvent = noopFn
  proto.detachEvent = noopFn
}

async function pressKey(el: Element, key: string): Promise<void> {
  installInputStubs()
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}))
  })
}

async function typeInto(input: HTMLInputElement, value: string): Promise<void> {
  installInputStubs()
  await act(async () => {
    input.focus()
    input.dispatchEvent(new FocusEvent('focusin', {bubbles: true}))
    setInputValue(input, value)
    input.dispatchEvent(new Event('input', {bubbles: true}))
    input.dispatchEvent(new KeyboardEvent('keyup', {key: 'a', bubbles: true}))
  })
}

function fakeUploadFile(name: string, content: string, relativePath?: string): ZipUploadFileLike {
  return {
    name,
    ...(relativePath === undefined ? {} : {webkitRelativePath: relativePath}),
    arrayBuffer: async (): Promise<ArrayBuffer> => {
      const src = new TextEncoder().encode(content)
      const buf = new Uint8Array(src.byteLength)
      buf.set(src)
      return buf.buffer
    },
  }
}

async function dispatchFileChange(input: HTMLInputElement, files: ZipUploadFileLike[] | null): Promise<void> {
  Object.defineProperty(input, 'files', {configurable: true, value: files})
  await act(async () => {
    input.dispatchEvent(new Event('change', {bubbles: true}))
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
}

function topProps(store: TeamStore, extra: Partial<TopBarProps> = {}): TopBarProps {
  return {store, t, portal, flows: makeFlows(), narrow: false, onOpenCreate: () => {}, onStartGuide: () => {}, onImportZip: async () => {}, ...extra}
}

function navProps(store: TeamStore, extra: Partial<NavColumnProps> = {}): NavColumnProps {
  return {store, t, portal, flows: makeFlows(), narrow: true, onOpenCreate: () => {}, liveSessions: new Map<string, LiveSessionSummary>(), ...extra}
}
describe('pure TopBar helpers and upload byte builder', () => {
  test('topbarCrumbKey maps every MainView exhaustively', () => {
    const views: MainView[] = ['home', 'drafts', 'board', 'member', 'memberSessions', 'session']
    assert.deepEqual(
      views.map(v => topbarCrumbKey(v)),
      ['nav.home', 'nav.drafts', 'nav.board', 'nav.teammates', 'member.sessions', 'nav.sessions'],
    )
  })

  test('topbarDetailText resolves member/session/focus labels with fallbacks', () => {
    const store = makeStore()
    const base = store.getSnapshot()
    assert.equal(topbarDetailText({...base, selection: {...base.selection, view: 'home'}}, t), null)
    assert.equal(topbarDetailText({...base, selection: {...base.selection, view: 'board'}}, t), null)
    assert.equal(topbarDetailText({...base, selection: {...base.selection, view: 'drafts', draftsFocusId: null}}, t), null)
    assert.equal(topbarDetailText({...base, selection: {...base.selection, view: 'drafts', draftsFocusId: 'd-9'}}, t), 'd-9')
    const withMembers = {...base, overview: overviewFixture()}
    assert.equal(topbarDetailText({...withMembers, selection: {...base.selection, view: 'member', memberId: 'alpha'}}, t), 'Alpha Dev')
    assert.equal(topbarDetailText({...withMembers, selection: {...base.selection, view: 'member', memberId: 'ghost'}}, t), 'ghost')
    assert.equal(topbarDetailText({...withMembers, selection: {...base.selection, view: 'member', memberId: ''}}, t), 'Teammates')
    const emptyTitle = overviewFixture([member({slug: 'notitle', title: ''})])
    assert.equal(topbarDetailText({...base, overview: emptyTitle, selection: {...base.selection, view: 'member', memberId: 'notitle'}}, t), 'notitle')
    assert.equal(topbarDetailText({...withMembers, selection: {...base.selection, view: 'memberSessions', memberId: 'alpha'}}, t), 'Alpha Dev')
    assert.equal(topbarDetailText({...withMembers, selection: {...base.selection, view: 'memberSessions', memberId: ''}}, t), 'Teammate sessions')
    const withBinds = {...base, sessionBindings: [...bindingsFixture(), binding({sessionId: 'sess-empty-title', tmSlug: 'alpha', title: ''})]}
    assert.equal(topbarDetailText({...withBinds, selection: {...base.selection, view: 'session', sessionId: 'sess-t1'}}, t), 'Refine timeout rules')
    assert.equal(topbarDetailText({...withBinds, selection: {...base.selection, view: 'session', sessionId: 'sess-empty-title'}}, t), 'sess-empty-title')
    assert.equal(topbarDetailText({...withBinds, selection: {...base.selection, view: 'session', sessionId: 'sess-missing'}}, t), 'sess-missing')
    assert.equal(topbarDetailText({...withBinds, selection: {...base.selection, view: 'session', sessionId: ''}}, t), 'Sessions')
  })

  test('loadUploadZipBytes handles raw zip mode and folder zip mode with size caps', async () => {
    const raw = new TextEncoder().encode('PK\u0005\u0006rawzipbytes')
    const rawCopy = new Uint8Array(raw.byteLength)
    rawCopy.set(raw)
    const zipFile: ZipUploadFileLike = {name: 'pkg.zip', arrayBuffer: async () => rawCopy.buffer}
    const rawOut = await loadUploadZipBytes([zipFile], 'zip', 1024)
    assert.deepEqual(Array.from(rawOut), Array.from(raw))
    await assert.rejects(loadUploadZipBytes([], 'zip', 1024), /No files selected/)
    await assert.rejects(loadUploadZipBytes([zipFile], 'zip', 4), /Zip archive too large/)
    const folderOut = await loadUploadZipBytes([fakeUploadFile('TEAMMATE.md', '---\nname: alpha\n---\n', 'alpha/TEAMMATE.md')], 'folder', 4096)
    const unzipped = unzipSync(folderOut)
    assert.equal(new TextDecoder().decode(unzipped['alpha/TEAMMATE.md']), '---\nname: alpha\n---\n')
    await assert.rejects(loadUploadZipBytes([], 'folder', 4096), /No files selected/)
    await assert.rejects(loadUploadZipBytes([fakeUploadFile('big.txt', '12345678901234567890', 'p/big.txt')], 'folder', 8), /Folder too large/)
  })
})

describe('pure NavColumn helpers', () => {
  test('buildNavSessionRows merges live titles, member fallback, hues, activity sort and relative labels', () => {
    const binds = [
      binding({sessionId: 's-now', tmSlug: 'alpha', title: 'Bind title', lastActivityAt: NOW - 1000}),
      binding({sessionId: 's-min', tmSlug: 'beta', title: 'Min title', lastActivityAt: NOW - 120_000}),
      binding({sessionId: 's-hour', tmSlug: 'gamma', title: 'Hour title', lastActivityAt: NOW - 3_600_000}),
      binding({sessionId: 's-day', tmSlug: 'missing-slug', title: '', lastActivityAt: NOW - 86_400_000, memberDeleted: true}),
      binding({sessionId: 's-live-order', tmSlug: 'alpha', title: 'Old title', lastActivityAt: NOW - 500_000}),
    ]
    const live = new Map<string, LiveSessionSummary>([
      ['s-now', {id: 's-now', displayTitle: 'Live display', title: 'Live fallback', running: true, updatedAt: NOW - 500}],
      ['s-hour', {id: 's-hour', title: 'Live title only', running: false}],
      ['s-live-order', {id: 's-live-order', title: '', updatedAt: NOW - 90_000}],
    ])
    const rows = buildNavSessionRows(binds, live, teammatesFixture(), NOW, t)
    assert.deepEqual(
      rows.map(r => r.sessionId),
      ['s-now', 's-live-order', 's-min', 's-hour', 's-day'],
    )
    const byId = new Map(rows.map(r => [r.sessionId, r]))
    const r0 = must(byId.get('s-now'))
    assert.equal(r0.title, 'Live display')
    assert.equal(r0.running, true)
    assert.equal(r0.timeText, 'Just now')
    assert.equal(r0.memberName, 'Alpha Dev')
    assert.equal(r0.hue, 'celadon')
    assert.equal(must(byId.get('s-min')).timeText, '2m ago')
    assert.equal(buildNavSessionRows(binds, live, teammatesFixture(), NOW).at(0)?.timeText, 'Just now')
    const rHour = must(byId.get('s-hour'))
    assert.equal(rHour.title, 'Live title only')
    assert.equal(rHour.timeText, '1h ago')
    assert.equal(must(byId.get('s-live-order')).title, 'Old title')
    assert.equal(must(byId.get('s-live-order')).timeText, '1m ago')
    assert.equal(buildNavSessionRows(binds, live, teammatesFixture(), NOW, createDictTranslate(ja)).at(0)?.timeText, 'たった今')
    const rDay = must(byId.get('s-day'))
    assert.equal(rDay.title, 'missing-slug')
    assert.equal(rDay.memberName, 'missing-slug')
    assert.equal(rDay.hue, 'mist')
    assert.equal(rDay.timeText, '1d ago')
    assert.equal(rDay.memberDeleted, true)
    assert.equal(buildNavSessionRows([], new Map(), undefined).length, 0)
    assert.equal(buildNavSessionRows(binds, live, undefined, NOW).find(r => r.sessionId === 's-now')?.hue, 'mist')
    assert.equal(must(buildNavSessionRows([binding({sessionId: 'et', tmSlug: 'etm', title: 'B'})], new Map(), [member({slug: 'etm', title: ''})]).at(0)).memberName, 'etm')
  })

  test('parseNavWidth validates stored width against bounds and default', () => {
    assert.equal(parseNavWidth(null), 236)
    assert.equal(parseNavWidth(''), 236)
    assert.equal(parseNavWidth('   '), 236)
    assert.equal(parseNavWidth('abc'), 236)
    assert.equal(parseNavWidth('Infinity'), 236)
    assert.equal(parseNavWidth('100'), 236)
    assert.equal(parseNavWidth('999'), 236)
    assert.equal(parseNavWidth('240'), 240)
    assert.equal(parseNavWidth('320'), 320)
    assert.equal(parseNavWidth('210'), 210)
  })
})

describe('TopBar component', () => {
  test('renders brand, breadcrumb views and feature/refresh actions with real store', async () => {
    const fake = makeFakeApi()
    const store = makeStore(fake)
    await act(async () => {
      await store.ensureOverview()
      await store.ensureSessionBindings()
    })
    const {host} = await mountNode(<TopBar {...topProps(store)} />)
    assert.equal(byTestId(host, 'topbar-back').classList.contains(topCss.mobileBackHidden), true)
    click(byTestId(host, 'topbar-brand'))
    assert.equal(store.getSnapshot().selection.view, 'home')
    click(byTestId(host, 'topbar-inbox'))
    assert.equal(store.getSnapshot().selection.view, 'drafts')
    assert.ok(host.textContent?.includes('Drafts'))
    await act(async () => {
      store.dispatchSelection({type: 'openDraftFocus', draftId: 'd-focus-1'})
    })
    assert.ok(host.textContent?.includes('d-focus-1'))
    click(byTestId(host, 'topbar-board'))
    assert.equal(store.getSnapshot().selection.view, 'board')
    assert.ok(host.textContent?.includes('Task Board'))
    const beforeRefresh = fake.overviewCalls()
    click(byTestId(host, 'topbar-refresh'))
    await flush()
    assert.ok(fake.overviewCalls() > beforeRefresh)
    await act(async () => {
      store.dispatchSelection({type: 'selectMember', memberId: 'alpha', hasDrafts: false})
    })
    assert.ok(host.textContent?.includes('Alpha Dev'))
    await act(async () => {
      store.dispatchSelection({type: 'openSessionView', sessionId: 'sess-t1', memberId: 'alpha'})
    })
    assert.ok(host.textContent?.includes('Refine timeout rules'))
  })

  test('mobile back button visibility matrix and backMobile dispatch', async () => {
    const store = makeStore()
    await act(async () => {
      store.dispatchSelection({type: 'selectMember', memberId: 'alpha', hasDrafts: false, mobileDetail: true})
    })
    const {host, root} = await mountNode(<TopBar {...topProps(store, {narrow: true})} />)
    const back = byTestId(host, 'topbar-back')
    assert.equal(back.classList.contains(topCss.mobileBackHidden), false)
    click(back)
    assert.equal(store.getSnapshot().selection.mobileDetail, false)
    assert.equal(byTestId(host, 'topbar-back').classList.contains(topCss.mobileBackHidden), true)
    await act(async () => {
      store.dispatchSelection({type: 'selectMember', memberId: 'alpha', hasDrafts: false, mobileDetail: true})
    })
    assert.equal(byTestId(host, 'topbar-back').classList.contains(topCss.mobileBackHidden), false)
    await act(async () => {
      root.render(<TopBar {...topProps(store, {narrow: false})} />)
    })
    assert.equal(byTestId(host, 'topbar-back').classList.contains(topCss.mobileBackHidden), true)
    click(byTestId(host, 'topbar-back'))
    assert.equal(store.getSnapshot().selection.mobileDetail, false)
  })

  test('split create button and Popover menu actions, outside close, Escape, unmount cleanup', async () => {
    const store = makeStore()
    const tabs: string[] = []
    let guideStarts = 0
    const props = topProps(store, {
      onOpenCreate: tab => {
        tabs.push(tab)
      },
      onStartGuide: () => {
        guideStarts += 1
      },
    })
    const {host} = await mountNode(<TopBar {...props} />)
    click(byTestId(host, 'create-main'))
    assert.deepEqual(tabs, ['quick'])
    assert.equal(document.querySelector('[role="menu"]'), null)
    click(byTestId(host, 'create-chevron'))
    const menu = must(document.querySelector('[role="menu"]'))
    assert.ok(menu.textContent?.includes('Quick template create'))
    await act(async () => {
      menu.dispatchEvent(new MouseEvent('pointerdown', {bubbles: true}))
    })
    assert.notEqual(document.querySelector('[role="menu"]'), null)
    await act(async () => {
      byTestId(host, 'create-chevron').dispatchEvent(new MouseEvent('pointerdown', {bubbles: true}))
    })
    assert.notEqual(document.querySelector('[role="menu"]'), null)
    click(byTestId(document, 'menu-guide'))
    assert.deepEqual(tabs, ['quick', 'guide'])
    assert.equal(document.querySelector('[role="menu"]'), null)
    click(byTestId(host, 'create-chevron'))
    click(byTestId(document, 'menu-guided'))
    assert.equal(guideStarts, 1)
    click(byTestId(host, 'create-chevron'))
    click(byTestId(document, 'menu-import-tab'))
    assert.deepEqual(tabs, ['quick', 'guide', 'import'])
    click(byTestId(host, 'create-chevron'))
    click(byTestId(document, 'menu-quick'))
    assert.deepEqual(tabs, ['quick', 'guide', 'import', 'quick'])
    click(byTestId(host, 'create-chevron'))
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', {bubbles: true}))
    })
    assert.equal(document.querySelector('[role="menu"]'), null)
    click(byTestId(host, 'create-chevron'))
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
    })
    assert.equal(document.querySelector('[role="menu"]'), null)
    click(byTestId(host, 'create-chevron'))
    assert.notEqual(document.querySelector('[role="menu"]'), null)
  })

  test('ZIP and folder file inputs import bytes, reset value, and push notices on errors', async () => {
    const store = makeStore()
    const imported: Uint8Array[] = []
    let rejectWith: unknown = null
    const props = topProps(store, {
      onImportZip: async (bytes: Uint8Array) => {
        if (rejectWith !== null) throw rejectWith
        imported.push(bytes)
      },
    })
    const {host} = await mountNode(<TopBar {...props} />)
    const zipInput = byTestId(host, 'zip-input') as HTMLInputElement
    const folderInput = byTestId(host, 'folder-input') as HTMLInputElement
    const clickSpy = spyOn(HTMLInputElement.prototype, 'click')
    try {
      click(byTestId(host, 'create-chevron'))
      click(byTestId(document, 'menu-import-zip'))
      assert.ok(clickSpy.mock.calls.length >= 1)
      assert.equal(document.querySelector('[role="menu"]'), null)
      click(byTestId(host, 'create-chevron'))
      click(byTestId(document, 'menu-import-folder'))
      assert.ok(clickSpy.mock.calls.length >= 2)
      assert.equal(folderInput.getAttribute('webkitdirectory'), '')
      assert.equal(zipInput.getAttribute('accept'), '.zip,application/zip')
    } finally {
      clickSpy.mockRestore()
    }
    await dispatchFileChange(zipInput, [fakeUploadFile('pkg.zip', 'PK-zip-payload')])
    assert.equal(imported.length, 1)
    assert.equal(new TextDecoder().decode(imported[0]), 'PK-zip-payload')
    assert.equal(zipInput.value, '')
    assert.equal(store.getSnapshot().notice, null)
    rejectWith = new Error('server import rejected')
    await dispatchFileChange(zipInput, [fakeUploadFile('bad.zip', 'PK-bad')])
    assert.equal(store.getSnapshot().notice?.text, 'server import rejected')
    assert.equal(zipInput.value, '')
    rejectWith = 'plain-failure'
    await dispatchFileChange(folderInput, [fakeUploadFile('TEAMMATE.md', 'hello folder', 'alpha/TEAMMATE.md')])
    assert.equal(typeof store.getSnapshot().notice?.text, 'string')
    assert.equal((store.getSnapshot().notice?.text.length ?? 0) > 0, true)
    rejectWith = null
    await dispatchFileChange(folderInput, [fakeUploadFile('TEAMMATE.md', 'folder body', 'pkg/TEAMMATE.md')])
    assert.equal(imported.length, 2)
    assert.ok(unzipSync(imported[1])['pkg/TEAMMATE.md'] !== undefined)
    act(() => {
      store.clearNotice()
    })
    await dispatchFileChange(zipInput, null)
    assert.equal(store.getSnapshot().notice?.text, 'No files selected')
  })

  test('file input maxZipBytes override surfaces cap error without calling onImportZip', async () => {
    const store = makeStore()
    let called = 0
    const {host} = await mountNode(
      <TopBar
        {...topProps(store, {
          maxZipBytes: 8,
          onImportZip: async () => {
            called += 1
          },
        })}
      />,
    )
    const zipInput = byTestId(host, 'zip-input') as HTMLInputElement
    const folderInput = byTestId(host, 'folder-input') as HTMLInputElement
    await dispatchFileChange(zipInput, [fakeUploadFile('big.zip', '123456789012345')])
    assert.equal(store.getSnapshot().notice?.text, 'Zip archive too large')
    await dispatchFileChange(folderInput, [fakeUploadFile('big.txt', '123456789012345', 'f/big.txt')])
    assert.equal(store.getSnapshot().notice?.text, 'Folder too large to import (limit exceeded)')
    assert.equal(called, 0)
    assert.equal(zipInput.value, '')
    assert.equal(folderInput.value, '')
  })
})

describe('NavColumn component', () => {
  test('mount loads overview/bindings/drafts, features badges and feature navigation', async () => {
    const store = makeStore()
    const {host} = await mountNode(<NavColumn {...navProps(store)} />)
    await flush()
    assert.ok(store.getSnapshot().overview !== null)
    assert.equal(store.getSnapshot().sessionBindings.length, 3)
    assert.ok(store.getSnapshot().draftsList.loadedAt > 0)
    assert.equal(byTestId(host, 'nav-draft-badge').textContent, '3')
    click(byTestId(host, 'nav-feature-drafts'))
    assert.equal(store.getSnapshot().selection.view, 'drafts')
    click(byTestId(host, 'nav-feature-board'))
    assert.equal(store.getSnapshot().selection.view, 'board')
    click(byTestId(host, 'nav-feature-home'))
    assert.equal(store.getSnapshot().selection.view, 'home')
    let createdViaColumn = 0
    const {host: host2} = await mountNode(
      <NavColumn
        {...navProps(store, {
          onOpenCreate: () => {
            createdViaColumn += 1
          },
        })}
      />,
    )
    click(byTestId(host2, 'nav-new-teammate'))
    assert.equal(createdViaColumn, 1)
    const zeroStore = makeStore(makeFakeApi({overview: {...overviewFixture(), stats: {...overviewFixture().stats, draftBatchCount: 0}}}))
    const {host: zeroHost} = await mountNode(<NavColumn {...navProps(zeroStore)} />)
    await flush()
    assert.equal(zeroHost.querySelector('[data-testid="nav-draft-badge"]'), null)
  })

  test('session kind filters, search match/no-match, Escape and clear button', async () => {
    const store = makeStore()
    const live = new Map<string, LiveSessionSummary>([['sess-t1', {id: 'sess-t1', displayTitle: 'Live timeout polish', running: true, updatedAt: NOW - 60_000}]])
    const {host} = await mountNode(<NavColumn {...navProps(store, {liveSessions: live})} />)
    await flush()
    assert.ok(byTestId(host, 'session-sess-t1'))
    assert.ok(host.textContent?.includes('Live timeout polish'))
    assert.ok(byTestId(host, 'running-sess-t1'))
    assert.ok(host.textContent?.includes('Teammate archived'))
    click(byTestId(host, 'kind-training'))
    assert.notEqual(host.querySelector('[data-testid="session-sess-t1"]'), null)
    assert.equal(host.querySelector('[data-testid="session-sess-c1"]'), null)
    click(byTestId(host, 'kind-chat'))
    assert.equal(host.querySelector('[data-testid="session-sess-t1"]'), null)
    assert.notEqual(host.querySelector('[data-testid="session-sess-c1"]'), null)
    click(byTestId(host, 'kind-all'))
    const search = byTestId(host, 'nav-search') as HTMLInputElement
    await typeInto(search, 'beta writer')
    assert.notEqual(host.querySelector('[data-testid="session-sess-c1"]'), null)
    assert.equal(host.querySelector('[data-testid="session-sess-t1"]'), null)
    await typeInto(search, 'timeout')
    await typeInto(search, 'zzz-no-match-anywhere')
    assert.ok(host.textContent?.includes('No matching sessions'))
    assert.ok(host.textContent?.includes('No matching teammates'))
    click(byTestId(host, 'nav-search-clear'))
    assert.equal(search.value, '')
    assert.notEqual(host.querySelector('[data-testid="session-sess-c1"]'), null)
    await typeInto(search, 'Alpha')
    await pressKey(search, 'Escape')
    assert.equal(search.value, '')
    await typeInto(search, 'Release')
    await pressKey(search, 'Enter')
    assert.equal(search.value, 'Release')
  })

  test('session card click opens session view and member row click dispatches selectMember with narrow', async () => {
    const store = makeStore()
    const {host} = await mountNode(<NavColumn {...navProps(store, {narrow: true})} />)
    await flush()
    click(byTestId(host, 'session-sess-t1'))
    const sel1 = store.getSnapshot().selection
    assert.equal(sel1.view, 'session')
    assert.equal(sel1.sessionId, 'sess-t1')
    assert.equal(sel1.memberId, 'alpha')
    assert.ok(byTestId(host, 'session-sess-t1').getAttribute('aria-current') === 'page')
    click(byTestId(host, 'member-alpha'))
    const sel2 = store.getSnapshot().selection
    assert.equal(sel2.view, 'member')
    assert.equal(sel2.memberId, 'alpha')
    assert.equal(sel2.tab, 'training')
    assert.equal(sel2.mobileDetail, true)
    click(byTestId(host, 'member-beta'))
    assert.equal(store.getSnapshot().selection.tab, 'resume')
    const {host: desktopHost} = await mountNode(<NavColumn {...navProps(store, {narrow: false})} />)
    await flush()
    click(byTestId(desktopHost, 'member-gamma'))
    assert.equal(store.getSnapshot().selection.mobileDetail, false)
    assert.ok(byTestId(desktopHost, 'draft-dot-alpha'))
    assert.equal(desktopHost.querySelector('[data-testid="draft-dot-beta"]'), null)
  })

  test('teammates search across title/summary/slug/tags and roster filters', async () => {
    const store = makeStore()
    const {host} = await mountNode(<NavColumn {...navProps(store)} />)
    await flush()
    const search = byTestId(host, 'nav-search') as HTMLInputElement
    click(byTestId(host, 'roster-draft'))
    assert.notEqual(host.querySelector('[data-testid="member-alpha"]'), null)
    assert.notEqual(host.querySelector('[data-testid="member-gamma"]'), null)
    assert.equal(host.querySelector('[data-testid="member-beta"]'), null)
    click(byTestId(host, 'roster-high'))
    assert.notEqual(host.querySelector('[data-testid="member-alpha"]'), null)
    assert.notEqual(host.querySelector('[data-testid="member-delta"]'), null)
    assert.equal(host.querySelector('[data-testid="member-gamma"]'), null)
    click(byTestId(host, 'roster-all'))
    await typeInto(search, 'runbooks')
    assert.notEqual(host.querySelector('[data-testid="member-gamma"]'), null)
    assert.equal(host.querySelector('[data-testid="member-alpha"]'), null)
    await typeInto(search, 'typescript')
    assert.notEqual(host.querySelector('[data-testid="member-alpha"]'), null)
    assert.equal(host.querySelector('[data-testid="member-beta"]'), null)
    await typeInto(search, 'BETA')
    assert.notEqual(host.querySelector('[data-testid="member-beta"]'), null)
    click(byTestId(host, 'roster-draft'))
    assert.ok(host.textContent?.includes('No matching teammates'))
  })

  test('quick session + Popover runs training/chat flows, handles success/no-prefill/errors and empty teammates', async () => {
    const fake = makeFakeApi()
    const store = makeStore(fake)
    const flowsOk = makeFlows({prefillStatus: 'inserted'})
    const {host} = await mountNode(<NavColumn {...navProps(store, {flows: flowsOk})} />)
    await flush()
    click(byTestId(host, 'nav-sessions-plus'))
    assert.notEqual(document.querySelector('[role="menu"]'), null)
    assert.notEqual(document.querySelector('[data-testid="quick-train-alpha"]'), null)
    assert.notEqual(document.querySelector('[data-testid="quick-chat-gamma"]'), null)
    assert.equal(document.querySelector('[data-testid="quick-train-delta"]'), null)
    click(byTestId(document, 'quick-train-alpha'))
    await flush()
    assert.equal(store.getSnapshot().selection.view, 'session')
    assert.equal(store.getSnapshot().selection.sessionId, 'new-sess-1')
    assert.equal(
      flowsOk.registered.some(r => r.sessionId === 'new-sess-1' && r.tmSlug === 'alpha'),
      true,
    )
    click(byTestId(host, 'nav-sessions-plus'))
    click(byTestId(document, 'quick-chat-beta'))
    await flush()
    assert.deepEqual(flowsOk.openedChats, ['new-sess-2'])
    assert.equal(store.getSnapshot().notice, null)
    const flowsNoPrefill = makeFlows({prefillStatus: 'blocked'})
    const {host: h2} = await mountNode(<NavColumn {...navProps(store, {flows: flowsNoPrefill})} />)
    await flush()
    click(byTestId(h2, 'nav-sessions-plus'))
    click(byTestId(document, 'quick-chat-alpha'))
    await flush()
    assert.equal(store.getSnapshot().notice?.text, 'Native chat opened; please enter your message manually')
    act(() => {
      store.clearNotice()
    })
    const flowsFailErr = makeFlows({createError: new Error('session create boom')})
    const {host: h3} = await mountNode(<NavColumn {...navProps(store, {flows: flowsFailErr})} />)
    await flush()
    click(byTestId(h3, 'nav-sessions-plus'))
    click(byTestId(document, 'quick-train-alpha'))
    await flush()
    assert.equal(store.getSnapshot().notice?.text, 'session create boom')
    const flowsFailStr = makeFlows({createError: 'raw-string-boom'})
    const {host: h4} = await mountNode(<NavColumn {...navProps(store, {flows: flowsFailStr})} />)
    await flush()
    click(byTestId(h4, 'nav-sessions-plus'))
    click(byTestId(document, 'quick-chat-alpha'))
    await flush()
    assert.equal(store.getSnapshot().notice?.text, 'New chat session')
    click(byTestId(h4, 'nav-sessions-plus'))
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', {bubbles: true}))
    })
    assert.equal(document.querySelectorAll('[role="menu"]').length, 0)
    const emptyStore = makeStore(makeFakeApi({overview: overviewFixture([])}))
    const {host: h5} = await mountNode(<NavColumn {...navProps(emptyStore, {flows: makeFlows()})} />)
    await flush()
    click(byTestId(h5, 'nav-sessions-plus'))
    assert.ok(must(document.querySelector('[role="menu"]')).textContent?.includes('No matching teammates'))
    click(byTestId(h5, 'nav-sessions-plus'))
    assert.equal(document.querySelector('[role="menu"]'), null)
  })

  test('resize handle clamps width, persists on pointerup, removes listeners on pointerup and unmount', async () => {
    const store = makeStore()
    const {host, root} = await mountNode(<NavColumn {...navProps(store)} />)
    const handle = byTestId(host, 'nav-resize-handle')
    const aside = must(host.querySelector('aside'))
    assert.equal(aside.dataset.width, '236')
    const firePointer = (target: EventTarget, type: string, clientX: number): void => {
      target.dispatchEvent(new MouseEvent(type, {clientX, bubbles: true}))
    }
    await act(async () => {
      firePointer(handle, 'pointerdown', 100)
      firePointer(window, 'pointermove', 150)
    })
    assert.equal(aside.dataset.width, '286')
    await act(async () => {
      firePointer(window, 'pointermove', -900)
    })
    assert.equal(aside.dataset.width, '210')
    await act(async () => {
      firePointer(window, 'pointermove', 900)
      firePointer(window, 'pointerup', 900)
    })
    assert.equal(aside.dataset.width, '320')
    assert.equal(window.localStorage.getItem('dsh-teammate:nav-width'), '320')
    await act(async () => {
      firePointer(window, 'pointermove', 120)
    })
    assert.equal(aside.dataset.width, '320')
    window.localStorage.clear()
    await act(async () => {
      firePointer(handle, 'pointerdown', 200)
      firePointer(window, 'pointermove', 180)
    })
    assert.equal(aside.dataset.width, '300')
    await act(async () => {
      root.unmount()
    })
    firePointer(window, 'pointermove', 300)
    firePointer(window, 'pointerup', 300)
    assert.equal(window.localStorage.getItem('dsh-teammate:nav-width'), null)
    const host2 = document.createElement('div')
    document.body.appendChild(host2)
    const r2 = createRoot(host2)
    cleanups.push(async () => {
      await act(async () => {
        r2.unmount()
      })
      host2.remove()
    })
    window.localStorage.setItem('dsh-teammate:nav-width', '240')
    await act(async () => {
      r2.render(<NavColumn {...navProps(store)} />)
    })
    assert.equal(must(host2.querySelector('aside')).dataset.width, '240')
  })
})

test('NavColumn session list paginates 3 initially then +5 per click and resets on filter or search', async () => {
  const manyBindings = Array.from({length: 12}, (_, i) =>
    binding({sessionId: `pg-${i}`, tmSlug: 'alpha', kind: i % 2 === 0 ? 'training' : 'chat', title: `Session ${i}`, lastActivityAt: NOW - i * 60_000}),
  )
  const base = makeFakeApi()
  const fake: FakeApiHandles = {...base, api: {...base.api, getSessionBindings: () => Promise.resolve({bindings: manyBindings})}}
  const store = makeStore(fake)
  await store.ensureSessionBindings()
  const {host} = await mountNode(<NavColumn {...navProps(store)} />)
  await flush()
  const count = () => host.querySelectorAll('button[data-testid^="session-"]').length
  const moreEl = () => must(host.querySelector('[data-testid="nav-sessions-more"]'))
  const hasMore = () => host.querySelector('[data-testid="nav-sessions-more"]') !== null

  assert.equal(count(), 3)
  assert.equal(hasMore(), true)
  assert.equal(moreEl().textContent?.includes('9'), true)
  click(moreEl())
  assert.equal(count(), 8)
  click(moreEl())
  assert.equal(count(), 12)
  assert.equal(hasMore(), false)

  click(byTestId(host, 'kind-training'))
  assert.equal(count(), 3)
  click(moreEl())
  assert.equal(count(), 6)
  assert.equal(hasMore(), false)
  click(byTestId(host, 'kind-all'))
  assert.equal(count(), 3)

  const search = byTestId(host, 'nav-search') as HTMLInputElement
  await typeInto(search, 'Session')
  assert.equal(count(), 3)
  click(moreEl())
  assert.equal(count(), 8)
  click(byTestId(host, 'nav-search-clear'))
  assert.equal(count(), 3)
  assert.equal(search.value, '')

  await typeInto(search, 'Session')
  await pressKey(search, 'Escape')
  assert.equal(search.value, '')
  assert.equal(count(), 3)
})
