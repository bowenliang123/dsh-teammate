// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, type FC, type ReactElement, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, expect, test} from 'vitest'
import {ComposerPill, createComposerPillComponent, filterTeammatesForMenu} from '../../src/client/composerPill'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {DefaultPortal, type PortalComp} from '../../src/client/popover'
import {TeamStore} from '../../src/client/store'
import type {HomeData, SessionBindingDto, SessionModeDto, TeammateSummary} from '../../src/shared/types'
import {countOf, flush, lastArg, makeBinding, makeFakeApi, makeHome, makeMode, makeSummary} from './storeSpecHelpers'

const t = createDictTranslate(en)
const cleanups: Array<() => Promise<void>> = []

interface Mounted {
  host: HTMLElement
  root: Root
  unmount: () => Promise<void>
  update: (node: ReactElement) => Promise<void>
}

async function mountNode(node: ReactElement): Promise<Mounted> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(node)
    await flush()
    await flush()
  })
  let alive = true
  const unmount = async (): Promise<void> => {
    if (!alive) return
    alive = false
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
  cleanups.push(unmount)
  return {
    host,
    root,
    unmount,
    update: async (next: ReactElement) => {
      await act(async () => {
        root.render(next)
        await flush()
        await flush()
      })
    },
  }
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  for (const node of [...document.querySelectorAll('[role="menu"]')]) node.remove()
})

function mustEl(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector(selector)
  assert.ok(el instanceof HTMLElement)
  return el
}

function menuEl(): HTMLElement | null {
  return document.querySelector('[role="menu"]')
}

function mustMenu(): HTMLElement {
  const m = menuEl()
  assert.ok(m instanceof HTMLElement)
  return m
}

function mustInput(root: ParentNode, selector: string): HTMLInputElement {
  const el = root.querySelector(selector)
  assert.ok(el instanceof HTMLInputElement)
  return el
}

function mustButton(root: ParentNode, selector: string): HTMLButtonElement {
  const el = root.querySelector(selector)
  assert.ok(el instanceof HTMLButtonElement)
  return el
}

function memberItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[data-testid^="tm-mode-member-"]')]
}

async function click(el: HTMLElement): Promise<void> {
  await act(async () => {
    el.click()
    await flush()
    await flush()
  })
}

async function openMenu(host: HTMLElement): Promise<HTMLElement> {
  await click(mustEl(host, '[data-testid="tm-mode-trigger"]'))
  assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').getAttribute('aria-expanded'), 'true')
  return mustMenu()
}

async function pressKey(key: string): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}))
    await flush()
  })
}

async function firePointerDown(target: Element | Document): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new Event('pointerdown', {bubbles: true}))
    await flush()
  })
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('Missing native value setter')
  Reflect.apply(setter, input, [value])
}

async function typeSearch(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    const view = input.ownerDocument.defaultView
    if (view === null) throw new Error('Missing window view')
    setInputValue(input, value)
    input.dispatchEvent(new view.Event('input', {bubbles: true}))
    await flush()
  })
}

function deferred<T>(): {promise: Promise<T>; resolve: (value: T) => void} {
  const box: {resolve: ((value: T) => void) | null} = {resolve: null}
  const promise = new Promise<T>(res => {
    box.resolve = res
  })
  return {
    promise,
    resolve: (value: T) => {
      if (box.resolve !== null) box.resolve(value)
    },
  }
}

function slugsOf(items: TeammateSummary[]): string[] {
  return items.map(item => item.slug)
}

function visibleSlugs(): Array<string | null> {
  return memberItems().map(n => n.getAttribute('data-slug'))
}

function teammate(slug: string, title: string, extra: Partial<TeammateSummary> = {}): TeammateSummary {
  return {...makeSummary(slug), title, ...extra}
}

function createStore(opts: {
  dto?: SessionModeDto
  teammates?: TeammateSummary[]
  bindings?: SessionBindingDto[]
  getMode?: () => Promise<SessionModeDto>
  getOverview?: () => Promise<HomeData>
  setImpl?: (req: {sessionId: string; mode: string}) => Promise<SessionModeDto>
}): {store: TeamStore; api: ReturnType<typeof makeFakeApi>['api']; calls: ReturnType<typeof makeFakeApi>['calls']} {
  const home = makeHome()
  if (opts.teammates !== undefined) home.teammates = opts.teammates
  const initialDto = opts.dto ?? makeMode('auto', false)
  const fake = makeFakeApi({
    getSessionMode: opts.getMode ?? (() => Promise.resolve(initialDto)),
    getOverview: opts.getOverview ?? (() => Promise.resolve(home)),
    getSessionBindings: () => Promise.resolve({bindings: opts.bindings ?? []}),
    setSessionMode: opts.setImpl ?? ((req: {sessionId: string; mode: string}) => Promise.resolve({...initialDto, mode: req.mode, locked: false})),
  })
  const store = new TeamStore({api: fake.api})
  cleanups.push(async () => {
    store.dispose()
  })
  return {store, api: fake.api, calls: fake.calls}
}

describe('filterTeammatesForMenu', () => {
  const list = [teammate('alpha-bot', 'Alpha Builder', {tags: ['Research', 'Code']}), teammate('beta-ops', 'Ops Partner', {tags: ['release']})]

  test('empty and whitespace query returns all items as a new array', () => {
    const all = filterTeammatesForMenu(list, '   ')
    assert.equal(all.length, 2)
    assert.notEqual(all, list)
    assert.deepEqual(all, list)
  })

  test('matches case-insensitively across title, slug, and joined tags', () => {
    assert.deepEqual(slugsOf(filterTeammatesForMenu(list, 'ALPHA')), ['alpha-bot'])
    assert.deepEqual(slugsOf(filterTeammatesForMenu(list, 'BETA-OPS')), ['beta-ops'])
    assert.deepEqual(slugsOf(filterTeammatesForMenu(list, 'reSeArCh')), ['alpha-bot'])
    assert.deepEqual(slugsOf(filterTeammatesForMenu(list, 'alpha research')), [])
    assert.deepEqual(slugsOf(filterTeammatesForMenu(list, 'release')), ['beta-ops'])
    assert.deepEqual(filterTeammatesForMenu(list, 'nonexistent-zzz'), [])
  })
})

describe('ComposerPill rendering and store sync', () => {
  test('renders null for empty sessionId and skips ensure calls', async () => {
    const {store, calls} = createStore({})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="" t={t} />)
    assert.equal(host.innerHTML, '')
    assert.equal(countOf(calls, 'getSessionMode'), 0)
    assert.equal(countOf(calls, 'getOverview'), 0)
  })

  test('defaults to auto label while loading, fetches overview when missing, updates on load', async () => {
    const gate = deferred<SessionModeDto>()
    const overviewGate = deferred<HomeData>()
    const {store} = createStore({getMode: () => gate.promise, getOverview: () => overviewGate.promise})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    const trigger = mustEl(host, '[data-testid="tm-mode-trigger"]')
    assert.equal(trigger.textContent, en['mode.auto'])
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
    assert.equal(store.getSnapshot().overview, null)

    await act(async () => {
      gate.resolve(makeMode('off', false))
      overviewGate.resolve(makeHome())
      await flush()
      await flush()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, en['mode.off'])
  })

  test('re-runs ensure effects cleanly on sessionId change and keeps loaded overview', async () => {
    const {store, calls} = createStore({})
    await act(async () => {
      await store.ensureOverview()
    })
    const overviewCallsBefore = countOf(calls, 'getOverview')
    const {host, update} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    assert.ok(mustEl(host, '[data-testid="tm-mode-trigger"]') !== null)
    await update(<ComposerPill store={store} sessionId="s2" t={t} />)
    assert.equal(store.getSnapshot().modes.s2?.mode, 'auto')
    assert.equal(countOf(calls, 'getOverview'), overviewCallsBefore)
    assert.deepEqual(lastArg(calls, 'getSessionMode'), {sessionId: 's2'})
  })

  test('shows specific teammate title with hue dot and falls back to raw mode slug when missing', async () => {
    const {store} = createStore({dto: {mode: 'alpha-bot', locked: false, roleKind: 'normal'}, teammates: [teammate('alpha-bot', 'Alpha Builder', {hue: 'terracotta'}), teammate('other', 'Other')]})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    const trigger = mustEl(host, '[data-testid="tm-mode-trigger"]')
    assert.equal(trigger.textContent, 'Alpha Builder')
    assert.ok(mustEl(trigger, '[data-testid="tm-mode-dot"]') !== null)

    await act(async () => {
      store.applyMode('s1', {mode: 'ghost-slug', locked: false, roleKind: 'normal'})
      await flush()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, 'ghost-slug')

    await act(async () => {
      store.applyMode('s1', {mode: 'auto', locked: false, roleKind: 'normal'})
      await flush()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, en['mode.auto'])
  })

  test('reflects applyMode SSE/store updates on unlocked off and member modes', async () => {
    const {store} = createStore({teammates: [teammate('mossy', 'Moss Expert', {hue: 'moss'})]})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await act(async () => {
      store.applyMode('s1', {mode: 'mossy', locked: false, roleKind: 'normal'})
      await flush()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, 'Moss Expert')
    await act(async () => {
      store.applyMode('s1', makeMode('off', false))
      await flush()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, en['mode.off'])
  })
})

describe('ComposerPill locked states', () => {
  test('training-locked renders disabled chip with training label and never opens menu', async () => {
    const otherBinding = makeBinding('other-session', 'm1')
    const trainBinding = makeBinding('s1', 'm1')
    const {store, calls} = createStore({dto: {mode: 'm1', locked: true, roleKind: 'training', trainingSlug: 'm1'}, bindings: [otherBinding, trainBinding]})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await act(async () => {
      await store.ensureSessionBindings()
    })
    const chip = mustButton(host, '[data-testid="tm-mode-locked"]')
    assert.equal(chip.disabled, true)
    assert.equal(chip.getAttribute('aria-disabled'), 'true')
    assert.equal(chip.getAttribute('type'), 'button')
    assert.equal(chip.getAttribute('title'), en['mode.lockedTitle'])
    assert.equal(chip.textContent, en['mode.trainingLocked'])
    assert.equal(host.querySelector('[data-testid="tm-mode-trigger"]'), null)
    await click(chip)
    assert.equal(menuEl(), null)
    assert.equal(countOf(calls, 'setSessionMode'), 0)
  })

  test('create-purpose session binding shows guideLocked label', async () => {
    const createBinding: SessionBindingDto = {...makeBinding('s1', ''), purpose: 'create'}
    const {store} = createStore({dto: {mode: 'auto', locked: true, roleKind: 'training', trainingSlug: 'coach-slug'}, bindings: [makeBinding('unrelated', 'm2'), createBinding]})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await act(async () => {
      await store.ensureSessionBindings()
    })
    assert.equal(mustEl(host, '[data-testid="tm-mode-locked"]').textContent, en['mode.guideLocked'])
  })

  test('locked DTO without trainingSlug falls back to guideLocked label', async () => {
    const {store} = createStore({dto: {mode: 'auto', locked: true, roleKind: 'training'}})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    assert.equal(mustEl(host, '[data-testid="tm-mode-locked"]').textContent, en['mode.guideLocked'])
  })
})

describe('ComposerPill menu contents and interactions', () => {
  const three = [
    teammate('alpha', 'Alpha', {model: 'deepseek-chat', summary: 'Generalist'}),
    teammate('beta', 'Beta', {model: null, summary: 'Reviewer'}),
    teammate('gamma', 'Gamma', {tags: ['Security']}),
  ]

  test('opens menu with auto/off/member items, aria-checked, active check and hides search below 4 teammates', async () => {
    const {store} = createStore({teammates: three, dto: {mode: 'beta', locked: false, roleKind: 'normal'}})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    const menu = await openMenu(host)
    assert.equal(menu.getAttribute('role'), 'menu')
    assert.equal(host.querySelector('[data-testid="tm-mode-search"]'), null)
    assert.equal(document.querySelector('[data-testid="tm-mode-search"]'), null)
    const autoItem = mustEl(document, '[data-testid="tm-mode-option-auto"]')
    const offItem = mustEl(document, '[data-testid="tm-mode-option-off"]')
    assert.equal(autoItem.getAttribute('role'), 'menuitemradio')
    assert.equal(autoItem.getAttribute('aria-checked'), 'false')
    assert.equal(offItem.getAttribute('aria-checked'), 'false')
    assert.equal(memberItems().length, 3)
    const beta = mustEl(document, '[data-testid="tm-mode-member-beta"]')
    assert.equal(beta.getAttribute('aria-checked'), 'true')
    assert.ok(beta.querySelector('svg') !== null)
    assert.ok(mustEl(document, '[data-testid="tm-mode-member-alpha"]').textContent?.includes('deepseek-chat'))
    assert.ok(mustEl(document, '[data-testid="tm-mode-member-beta"]').textContent?.includes('Reviewer'))
    assert.ok(menu.textContent?.includes(en['mode.sectionModes']))
    assert.ok(menu.textContent?.includes(en['mode.sectionMembers']))
    assert.ok(menu.querySelector('[role="separator"]') !== null)

    await click(mustEl(host, '[data-testid="tm-mode-trigger"]'))
    assert.equal(menuEl(), null)
  })

  test('shows search input at 4+ teammates and filters list, showing empty state on no match', async () => {
    const four = [...three, teammate('delta', 'Delta Reviewer', {tags: ['QA', 'Tests']})]
    const {store} = createStore({teammates: four, dto: makeMode('auto', false)})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(host)
    const search = mustInput(document, '[data-testid="tm-mode-search"]')
    assert.equal(memberItems().length, 4)
    assert.equal(mustEl(document, '[data-testid="tm-mode-option-auto"]').getAttribute('aria-checked'), 'true')

    await typeSearch(search, 'security')
    assert.deepEqual(visibleSlugs(), ['gamma'])

    await typeSearch(search, 'DELTA')
    assert.deepEqual(visibleSlugs(), ['delta'])

    await typeSearch(search, 'no-match-token')
    assert.equal(memberItems().length, 0)
    assert.ok(mustMenu().textContent?.includes(en['mode.emptySearch']))

    await typeSearch(search, '')
    assert.equal(memberItems().length, 4)
  })

  test('menu reacts to overview loading after mount and shows empty search state when zero teammates match', async () => {
    const overviewGate = deferred<HomeData>()
    const {store} = createStore({getOverview: () => overviewGate.promise})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(host)
    assert.equal(memberItems().length, 0)
    const home = makeHome()
    home.teammates = three
    await act(async () => {
      overviewGate.resolve(home)
      await flush()
      await flush()
    })
    assert.equal(memberItems().length, 3)
  })

  test('factory select auto/off/member uses deps.api.setSessionMode, applies dto, closes menu, works without useDocumentPortal', async () => {
    const {store, api, calls} = createStore({teammates: [teammate('alpha', 'Alpha'), teammate('beta', 'Beta')], dto: makeMode('auto', false)})
    const Pill = createComposerPillComponent({store, api})
    const {host} = await mountNode(<Pill sessionId="s1" t={t} />)
    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-option-off"]'))
    assert.equal(menuEl(), null)
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, en['mode.off'])
    assert.deepEqual(lastArg(calls, 'setSessionMode'), {sessionId: 's1', mode: 'off'})

    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-member-beta"]'))
    assert.equal(menuEl(), null)
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, 'Beta')
    assert.equal(store.getSnapshot().modes.s1?.mode, 'beta')

    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-option-auto"]'))
    assert.equal(menuEl(), null)
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').textContent, en['mode.auto'])
    assert.equal(store.getSnapshot().modes.s1?.mode, 'auto')
  })

  test('standalone ComposerPill without setMode calls store.setSessionMode; custom setMode prop is used when given', async () => {
    const {store, calls} = createStore({dto: makeMode('auto', false)})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-option-off"]'))
    assert.equal(countOf(calls, 'setSessionMode'), 1)
    assert.equal(store.getSnapshot().modes.s1?.mode, 'off')

    const custom: string[] = []
    const setMode = async (sid: string, mode: string): Promise<void> => {
      custom.push(`${sid}:${mode}`)
      await store.setSessionMode(sid, mode)
    }
    const customMount = await mountNode(<ComposerPill store={store} sessionId="s2" t={t} setMode={setMode} />)
    await openMenu(customMount.host)
    await click(mustEl(document, '[data-testid="tm-mode-option-auto"]'))
    assert.deepEqual(custom, ['s2:auto'])
    assert.equal(menuEl(), null)
    assert.equal(store.getSnapshot().modes.s2?.mode, 'auto')
  })

  test('factory calls useDocumentPortal hook when provided and renders menu through returned portal', async () => {
    const {store, api} = createStore({dto: makeMode('auto', false)})
    const CustomPortal: PortalComp = ({children}) => <section data-custom-portal="yes">{children}</section>
    const useDocPortal = () => (p: {children?: ReactNode}) => <CustomPortal>{p.children ?? null}</CustomPortal>
    const Pill = createComposerPillComponent({store, api})
    const first = await mountNode(<Pill sessionId="s1" t={t} useDocumentPortal={useDocPortal} />)
    await openMenu(first.host)
    assert.ok(document.querySelector('[data-custom-portal="yes"] [role="menu"]') !== null)
    await pressKey('Escape')
    expect(menuEl()).toBeNull()

    const FcPortal: FC<{children?: ReactNode}> = ({children}) => <div data-fc-portal="yes">{children}</div>
    const second = await mountNode(<Pill sessionId="s2" t={t} useDocumentPortal={() => FcPortal} />)
    await openMenu(second.host)
    expect(document.querySelector('[data-custom-portal="yes"]')).toBeNull()
    expect(document.querySelector('[data-fc-portal="yes"] [role="menu"]')).not.toBeNull()
    await pressKey('Escape')
    expect(menuEl()).toBeNull()
    const third = await mountNode(<Pill sessionId="s3" t={t} useDocumentPortal={() => (p: {children?: ReactNode}) => <DefaultPortal>{p.children ?? null}</DefaultPortal>} />)
    await openMenu(third.host)
    expect(document.querySelector('body > [role="menu"]')).not.toBeNull()
  })

  test('select failure with Error reopens menu with error line and pushNotice, next success clears error', async () => {
    let failNext = true
    const {store} = createStore({setImpl: req => (failNext ? Promise.reject(new Error('Host rejected mode switch')) : Promise.resolve({mode: req.mode, locked: false, roleKind: 'normal'}))})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-option-off"]'))
    const alert = mustEl(mustMenu(), '[role="alert"]')
    assert.equal(alert.textContent, 'Host rejected mode switch')
    assert.equal(store.getSnapshot().notice?.text, 'Host rejected mode switch')
    assert.equal(mustEl(host, '[data-testid="tm-mode-trigger"]').getAttribute('aria-expanded'), 'true')

    failNext = false
    await click(mustEl(document, '[data-testid="tm-mode-option-auto"]'))
    assert.equal(menuEl(), null)
    assert.equal(store.getSnapshot().modes.s1?.mode, 'auto')
  })

  test('select failure with non-Error rejection uses fallback Request failed message', async () => {
    const {store} = createStore({setImpl: () => Promise.reject('raw rejection string')})
    const {host} = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(host)
    await click(mustEl(document, '[data-testid="tm-mode-option-off"]'))
    assert.equal(mustEl(mustMenu(), '[role="alert"]').textContent, 'Request failed')
    assert.equal(store.getSnapshot().notice?.text, 'Request failed')
  })

  test('outside pointerdown, inside pointerdown, Escape, non-Escape key, and unmount cleanup', async () => {
    const {store} = createStore({dto: makeMode('auto', false)})
    const mounted = await mountNode(<ComposerPill store={store} sessionId="s1" t={t} />)
    await openMenu(mounted.host)
    await firePointerDown(mustMenu())
    assert.ok(menuEl() !== null)
    await pressKey('a')
    assert.ok(menuEl() !== null)
    await firePointerDown(document.body)
    assert.equal(menuEl(), null)
    assert.equal(mustEl(mounted.host, '[data-testid="tm-mode-trigger"]').getAttribute('aria-expanded'), 'false')

    await openMenu(mounted.host)
    await pressKey('Escape')
    assert.equal(menuEl(), null)

    await openMenu(mounted.host)
    await mounted.update(<ComposerPill store={store} sessionId="s2" t={t} />)
    assert.ok(menuEl() !== null)
    await mounted.unmount()
    await pressKey('Escape')
    await firePointerDown(document.body)
    assert.equal(menuEl(), null)
  })
})
