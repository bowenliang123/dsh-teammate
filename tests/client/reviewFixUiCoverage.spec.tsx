// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {ActiveView} from '../../src/client/viewRegistry'
import {HomeView} from '../../src/client/views/HomeView'
import {MemberDetail} from '../../src/client/views/MemberDetail'
import {LIMITS} from '../../src/shared/constants'
import type {HomeData} from '../../src/shared/types'
import {richHome, createHarness, clickNode, t} from './homeTaskFixtures'
import {makeSessionFlows} from './memberTestHelpers'
import {makeHome, makeMember, makeSummary, setup, flush} from './storeSpecHelpers'

const harness = createHarness()
const cleanups: Array<() => Promise<void>> = []
const origScrollDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')

afterEach(async () => {
  if (origScrollDesc !== undefined) Object.defineProperty(Element.prototype, 'scrollIntoView', origScrollDesc)
  await harness.cleanup()
  for (const c of cleanups.splice(0)) await c()
})

function mountC(el: ReturnType<typeof createElement>) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(el)
  })
  const unmount = async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
  cleanups.push(unmount)
  return host
}

function setFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', {value: files, configurable: true})
}

async function fireChange(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new Event('input', {bubbles: true}))
    input.dispatchEvent(new Event('change', {bubbles: true}))
    await new Promise(r => setTimeout(r, 25))
  })
}

describe('HomeView hero/stat/import interactions coverage', () => {
  test('import popover toggle/escape/items, stat card callbacks, ghost drafts, scrollIntoView and avatar stack', async () => {
    const homeData: HomeData = {...richHome(), stats: {...richHome().stats, draftBatchCount: 2, draftItemCount: 3}}
    const {store} = setup({getOverview: () => Promise.resolve(homeData)})
    await store.ensureOverview()
    const createdTabs: string[] = []
    const boardOpens: string[] = []
    let scrolled = 0
    Element.prototype.scrollIntoView = () => {
      scrolled += 1
    }
    const host = mountC(
      createElement(HomeView, {
        store,
        t,
        portal: p => p.children as never,
        flows: makeSessionFlows({api: storeApiStub(store)}).flows,
        onOpenCreate: tab => {
          createdTabs.push(tab)
        },
        onOpenMember: () => {},
        onOpenDraft: () => {},
        onOpenBoard: () => {
          boardOpens.push('b')
        },
      }),
    )
    const importBtn = host.querySelector('[data-testid="home-hero-import"]') as HTMLButtonElement
    await clickNode(importBtn)
    assert.equal(importBtn.getAttribute('aria-expanded'), 'true')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
      await Promise.resolve()
    })
    assert.equal(importBtn.getAttribute('aria-expanded'), 'false')

    await clickNode(importBtn)
    let hiddenClicked = 0
    const zipInput = host.querySelector('[data-testid="home-zip-input"]') as HTMLInputElement
    zipInput.addEventListener('click', () => {
      hiddenClicked += 1
    })
    await clickNode(host.querySelector('[data-testid="home-import-zip-item"]') as HTMLElement)
    assert.equal(hiddenClicked, 1)

    setFiles(zipInput, [])
    await fireChange(zipInput)
    assert.equal(store.getSnapshot().notice, null)

    await clickNode(host.querySelector('[data-testid="home-stat-teammates"]') as HTMLElement)
    assert.equal(scrolled, 1)
    await clickNode(host.querySelector('[data-testid="home-stat-drafts"]') as HTMLElement)
    assert.equal(store.getSnapshot().selection.view, 'drafts')
    store.dispatchSelection({type: 'navFeature', view: 'home'})
    await clickNode(host.querySelector('[data-testid="home-stat-tasks"]') as HTMLElement)
    assert.deepEqual(boardOpens, ['b'])
    assert.equal(store.getSnapshot().selection.view, 'board')
    store.dispatchSelection({type: 'navFeature', view: 'home'})
    await clickNode(host.querySelector('[data-testid="home-hero-drafts"]') as HTMLElement)
    assert.equal(store.getSnapshot().selection.view, 'drafts')
    store.dispose()
    void createdTabs
  })

  test('HomeView import Host menu, zip upload success without handler and rejection notice and avg card without onOpenBoard', async () => {
    const homeData: HomeData = {...richHome(), stats: {...richHome().stats, draftBatchCount: 0}}
    const {store} = setup({getOverview: () => Promise.resolve(homeData)})
    await store.ensureOverview()
    const createdTabs: string[] = []
    const host = mountC(
      createElement(HomeView, {
        store,
        t,
        portal: p => p.children as never,
        flows: makeSessionFlows({api: storeApiStub(store)}).flows,
        onOpenCreate: tab => {
          createdTabs.push(tab)
        },
        onOpenMember: () => {},
        onOpenDraft: () => {},
      }),
    )
    assert.equal(host.querySelector('[data-testid="home-hero-drafts"]'), null)
    await clickNode(host.querySelector('[data-testid="home-stat-avg"]') as HTMLElement)
    assert.equal(store.getSnapshot().selection.view, 'board')
    store.dispatchSelection({type: 'navFeature', view: 'home'})

    await clickNode(host.querySelector('[data-testid="home-hero-import"]') as HTMLElement)
    await clickNode(host.querySelector('[data-testid="home-import-host-item"]') as HTMLElement)
    assert.deepEqual(createdTabs, ['import'])

    const zipInput = host.querySelector('[data-testid="home-zip-input"]') as HTMLInputElement
    const okFile = new File([new Uint8Array([80, 75, 3, 4, 1, 2, 3])], 'ok.zip')
    setFiles(zipInput, [okFile])
    await fireChange(zipInput)
    assert.equal(store.getSnapshot().notice, null)

    const badFile = new File([new Uint8Array([1, 2, 3])], 'bad.zip')
    Object.defineProperty(badFile, 'arrayBuffer', {value: () => Promise.reject(new Error('zip-read-boom'))})
    setFiles(zipInput, [badFile])
    await fireChange(zipInput)
    assert.ok(store.getSnapshot().notice !== null)
    store.dispose()
    void LIMITS
  })

  test('ActiveView home onImportZipBytes runs importZipBytes, refreshes overview and navigates to imported member', async () => {
    const importedSlug = 'imported-home-slug'
    const {store, api} = setup({
      getOverview: () => Promise.resolve(makeHome()),
      getMember: req => Promise.resolve(makeMember(req.slug)),
      importZipBytes: async () => ({slug: importedSlug, version: '0.1.0'}),
    })
    const flows = makeSessionFlows({api}).flows
    const host = mountC(createElement(ActiveView, {store, t, portal: p => p.children as never, flows, api, liveSessions: new Map(), view: 'home', onOpenCreate: () => {}, onStartGuide: () => {}}))
    const zipInput = host.querySelector('[data-testid="home-zip-input"]') as HTMLInputElement
    const file = new File([new Uint8Array([80, 75, 3, 4, 5])], 'pkg.zip')
    setFiles(zipInput, [file])
    await fireChange(zipInput)
    assert.equal(store.getSnapshot().selection.view, 'member')
    assert.equal(store.getSnapshot().selection.memberId, importedSlug)
    store.dispose()
  })
})

function storeApiStub(store: ReturnType<typeof setup>['store']): ReturnType<typeof setup>['api'] {
  void store
  return setup().api
}

describe('MemberDetail draft pill and live tag coverage', () => {
  test('draft pill switches to training tab and live tag renders when no drafts', async () => {
    const dWithDrafts = {...makeMember('m1'), openDrafts: []}
    void dWithDrafts
    const {store, api} = setup({getMember: req => Promise.resolve({...makeMember(req.slug), summary: {...makeSummary('m1'), openDraftCount: 2, openDraftItemCount: 3}, openDrafts: []})})
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'resume', hasDrafts: true})
    const flows = makeSessionFlows({api}).flows
    const host = mountC(createElement(MemberDetail, {store, t, tmSlug: 'm1', flows, api, liveSessions: new Map(), onOpenMemberSessions: () => {}, onLoadVersionDiff: async () => ({files: []})}))
    await act(async () => {
      await flush()
      await new Promise(r => setTimeout(r, 30))
    })
    const pill = host.querySelector('[data-testid="md-draft-pill"]') as HTMLButtonElement
    assert.ok(pill !== null)
    assert.ok(host.querySelector('[data-testid="md-facts-card"]') !== null)
    assert.ok(host.querySelector('[data-testid="md-perm-exempt"]') !== null)
    await clickNode(pill)
    assert.equal(store.getSnapshot().selection.tab, 'training')
    store.dispose()

    const {store: s2, api: a2} = setup({getMember: req => Promise.resolve({...makeMember(req.slug), summary: {...makeSummary('m1'), avg: null, openDraftCount: 0}})})
    s2.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'resume', hasDrafts: false})
    const h2 = mountC(
      createElement(MemberDetail, {
        store: s2,
        t,
        tmSlug: 'm1',
        flows: makeSessionFlows({api: a2}).flows,
        api: a2,
        liveSessions: new Map(),
        onOpenMemberSessions: () => {},
        onLoadVersionDiff: async () => ({files: []}),
      }),
    )
    await act(async () => {
      await flush()
      await new Promise(r => setTimeout(r, 30))
    })
    assert.equal(h2.querySelector('[data-testid="md-draft-pill"]'), null)
    assert.ok(h2.querySelector('[data-testid="md-facts-card"]')?.textContent?.includes('—'))
    s2.dispose()
  })
})
