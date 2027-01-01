// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, expect, test} from 'vitest'
import type {ClientApi} from '../../src/client/api'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {TeamStore} from '../../src/client/store'
import {
  MemberSessions,
  countMemberSessions,
  filterSessionsByKind,
  resolveLinkedDraftId,
  restoreErrorMessage,
  sessionKindLabel,
  sessionRelativeTime,
  type LiveSessionLike,
  type MemberSessionsProps,
} from '../../src/client/views/MemberSessions'
import type {DraftSummary, SessionBindingDto} from '../../src/shared/types'
import {countOf, flush, makeBinding, makeDraftSummary, makeFakeApi, makeHome, makeMember, makeSummary, makeSseFake, type CallRec} from './storeSpecHelpers'

const t = createDictTranslate(en)

interface Mounted {
  host: HTMLElement
  root: Root
}

const mounted: Mounted[] = []
const stores: TeamStore[] = []

afterEach(async () => {
  while (mounted.length > 0) {
    const item = mounted.pop()
    if (item !== undefined) {
      await act(async () => {
        item.root.unmount()
      })
      item.host.remove()
    }
  }
  while (stores.length > 0) {
    const s = stores.pop()
    if (s !== undefined) s.dispose()
  }
})

async function flushAll(): Promise<void> {
  for (let i = 0; i < 16; i += 1) {
    await Promise.resolve()
  }
  await flush()
}

function makeStore(overrides: Partial<ClientApi> = {}): {store: TeamStore; calls: CallRec[]} {
  const {api, calls} = makeFakeApi(overrides)
  const sse = makeSseFake()
  const store = new TeamStore({api, makeSse: sse.makeSse})
  stores.push(store)
  return {store, calls}
}

interface SpyState {
  back: number
  startTraining: number
  startChat: number
  workbench: string[]
  native: string[]
  draft: string[]
  versions: number
}

function makeSpies(): SpyState {
  return {back: 0, startTraining: 0, startChat: 0, workbench: [], native: [], draft: [], versions: 0}
}

function makeProps(store: TeamStore, spies: SpyState, over: Partial<MemberSessionsProps> = {}): MemberSessionsProps {
  return {
    store,
    t,
    tmSlug: 'alpha',
    liveSessions: new Map<string, LiveSessionLike>(),
    onBack: () => {
      spies.back += 1
    },
    onStartTraining: () => {
      spies.startTraining += 1
    },
    onStartChat: () => {
      spies.startChat += 1
    },
    onOpenWorkbench: id => {
      spies.workbench.push(id)
    },
    onOpenNative: id => {
      spies.native.push(id)
    },
    onOpenDraft: id => {
      spies.draft.push(id)
    },
    onOpenVersions: () => {
      spies.versions += 1
    },
    ...over,
  }
}

async function mountView(props: MemberSessionsProps): Promise<Mounted> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const item = {host, root}
  mounted.push(item)
  await act(async () => {
    root.render(<MemberSessions {...props} />)
    await flushAll()
  })
  return item
}

async function updateView(item: Mounted, props: MemberSessionsProps): Promise<void> {
  await act(async () => {
    item.root.render(<MemberSessions {...props} />)
    await flushAll()
  })
}

async function click(el: Element | null): Promise<void> {
  assert.ok(el instanceof HTMLElement, 'expected clickable HTMLElement')
  await act(async () => {
    el.click()
    await flushAll()
  })
}

async function press(el: Element, key: string): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}))
    await flushAll()
  })
}

function mustQuery(scope: ParentNode, selector: string): Element {
  const el = scope.querySelector(selector)
  assert.ok(el !== null, `missing selector ${selector}`)
  return el
}

function queryOrNull(scope: ParentNode, selector: string): HTMLElement | null {
  return scope.querySelector<HTMLElement>(selector)
}

function rowFor(host: HTMLElement, sessionId: string): HTMLElement {
  const el = queryOrNull(host, `[data-session-id="${sessionId}"]`)
  assert.ok(el !== null, `missing row ${sessionId}`)
  return el
}

function hasRow(host: HTMLElement, sessionId: string): boolean {
  return queryOrNull(host, `[data-session-id="${sessionId}"]`) !== null
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.trim() === text)
  assert.ok(found !== undefined, `missing button with text: ${text}`)
  return found
}

function buttonByTextOrNull(scope: ParentNode, text: string): HTMLButtonElement | null {
  return Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.trim() === text) ?? null
}

function buttonStartingWith(scope: ParentNode, prefix: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.startsWith(prefix))
  assert.ok(found !== undefined, `missing button starting with: ${prefix}`)
  return found
}

function bindingOf(sessionId: string, over: Partial<SessionBindingDto> = {}): SessionBindingDto {
  return {...makeBinding(sessionId, 'alpha'), ...over}
}

function bindingsApi(list: SessionBindingDto[]): Partial<ClientApi> {
  return {getSessionBindings: () => Promise.resolve({bindings: list})}
}

function rejectWith(message: string): () => Promise<never> {
  return () => Promise.reject(new Error(message))
}

describe('MemberSessions pure helpers', () => {
  test('filterSessionsByKind filters all, training and chat without mutating input', () => {
    const rows = [
      {kind: 'training' as const, id: 't1'},
      {kind: 'chat' as const, id: 'c1'},
      {kind: 'training' as const, id: 't2'},
    ]
    const all = filterSessionsByKind(rows, 'all')
    expect(all).toEqual(rows)
    expect(all).not.toBe(rows)
    expect(filterSessionsByKind(rows, 'training').map(r => r.id)).toEqual(['t1', 't2'])
    expect(filterSessionsByKind(rows, 'chat').map(r => r.id)).toEqual(['c1'])
    expect(filterSessionsByKind([], 'chat')).toEqual([])
  })

  test('countMemberSessions totals training, chat and running counts', () => {
    expect(countMemberSessions([])).toEqual({total: 0, training: 0, chat: 0, running: 0})
    const rows = [
      {kind: 'training' as const, running: true},
      {kind: 'training' as const, running: false},
      {kind: 'chat' as const, running: true},
    ]
    expect(countMemberSessions(rows)).toEqual({total: 3, training: 2, chat: 1, running: 2})
  })

  test('sessionKindLabel and sessionRelativeTime map every label branch', () => {
    expect(sessionKindLabel(t, 'training')).toBe('Training')
    expect(sessionKindLabel(t, 'chat')).toBe('Chat')
    const ts = 1_700_000_000_000
    expect(sessionRelativeTime(t, ts - 5_000, ts)).toBe('Just now')
    expect(sessionRelativeTime(t, ts - 120_000, ts)).toBe('2m ago')
    expect(sessionRelativeTime(t, ts - 7_200_000, ts)).toBe('2h ago')
    expect(sessionRelativeTime(t, ts - 172_800_000, ts)).toBe('2d ago')
  })

  test('resolveLinkedDraftId checks null, drafts list, detail open drafts and missing ids', () => {
    const list = [{id: 'd-list'}]
    const detail = [{id: 'd-detail'}]
    expect(resolveLinkedDraftId(null, list, detail)).toBe(null)
    expect(resolveLinkedDraftId('d-list', list, detail)).toBe('d-list')
    expect(resolveLinkedDraftId('d-detail', list, detail)).toBe('d-detail')
    expect(resolveLinkedDraftId('d-gone', list, detail)).toBe(null)
    expect(resolveLinkedDraftId(null, [], [])).toBe(null)
  })

  test('restoreErrorMessage prefers non-empty Error message and falls back otherwise', () => {
    expect(restoreErrorMessage(new Error('denied'), 'fallback')).toBe('denied')
    expect(restoreErrorMessage(new Error(''), 'fallback')).toBe('fallback')
    expect(restoreErrorMessage('raw failure', 'fallback')).toBe('fallback')
    expect(restoreErrorMessage(null, 'fallback')).toBe('fallback')
  })
})

describe('MemberSessions view', () => {
  test('resolves member header from detail with version pill, counts and avatar', async () => {
    const {store} = makeStore({
      ...bindingsApi([bindingOf('s-t1'), bindingOf('s-c1', {kind: 'chat'})]),
      getMember: () => Promise.resolve({...makeMember('alpha'), summary: {...makeSummary('alpha'), title: 'Alpha Reviewer', hue: 'celadon', version: '1.4.0'}}),
      getOverview: () => Promise.resolve({...makeHome(), teammates: [makeSummary('other-slug')]}),
    })
    const {host} = await mountView(makeProps(store, makeSpies()))
    expect(mustQuery(host, '[data-testid="member-sessions-title"]').textContent).toBe('Alpha Reviewer')
    expect(mustQuery(host, '[data-testid="member-version"]').textContent).toBe('1.4.0')
    expect(mustQuery(host, '[data-testid="session-counts"]').textContent).toBe('1 Training · 1 Chat')
    expect(mustQuery(host, '[role="img"]').getAttribute('aria-label')).toBe('Alpha Reviewer')
  })

  test('falls back to overview summary when member detail is unavailable', async () => {
    const alphaSummary = {...makeSummary('alpha'), title: 'Alpha From Overview', version: '2.1.0', hue: 'iris' as const}
    const {store} = makeStore({...bindingsApi([bindingOf('s-ov')]), getMember: rejectWith('member missing'), getOverview: () => Promise.resolve({...makeHome(), teammates: [alphaSummary]})})
    const {host} = await mountView(makeProps(store, makeSpies()))
    expect(mustQuery(host, '[data-testid="member-sessions-title"]').textContent).toBe('Alpha From Overview')
    expect(mustQuery(host, '[data-testid="member-version"]').textContent).toBe('2.1.0')
  })

  test('falls back to tmSlug and hides version pill when neither detail nor overview has member', async () => {
    const {store} = makeStore({getMember: rejectWith('no detail'), getOverview: () => Promise.resolve({...makeHome(), teammates: []})})
    const {host} = await mountView(makeProps(store, makeSpies()))
    expect(mustQuery(host, '[data-testid="member-sessions-title"]').textContent).toBe('alpha')
    expect(queryOrNull(host, '[data-testid="member-version"]')).toBe(null)
  })

  test('merges live sessions with bindings, excludes other members, and shows linked draft and hints', async () => {
    const now = Date.now()
    const openDraft: DraftSummary = {...makeDraftSummary('draft-live', 'alpha'), title: 'Pending polish'}
    const list = [
      bindingOf('s-tr-run', {kind: 'training', title: 'Stored train', activeDraftId: 'draft-live', lastActivityAt: now - 120_000}),
      bindingOf('s-chat-idle', {kind: 'chat', title: 'Native chat title', activeDraftId: null, lastActivityAt: now - 10_000}),
      bindingOf('s-other', {tmSlug: 'beta', kind: 'training', title: 'Other member session'}),
    ]
    const {store} = makeStore({...bindingsApi(list), listDrafts: () => Promise.resolve({items: [openDraft], stats: {draftCount: 1, teammateCount: 1, itemCount: 2}})})
    const liveSessions = new Map<string, LiveSessionLike>([
      ['s-tr-run', {displayTitle: 'Live Train Override', running: true, updatedAt: now - 60_000}],
      ['s-chat-idle', {title: '', running: false}],
    ])
    const spies = makeSpies()
    const {host} = await mountView(makeProps(store, spies, {liveSessions}))
    const trRow = rowFor(host, 's-tr-run')
    expect(trRow.textContent).toContain('Live Train Override')
    expect(trRow.textContent).toContain('Training')
    expect(trRow.textContent).toContain('1m ago')
    assert.ok(trRow.querySelector('[data-testid="running-dot"]') !== null)
    expect(trRow.textContent).toContain(t('sessions.linkedDraft'))
    const chatRow = rowFor(host, 's-chat-idle')
    expect(chatRow.textContent).toContain('Native chat title')
    expect(chatRow.textContent).toContain('Chat')
    expect(chatRow.textContent).toContain('Just now')
    assert.ok(chatRow.querySelector('[data-testid="idle-dot"]') !== null)
    expect(chatRow.textContent).toContain(t('sessions.nativeChatHint'))
    expect(hasRow(host, 's-other')).toBe(false)
    await click(buttonByText(trRow, t('sessions.linkedDraft')))
    expect(spies.draft).toEqual(['draft-live'])
  })

  test('links draft from memberDetail.openDrafts and renders accepted version chips calling onOpenVersions', async () => {
    const detailDraft = makeDraftSummary('d-detail', 'alpha')
    const list = [
      bindingOf('s-detail-draft', {activeDraftId: 'd-detail'}),
      bindingOf('s-closed-draft', {activeDraftId: 'd-closed', acceptedVersions: ['1.1.0', '1.2.0']}),
      bindingOf('s-none', {activeDraftId: null, acceptedVersions: []}),
    ]
    const {store} = makeStore({
      ...bindingsApi(list),
      getMember: () => Promise.resolve(makeMember('alpha', [detailDraft])),
      listDrafts: () => Promise.resolve({items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}}),
    })
    const spies = makeSpies()
    const {host} = await mountView(makeProps(store, spies))
    await click(buttonByText(rowFor(host, 's-detail-draft'), t('sessions.linkedDraft')))
    expect(spies.draft).toEqual(['d-detail'])
    const chipRow = rowFor(host, 's-closed-draft')
    expect(chipRow.textContent).toContain(t('sessions.producedVersions'))
    expect(chipRow.textContent).not.toContain(t('sessions.linkedDraft'))
    await click(buttonByText(chipRow, '1.1.0'))
    await click(buttonByText(chipRow, '1.2.0'))
    expect(spies.versions).toBe(2)
    expect(rowFor(host, 's-none').textContent).toContain(t('sessions.noDraftYet'))
    expect(buttonByTextOrNull(rowFor(host, 's-none'), t('sessions.linkedDraft'))).toBe(null)
  })

  test('switches kind filter by SegPills click and keyboard Arrow/Home/End/non-nav keys and shows empty state', async () => {
    const list = [bindingOf('f-t1', {kind: 'training'}), bindingOf('f-c1', {kind: 'chat'}), bindingOf('f-c2', {kind: 'chat'})]
    const {store} = makeStore(bindingsApi(list))
    const {host} = await mountView(makeProps(store, makeSpies()))
    expect(host.querySelectorAll('[data-session-id]').length).toBe(3)
    const filterBar = mustQuery(host, '[data-testid="kind-filter"]')

    await click(buttonStartingWith(filterBar, t('sessions.kindChat')))
    expect(hasRow(host, 'f-t1')).toBe(false)
    expect(hasRow(host, 'f-c1')).toBe(true)
    expect(hasRow(host, 'f-c2')).toBe(true)

    await click(buttonStartingWith(filterBar, t('sessions.kindTraining')))
    expect(hasRow(host, 'f-t1')).toBe(true)
    expect(hasRow(host, 'f-c1')).toBe(false)

    const trainingPill = buttonStartingWith(filterBar, t('sessions.kindTraining'))
    await press(trainingPill, 'ArrowRight')
    expect(hasRow(host, 'f-t1')).toBe(false)
    expect(hasRow(host, 'f-c1')).toBe(true)
    expect(document.activeElement).toBe(buttonStartingWith(filterBar, t('sessions.kindChat')))

    await press(buttonStartingWith(filterBar, t('sessions.kindChat')), 'ArrowRight')
    expect(host.querySelectorAll('[data-session-id]').length).toBe(3)

    await press(buttonStartingWith(filterBar, t('sessions.kindAll')), 'End')
    expect(hasRow(host, 'f-t1')).toBe(false)
    await press(buttonStartingWith(filterBar, t('sessions.kindChat')), 'Home')
    expect(hasRow(host, 'f-t1')).toBe(true)
    await press(buttonStartingWith(filterBar, t('sessions.kindAll')), 'ArrowLeft')
    expect(hasRow(host, 'f-t1')).toBe(false)
    await press(buttonStartingWith(filterBar, t('sessions.kindChat')), 'ArrowLeft')
    expect(hasRow(host, 'f-t1')).toBe(true)
    await press(buttonStartingWith(filterBar, t('sessions.kindTraining')), 'Enter')
    expect(hasRow(host, 'f-t1')).toBe(true)

    const onlyTrainingStore = makeStore(bindingsApi([bindingOf('only-t', {kind: 'training'})])).store
    const second = await mountView(makeProps(onlyTrainingStore, makeSpies()))
    await click(buttonStartingWith(mustQuery(second.host, '[data-testid="kind-filter"]'), t('sessions.kindChat')))
    expect(second.host.querySelectorAll('[data-session-id]').length).toBe(0)
    expect(mustQuery(second.host, '[data-testid="sessions-empty"]').textContent).toBe(t('sessions.empty'))
  })

  test('invokes back, new training, new chat, row title and right action callbacks per kind', async () => {
    const {store} = makeStore(bindingsApi([bindingOf('act-tr', {kind: 'training'}), bindingOf('act-ch', {kind: 'chat'})]))
    const spies = makeSpies()
    const {host} = await mountView(makeProps(store, spies))
    await click(buttonByText(host, t('common.back')))
    expect(spies.back).toBe(1)
    await click(buttonByText(host, t('sessions.newTraining')))
    expect(spies.startTraining).toBe(1)
    await click(buttonByText(host, t('sessions.newChat')))
    expect(spies.startChat).toBe(1)

    const trRow = rowFor(host, 'act-tr')
    await click(buttonByText(trRow, t('sessions.continue')))
    expect(spies.workbench).toEqual(['act-tr'])
    await click(buttonByText(trRow, 'act-tr'))
    expect(spies.workbench).toEqual(['act-tr', 'act-tr'])

    const chRow = rowFor(host, 'act-ch')
    await click(buttonByText(chRow, t('sessions.openNative')))
    expect(spies.native).toEqual(['act-ch'])
    await click(buttonByText(chRow, 'act-ch'))
    expect(spies.native).toEqual(['act-ch', 'act-ch'])
  })

  test('restores deleted training and chat rows on success and refreshes bindings so normal actions appear', async () => {
    let current = [
      bindingOf('del-tr', {kind: 'training', memberDeleted: true, live: false, title: 'Archived train'}),
      bindingOf('del-ch', {kind: 'chat', memberDeleted: true, live: false, title: 'Archived chat'}),
      bindingOf('live-tr', {kind: 'training', memberDeleted: false}),
    ]
    const {store, calls} = makeStore({
      getSessionBindings: () => Promise.resolve({bindings: current}),
      restoreMember: req => {
        current = current.map(b => (b.tmSlug === req.slug ? {...b, memberDeleted: false, live: true} : b))
        return Promise.resolve({slug: req.slug, version: '1.0.0'})
      },
    })
    const spies = makeSpies()
    const {host} = await mountView(makeProps(store, spies))
    expect(rowFor(host, 'del-tr').textContent).toContain(t('sessions.memberDeleted'))
    expect(rowFor(host, 'del-ch').textContent).toContain(t('sessions.memberDeleted'))
    expect(buttonByTextOrNull(rowFor(host, 'live-tr'), t('sessions.continue'))).not.toBe(null)
    await click(buttonByText(rowFor(host, 'del-tr'), t('sessions.restore')))
    expect(queryOrNull(host, '[data-testid="restore-error"]')).toBe(null)
    expect(buttonByTextOrNull(rowFor(host, 'del-tr'), t('sessions.restore'))).toBe(null)
    expect(buttonByTextOrNull(rowFor(host, 'del-tr'), t('sessions.continue'))).not.toBe(null)
    expect(rowFor(host, 'del-tr').textContent).not.toContain(t('sessions.memberDeleted'))
    expect(buttonByTextOrNull(rowFor(host, 'del-ch'), t('sessions.openNative'))).not.toBe(null)
    expect(rowFor(host, 'del-ch').textContent).not.toContain(t('sessions.memberDeleted'))
    expect(countOf(calls, 'restoreMember')).toBe(1)
    expect(spies.workbench).toEqual([])
    expect(spies.native).toEqual([])

    let chatDeleted = true
    const chatOnly = makeStore({
      getSessionBindings: () => Promise.resolve({bindings: [bindingOf('del-chat-only', {kind: 'chat', memberDeleted: chatDeleted})]}),
      restoreMember: req => {
        chatDeleted = false
        return Promise.resolve({slug: req.slug, version: '1.0.1'})
      },
    })
    const second = await mountView(makeProps(chatOnly.store, makeSpies()))
    await click(buttonByText(rowFor(second.host, 'del-chat-only'), t('sessions.restore')))
    expect(buttonByTextOrNull(rowFor(second.host, 'del-chat-only'), t('sessions.openNative'))).not.toBe(null)
  })

  test('shows inline restore errors for Error and non-Error rejections and clears on next attempt', async () => {
    let mode: 'emptyError' | 'stringError' | 'reject' = 'reject'
    const {store} = makeStore({
      ...bindingsApi([bindingOf('fail-del', {memberDeleted: true})]),
      restoreMember: () => {
        if (mode === 'reject') return Promise.reject(new Error('Restore RPC failed'))
        if (mode === 'emptyError') return Promise.reject(new Error(''))
        return Promise.reject('plain string failure')
      },
    })
    const {host} = await mountView(makeProps(store, makeSpies()))
    const row = rowFor(host, 'fail-del')
    await click(buttonByText(row, t('sessions.restore')))
    expect(mustQuery(host, '[data-testid="restore-error"]').textContent).toContain('Restore RPC failed')

    mode = 'emptyError'
    await click(buttonByText(row, t('sessions.restore')))
    expect(mustQuery(host, '[data-testid="restore-error"]').textContent).toContain(t('action.restoreTeammate'))

    mode = 'stringError'
    await click(buttonByText(row, t('sessions.restore')))
    expect(mustQuery(host, '[data-testid="restore-error"]').textContent).toContain(t('action.restoreTeammate'))
    expect(buttonByText(row, t('sessions.restore')).disabled).toBe(false)
  })

  test('shows bindings error banner with retry and reloads sessions on retry click', async () => {
    let failing = true
    const {store, calls} = makeStore({
      getSessionBindings: () => {
        if (failing) return Promise.reject(new Error('Bindings offline'))
        return Promise.resolve({bindings: [bindingOf('after-retry')]})
      },
    })
    const {host} = await mountView(makeProps(store, makeSpies()))
    expect(mustQuery(host, '[data-testid="bindings-error"]').textContent).toContain('Bindings offline')
    expect(queryOrNull(host, '[data-testid="sessions-empty"]')).not.toBe(null)
    failing = false
    await click(buttonByText(mustQuery(host, '[data-testid="bindings-error"]'), t('common.retry')))
    expect(queryOrNull(host, '[data-testid="bindings-error"]')).toBe(null)
    expect(hasRow(host, 'after-retry')).toBe(true)
    expect(countOf(calls, 'getSessionBindings')).toBe(2)
  })

  test('updates live session rows when liveSessions prop changes and leaves other store state intact', async () => {
    const {store} = makeStore(bindingsApi([bindingOf('live-prop', {title: 'Initial title'})]))
    const spies = makeSpies()
    const props = makeProps(store, spies)
    const item = await mountView(props)
    expect(rowFor(item.host, 'live-prop').textContent).toContain('Initial title')
    const nextLive = new Map<string, LiveSessionLike>([['live-prop', {displayTitle: 'Live updated title', running: true}]])
    await updateView(item, {...props, liveSessions: nextLive})
    expect(rowFor(item.host, 'live-prop').textContent).toContain('Live updated title')
    assert.ok(item.host.querySelector('[data-testid="running-dot"]') !== null)
  })
})
