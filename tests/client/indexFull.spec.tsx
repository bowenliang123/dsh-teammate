// @vitest-environment jsdom
import {spyOn} from 'bun:test'
import assert from 'node:assert/strict'
import {act, type ReactElement} from 'react'
import {afterEach, describe, expect, test} from 'vitest'
import type {Translate} from '../../src/client/i18n'
import {apply} from '../../src/client/index'
import {clickNode, createHarness, findButtonByText, setInputValue, t} from './homeTaskFixtures'
import {docQuery, makeFakeHostCtx, mustQuery, settle, type FakeHostBundle} from './memberTestHelpers'
import {flush} from './storeSpecHelpers'

const harness = createHarness()
const bundles: FakeHostBundle[] = []
const restorers: Array<() => void> = []
const roOriginal = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')

interface WidthEntry {
  contentRect: {width: number}
}

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  private readonly cb: (entries: WidthEntry[]) => void
  observed: Element[] = []
  disconnected = false

  constructor(cb: (entries: WidthEntry[]) => void) {
    this.cb = cb
    FakeResizeObserver.instances.push(this)
  }

  observe(el: Element): void {
    this.observed.push(el)
  }

  disconnect(): void {
    this.disconnected = true
  }

  emit(width: number): void {
    this.cb([{contentRect: {width}}])
  }
}

function installResizeObserver(): void {
  FakeResizeObserver.instances = []
  Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, writable: true, value: FakeResizeObserver})
}

function restoreResizeObserver(): void {
  if (roOriginal !== undefined) Object.defineProperty(globalThis, 'ResizeObserver', roOriginal)
  else Reflect.deleteProperty(globalThis, 'ResizeObserver')
}

function getMainSlot(bundle: FakeHostBundle): (p: {t?: Translate}) => ReactElement {
  const entry = bundle.registrations.find(r => r.reg.name === 'main')
  assert.ok(entry !== undefined, 'main slot not registered')
  return entry.comp as unknown as (p: {t?: Translate}) => ReactElement
}

function mountPage(bundle: FakeHostBundle) {
  apply(bundle.ctx)
  const PageComp = getMainSlot(bundle)
  return harness.mount(<PageComp t={t} />)
}

function docButton(testId: string): HTMLElement {
  return docQuery(`[data-testid="${testId}"]`)
}

function hostQ(host: HTMLElement, testId: string): HTMLElement {
  return mustQuery(host, `[data-testid="${testId}"]`)
}

afterEach(async () => {
  await harness.cleanup()
  for (const b of bundles.splice(0)) {
    await act(async () => {
      b.disposeEffects()
      await flush()
    })
    b.restoreFetch()
  }
  while (restorers.length > 0) {
    const fn = restorers.pop()
    if (fn !== undefined) fn()
  }
  restoreResizeObserver()
  for (const d of [...document.querySelectorAll('[data-primitive="modal"]')]) d.remove()
  for (const m of [...document.querySelectorAll('[role="menu"]')]) m.remove()
})

describe('Full client apply end-to-end main page flows', () => {
  test('mounts main slot and clicks across home, member, tabs, memberSessions, drafts, session and board views', async () => {
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    const {host} = await mountPage(bundle)
    await settle()
    assert.equal(host.querySelector('[data-testid="home-roster-grid"]') !== null, true)
    assert.ok(host.textContent?.includes(t('title')))

    await clickNode(hostQ(host, 'member-beta'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="member-detail"]'))
    assert.equal(bundle.registrations.length, 3)

    await clickNode(hostQ(host, 'md-tab-resume'))
    assert.ok(mustQuery(host, '[data-testid="md-resume-pane"]'))
    await clickNode(hostQ(host, 'md-tab-training'))
    await settle()
    assert.ok(mustQuery(host, '[data-role="training-records"]'))
    await clickNode(mustQuery(host, '[data-role="compare-version"][data-version="0.9.0"]'))
    assert.ok(mustQuery(host, '[data-role="version-diff"]'))

    await clickNode(hostQ(host, 'md-tab-tasks'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="tasks-tab"]'))

    await clickNode(hostQ(host, 'md-sessions'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="member-sessions"]'))
    assert.ok(host.textContent?.includes('Beta training session') || host.textContent?.includes('Live training title'))

    await clickNode(findButtonByText(host, t('sessions.linkedDraft')))
    await settle()
    assert.ok(mustQuery(host, '[data-role="focus-mode"]'))

    await clickNode(mustQuery(host, '[data-role="source-session"]'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="wb-root"]'))

    await clickNode(hostQ(host, 'nav-feature-board'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="task-board"]'))

    await clickNode(hostQ(host, 'nav-feature-drafts'))
    await settle()
    assert.ok(host.querySelector('[data-role="focus-mode"], [data-role="overview-mode"]') !== null)

    await clickNode(hostQ(host, 'nav-feature-home'))
    await settle()
    assert.ok(host.querySelector('[data-testid="home-roster-grid"]') !== null)
  })

  test('quick create via TopBar opens modal, submits through store, navigates created member and closes', async () => {
    const bundle = makeFakeHostCtx({apiOverrides: {createQuick: () => Promise.resolve({slug: 'quick-alpha', version: '1.0.0'})}})
    bundles.push(bundle)
    const {host} = await mountPage(bundle)
    await settle()
    await clickNode(hostQ(host, 'create-main'))
    assert.ok(docQuery('[data-testid="panel-quick"]'))
    await setInputValue(docQuery('[data-testid="quick-title"]'), 'Quick Alpha')
    await clickNode(docQuery('[data-testid="quick-submit"]'))
    await settle()
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.ok(mustQuery(host, '[data-testid="member-detail"]'))
    expect(bundle.rpcCalls.some(c => c.endpoint === 'teammates/createQuick')).toBe(true)
  })

  test('NavColumn plus opens quick modal and close button closes it; menu guide starts guided session via onGuideStarted', async () => {
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    const {host} = await mountPage(bundle)
    await settle()

    await clickNode(hostQ(host, 'nav-new-teammate'))
    assert.ok(docQuery('[data-testid="panel-quick"]'))
    const dialog = docQuery('[role="dialog"]')
    await clickNode(dialog.querySelector(`button[aria-label="${t('common.close')}"]`))
    assert.equal(document.querySelector('[role="dialog"]'), null)

    await clickNode(hostQ(host, 'create-chevron'))
    await clickNode(docButton('menu-guide'))
    assert.ok(docQuery('[data-testid="panel-guide"]'))
    await setInputValue(docQuery('[data-testid="guide-title"]'), 'Guide Bot')
    await clickNode(docQuery('[data-testid="guide-start"]'))
    await settle()
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.ok(mustQuery(host, '[data-testid="wb-root"]'))
    expect(bundle.rpcCalls.some(c => c.endpoint === 'sessions/register')).toBe(true)
  })

  test('TopBar guided chat onStartGuide succeeds and surfaces Error/non-Error notices dismissed via notice button', async () => {
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    const {host} = await mountPage(bundle)
    await settle()

    await clickNode(hostQ(host, 'create-chevron'))
    await clickNode(docButton('menu-guided'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="wb-root"]'))

    bundle.state.createError = new Error('guide boom')
    await clickNode(hostQ(host, 'create-chevron'))
    await clickNode(docButton('menu-guided'))
    await settle()
    assert.ok(hostQ(host, 'team-notice').textContent?.includes('guide boom'))
    await clickNode(hostQ(host, 'notice-dismiss'))
    assert.equal(host.querySelector('[data-testid="team-notice"]'), null)

    bundle.state.createError = 'guide-string-failure'
    await clickNode(hostQ(host, 'create-chevron'))
    await clickNode(docButton('menu-guided'))
    await settle()
    assert.ok(hostQ(host, 'team-notice').textContent?.includes(t('action.guidedCreate')))
    await clickNode(hostQ(host, 'notice-dismiss'))
    assert.equal(host.querySelector('[data-testid="team-notice"]'), null)
    bundle.state.createError = undefined
  })

  test('TopBar zip input upload triggers onImportZip, POSTs fetch and opens imported member detail', async () => {
    const anchorSpy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    restorers.push(() => {
      anchorSpy.mockRestore()
    })
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    const {host} = await mountPage(bundle)
    await settle()

    const zipInput = mustQuery<HTMLInputElement>(host, '[data-testid="zip-input"]')
    const fakeFile = {name: 'pkg.zip', arrayBuffer: () => Promise.resolve(new Uint8Array([80, 75, 3, 4]).buffer)}
    Object.defineProperty(zipInput, 'files', {configurable: true, value: [fakeFile]})
    await act(async () => {
      zipInput.dispatchEvent(new Event('change', {bubbles: true}))
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    })
    await settle()
    assert.equal(bundle.stats.importFetchCalls, 1)
    assert.ok(mustQuery(host, '[data-testid="member-detail"]'))
  })

  test('PageComp without t prop falls back to bound translate and minimal ctx guards services and disposes', async () => {
    const minimal = makeFakeHostCtx({minimal: true})
    bundles.push(minimal)
    apply(minimal.ctx)
    const MinimalPage = getMainSlot(minimal)
    const {host} = await harness.mount(<MinimalPage />)
    await settle()
    assert.ok(mustQuery(host, '[data-testid="team-shell"]'))
    assert.ok(host.textContent?.includes('TeamMate'))

    await act(async () => {
      minimal.disposeEffects()
      await flush()
    })
    expect(minimal.stats.sseAborts).toBeGreaterThanOrEqual(1)
    expect(minimal.stats.sseCancels).toBeGreaterThanOrEqual(1)
  })

  test('container widths toggle narrow and compact layout, mobileDetail hides NavColumn and back restores it, RO disconnects', async () => {
    installResizeObserver()
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    const {host, root} = await mountPage(bundle)
    await settle()
    const shell = hostQ(host, 'team-shell')
    expect(shell.getAttribute('data-narrow')).toBe('false')
    expect(shell.getAttribute('data-compact')).toBe('false')
    const ro = FakeResizeObserver.instances.at(-1)
    assert.ok(ro !== undefined)

    await act(async () => {
      ro.emit(900)
    })
    expect(shell.getAttribute('data-compact')).toBe('true')
    expect(shell.getAttribute('data-narrow')).toBe('false')
    assert.ok(host.querySelector('aside') !== null)

    await act(async () => {
      ro.emit(1800)
    })
    expect(shell.getAttribute('data-compact')).toBe('false')

    await act(async () => {
      ro.emit(700)
    })
    expect(shell.getAttribute('data-narrow')).toBe('true')
    assert.ok(host.querySelector('aside') !== null)

    await clickNode(hostQ(host, 'member-beta'))
    await settle()
    assert.equal(host.querySelector('aside'), null)
    await clickNode(hostQ(host, 'topbar-back'))
    assert.ok(host.querySelector('aside') !== null)

    await act(async () => {
      root.unmount()
    })
    assert.equal(ro.disconnected, true)
  })
})
