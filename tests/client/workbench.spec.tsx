// @vitest-environment jsdom
import {act} from 'react'
import {afterEach, describe, expect, test} from 'vitest'
import type {RemoteResultLike} from '../../src/client/services'
import {findDraftCard, parseKindFilter, pickTranscriptScrollTarget, sessionMenuItems, shouldLoadOlderOnScroll, shouldSendOnKey, errorMessageOf} from '../../src/client/views/TrainingWorkbench'
import type {SessionBindingDto} from '../../src/shared/types'
import {makeBinding, countOf, lastArg, makeTranscriptPage} from './storeSpecHelpers'
import {
  OK_RESULT,
  byTestId,
  byTestIdOrNull,
  cleanupWorkbenchTests,
  clickEl,
  deferred,
  fireScroll,
  flushAct,
  inputText,
  makeDraft,
  makeFakeSessions,
  makeFlows,
  makeProps,
  makeStoreHandle,
  makeUiWorkspaceSpy,
  makeWb,
  mountWb,
  mustQuery,
  pressKey,
  rerenderWb,
  runInAct,
  t,
  unmountWb,
} from './workbenchFixtures'

afterEach(async () => {
  await cleanupWorkbenchTests()
})

function bindingRow(sessionId: string, tmSlug: string, over: Partial<SessionBindingDto> = {}): SessionBindingDto {
  return {...makeBinding(sessionId, tmSlug), ...over}
}

function idsOf(items: Array<{sessionId: string}>): string[] {
  return items.map(item => item.sessionId)
}

describe('TrainingWorkbench pure helpers', () => {
  test('shouldSendOnKey covers Enter, Shift, IME composing, 229 and non-Enter keys', () => {
    expect(shouldSendOnKey('Enter', false, false, 13)).toBe(true)
    expect(shouldSendOnKey('Enter', true, false, 13)).toBe(false)
    expect(shouldSendOnKey('Enter', false, true, 13)).toBe(false)
    expect(shouldSendOnKey('Enter', false, false, 229)).toBe(false)
    expect(shouldSendOnKey('a', false, false, 65)).toBe(false)
  })

  test('pickTranscriptScrollTarget handles null and scrollable element', () => {
    expect(() => {
      pickTranscriptScrollTarget(null)
    }).not.toThrow()
    const el = document.createElement('div')
    Object.defineProperty(el, 'scrollHeight', {configurable: true, value: 520})
    el.scrollTop = 0
    pickTranscriptScrollTarget(el)
    expect(el.scrollTop).toBe(520)
  })

  test('shouldLoadOlderOnScroll requires near-top, idle and hasMoreBefore', () => {
    expect(shouldLoadOlderOnScroll(0, false, true)).toBe(true)
    expect(shouldLoadOlderOnScroll(39, false, true)).toBe(true)
    expect(shouldLoadOlderOnScroll(40, false, true)).toBe(false)
    expect(shouldLoadOlderOnScroll(10, true, true)).toBe(false)
    expect(shouldLoadOlderOnScroll(10, false, false)).toBe(false)
  })

  test('errorMessageOf prefers non-empty Error message and falls back otherwise', () => {
    expect(errorMessageOf(new Error('denied'), 'fallback')).toBe('denied')
    expect(errorMessageOf(new Error(''), 'fallback')).toBe('fallback')
    expect(errorMessageOf('plain failure', 'fallback')).toBe('fallback')
    expect(errorMessageOf(null, 'fallback')).toBe('fallback')
  })

  test('sessionMenuItems filters training bindings, create sessions, current fallback and empty titles', () => {
    const bindings = [
      bindingRow('s1', 'alpha', {kind: 'training', purpose: 'train', title: 'Train One'}),
      bindingRow('s2', 'alpha', {kind: 'chat', purpose: 'train', title: 'Chat Item'}),
      bindingRow('s3', 'beta', {kind: 'training', purpose: 'train', title: 'Other member'}),
      bindingRow('s4', '', {kind: 'training', purpose: 'create', title: 'Create draft session'}),
      bindingRow('s5', '', {kind: 'training', purpose: 'train', title: ''}),
      bindingRow('s6', 'beta', {kind: 'training', purpose: 'create', title: 'Named create'}),
    ]
    const alphaItems = sessionMenuItems(bindings, 'alpha', 's1', 'Live Alpha')
    expect(idsOf(alphaItems)).toEqual(['s1', 's2'])
    expect(alphaItems[0].current).toBe(true)

    const withFallback = sessionMenuItems(bindings, 'alpha', 's-missing', 'Missing Live')
    expect(idsOf(withFallback)).toEqual(['s1', 's2', 's-missing'])
    expect(withFallback.at(-1)).toEqual({sessionId: 's-missing', title: 'Missing Live', tmSlug: 'alpha', current: true, kind: 'training'})

    const emptyTitleFallback = sessionMenuItems([], 'alpha', 's-only', '')
    expect(emptyTitleFallback).toEqual([{sessionId: 's-only', title: 's-only', tmSlug: 'alpha', current: true, kind: 'training'}])

    const createItems = sessionMenuItems(bindings, '', 's4', 'Create')
    expect(idsOf(createItems)).toEqual(['s4', 's5', 's6'])
    expect(createItems.at(1)?.title).toBe('s5')
  })

  test('findDraftCard matches by key, text path, fallback first card, null root and empty root', () => {
    expect(findDraftCard(null, null)).toBe(null)
    expect(findDraftCard(null, 'x')).toBe(null)
    const empty = document.createElement('div')
    expect(findDraftCard(empty, null)).toBe(null)
    expect(findDraftCard(empty, 'x')).toBe(null)

    const root = document.createElement('div')
    root.innerHTML = '<article data-chg-key="k1"><span>First card</span></article><article data-chg-key="k2"><span>units/delivery.md</span></article>'
    expect(findDraftCard(root, null)?.getAttribute('data-chg-key')).toBe('k1')
    expect(findDraftCard(root, 'k2')?.getAttribute('data-chg-key')).toBe('k2')
    expect(findDraftCard(root, 'units/delivery.md')?.getAttribute('data-chg-key')).toBe('k2')
    expect(findDraftCard(root, 'not-found')?.getAttribute('data-chg-key')).toBe('k1')
  })

  test('parseKindFilter accepts all and known ChangeKinds, rejects unknown strings', () => {
    expect(parseKindFilter('all')).toBe('all')
    expect(parseKindFilter('prompt')).toBe('prompt')
    expect(parseKindFilter('permission')).toBe('permission')
    expect(parseKindFilter('unknown-kind')).toBe('all')
    const kind = parseKindFilter('skill')
    expect(kind).toBe('skill')
  })
})

describe('TrainingWorkbench context bar and mounting', () => {
  test('loading skeleton renders while workbench loads then resolves to no-draft state and empty transcript hint', async () => {
    const gate = deferred<ReturnType<typeof makeWb>>()
    let calls = 0
    const {store} = makeStoreHandle({
      api: {
        getWorkbench: () => {
          calls += 1
          return gate.promise
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(byTestId('wb-loading', host).textContent).toBe(t('common.loading'))
    expect(byTestIdOrNull('wb-chat-pane', host)).toBe(null)
    expect(calls).toBe(1)
    gate.resolve(makeWb('sess-1', 'alpha', null, false))
    await flushAct()
    expect(byTestIdOrNull('wb-loading', host)).toBe(null)
    expect(byTestId('wb-no-draft', host).textContent).toContain(t('wb.noDraftYet'))
    expect(byTestId('wb-empty-hint', host).textContent).toBe(t('wb.emptyHint'))
  })

  test('mount effects ensure workbench, transcript, session bindings and overview and show lock tag when locked', async () => {
    const {store, calls} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', makeDraft('draft-1'))})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(countOf(calls, 'getWorkbench')).toBeGreaterThanOrEqual(1)
    expect(countOf(calls, 'readTranscript')).toBeGreaterThanOrEqual(1)
    expect(countOf(calls, 'getSessionBindings')).toBeGreaterThanOrEqual(1)
    expect(countOf(calls, 'getOverview')).toBeGreaterThanOrEqual(1)
    expect(host.textContent).toContain(t('kind.training'))
    expect(host.textContent).toContain('v1.0.0')
    expect(byTestIdOrNull('wb-lock-tag', host)).toBe(null)
    await runInAct(() => {
      store.applyMode('sess-1', {mode: 'alpha', locked: true, roleKind: 'training', trainingSlug: 'alpha'})
    })
    expect(byTestId('wb-lock-tag', host).textContent).toBe(t('mode.trainingLocked'))
  })

  test('session switcher lists member training sessions plus current fallback and dispatches selection actions', async () => {
    const bindings = [
      bindingRow('sess-1', 'alpha', {title: 'Alpha Session One'}),
      bindingRow('sess-2', 'alpha', {kind: 'training', title: 'Alpha Session Two'}),
      bindingRow('sess-chat', 'alpha', {kind: 'chat', title: 'Alpha Chat'}),
      bindingRow('sess-beta', 'beta', {kind: 'training', title: 'Beta Session'}),
    ]
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', null, false, {title: 'Alpha Session One'}), bindings})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-switcher', host))
    expect(document.querySelector('[role="menu"]')).not.toBe(null)
    expect(document.querySelector('[data-session-option="sess-2"]')).not.toBe(null)
    expect(document.querySelector('[data-session-option="sess-chat"]')).not.toBe(null)
    expect(document.querySelector('[data-session-option="sess-beta"]')).toBe(null)

    await clickEl(document.querySelector('[data-session-option="sess-1"]'))
    expect(document.querySelector('[role="menu"]')).toBe(null)
    expect(store.getSnapshot().selection.sessionId).toBe('')

    await clickEl(byTestId('wb-switcher', host))
    await clickEl(document.querySelector('[data-session-option="sess-2"]'))
    expect(store.getSnapshot().selection).toMatchObject({view: 'session', sessionId: 'sess-2', memberId: 'alpha'})
    expect(document.querySelector('[role="menu"]')).toBe(null)

    await clickEl(byTestId('wb-switcher', host))
    await clickEl(document.querySelector('[data-session-option="sess-chat"]'))
    expect(store.getSnapshot().notice?.text).toBe(t('notice.noWorkspace'))

    const nativeOpened: string[] = []
    const {store: store2} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', null, false, {title: 'Alpha Session One'}), bindings})
    const baseFlows = makeFlows(makeFakeSessions().sessions)
    const uiFlows = {
      ...baseFlows,
      uiWorkspace: {
        openSession: (id: string) => {
          nativeOpened.push(id)
        },
        listDirectory: () => Promise.resolve({path: '/', home: '/', crumbs: [], entries: []}),
      },
    }
    const v2 = await mountWb({...makeProps(store2, 'sess-1'), flows: uiFlows})
    await clickEl(byTestId('wb-switcher', v2.host))
    await clickEl(document.querySelector('[data-session-option="sess-chat"]'))
    expect(nativeOpened).toEqual(['sess-chat'])
    store2.dispatchSelection({type: 'selectMember', memberId: 'alpha', tab: 'resume', hasDrafts: false})
  })

  test('switcher shows current session fallback before bindings load, closes on Escape and opens all sessions footer', async () => {
    const {store} = makeStoreHandle({workbench: makeWb('sess-9', 'alpha', null, false, {title: ''}), bindings: [], api: {getSessionBindings: () => Promise.resolve({bindings: []})}})
    const {host} = await mountWb(makeProps(store, 'sess-9'))
    const switcherBtn = byTestId('wb-switcher', host)
    expect(switcherBtn.textContent).toBe('sess-9')
    await clickEl(switcherBtn)
    expect(switcherBtn.getAttribute('aria-expanded')).toBe('true')
    expect(document.querySelector('[data-session-option="sess-9"]')).not.toBe(null)
    await pressKey(document, {key: 'Escape'})
    expect(document.querySelector('[role="menu"]')).toBe(null)
    expect(switcherBtn.getAttribute('aria-expanded')).toBe('false')

    await clickEl(byTestId('wb-switcher', host))
    await clickEl(byTestId('wb-view-all-sessions'))
    expect(document.querySelector('[role="menu"]')).toBe(null)
    expect(store.getSnapshot().selection).toMatchObject({view: 'memberSessions', memberId: 'alpha'})
  })

  test('context bar right buttons toggle draft pane, open all drafts training tab and native session', async () => {
    const draft = makeDraft('draft-1')
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const uiSpy = makeUiWorkspaceSpy()
    const fakeSessions = makeFakeSessions()
    const flows = makeFlows(fakeSessions.sessions, uiSpy.ui)
    const {host} = await mountWb(makeProps(store, 'sess-1', {flows}))
    expect(byTestIdOrNull('wb-draft-pane', host)).not.toBe(null)

    await clickEl(byTestId('wb-toggle-draft', host))
    expect(byTestIdOrNull('wb-draft-pane', host)).toBe(null)
    await clickEl(byTestId('wb-toggle-draft', host))
    expect(byTestIdOrNull('wb-draft-pane', host)).not.toBe(null)

    await clickEl(byTestId('wb-close-draft', host))
    expect(byTestIdOrNull('wb-draft-pane', host)).toBe(null)
    await clickEl(byTestId('wb-toggle-draft', host))
    expect(byTestIdOrNull('wb-draft-pane', host)).not.toBe(null)

    await clickEl(byTestId('wb-all-drafts', host))
    expect(store.getSnapshot().selection).toMatchObject({view: 'member', memberId: 'alpha', tab: 'training'})

    await clickEl(byTestId('wb-open-native', host))
    expect(uiSpy.opened).toEqual(['sess-1'])
  })

  test('open native falls back to pushNotice when uiWorkspace missing and resolves version/member from overview or fallback binding', async () => {
    const draft = makeDraft('draft-x', 'alpha', {currentVersion: null, meta: {...makeDraft('draft-x').meta, baseVersion: null}})
    const wb = makeWb('sess-fb', 'alpha', draft, false, {tmSlug: '', title: ''})
    wb.binding = null
    const bindings = [bindingRow('sess-fb', 'alpha', {title: ''}), bindingRow('other-sess', 'beta')]
    const home = {
      teammates: [
        {
          slug: 'alpha',
          title: 'Overview Alpha',
          summary: '',
          hue: 'moss' as const,
          version: '2.4.0',
          tags: [],
          model: null,
          reasoningEffort: null,
          openDraftCount: 1,
          openDraftItemCount: 2,
          hasCustomAvatar: false,
          hasLocalResources: false,
          avg: null,
          ratedCount: 0,
          taskCount: 0,
          updatedAt: 1,
        },
      ],
      stats: {teammateCount: 1, draftBatchCount: 1, draftItemCount: 2, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
      recentDrafts: [],
      topTasks: [],
      boardRows: [],
    }
    const {store} = makeStoreHandle({workbench: wb, bindings, api: {getOverview: () => Promise.resolve(home)}})
    const fakeSessions = makeFakeSessions()
    const flows = makeFlows(fakeSessions.sessions)
    const {host} = await mountWb(makeProps(store, 'sess-fb', {flows}))
    expect(byTestId('wb-switcher', host).textContent).toBe('sess-fb')
    expect(host.textContent).toContain('v2.4.0')
    await clickEl(byTestId('wb-open-native', host))
    expect(store.getSnapshot().notice?.text).toBe(t('notice.noWorkspace'))

    const noMatchStore = makeStoreHandle({
      workbench: {...wb, binding: null, activeDraft: null},
      bindings: [bindingRow('other-sess', 'beta')],
      api: {getOverview: () => Promise.resolve({...home, teammates: []})},
    })
    const second = await mountWb(makeProps(noMatchStore.store, 'sess-fb'))
    expect(second.host.textContent).toContain(t('detail.factVersion'))
    await clickEl(byTestId('wb-open-native', second.host))
    expect(noMatchStore.store.getSnapshot().notice?.text).toBe(t('notice.noWorkspace'))
  })
})

describe('TrainingWorkbench transcript and composer', () => {
  test('renders all 3 transcript item kinds, thinking indicator states and auto-scrolls on new items', async () => {
    const pageGate = deferred<ReturnType<typeof makeTranscriptPage>>()
    let initial = true
    const {store} = makeStoreHandle({
      api: {
        readTranscript: () => {
          if (initial) {
            initial = false
            return pageGate.promise
          }
          return Promise.resolve(makeTranscriptPage([]))
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(byTestId('wb-empty-hint', host)).toBeDefined()
    const list = byTestId('wb-transcript-list', host)
    Object.defineProperty(list, 'scrollHeight', {configurable: true, value: 640})

    pageGate.resolve(
      makeTranscriptPage(
        [
          {key: 'u1', kind: 'user', text: 'Please tighten delivery rules'},
          {key: 'a1', kind: 'assistant', text: 'Proposed a **prompt** update'},
          {key: 'd1', kind: 'draft-action', toolName: 'propose_prompt', path: 'units/delivery.md'},
          {key: 'd2', kind: 'draft-action', toolName: 'propose_skill', path: null},
        ],
        {running: true},
      ),
    )
    await flushAct()
    expect(byTestIdOrNull('wb-empty-hint', host)).toBe(null)
    expect(host.querySelectorAll('[data-msg-kind="user"]').length).toBe(1)
    expect(host.querySelectorAll('[data-msg-kind="assistant"]').length).toBe(1)
    expect(host.querySelectorAll('[data-msg-kind="draft-action"]').length).toBe(2)
    expect(byTestIdOrNull('wb-thinking', host)).not.toBe(null)
    expect(list.scrollTop).toBe(640)

    await inputText(byTestId('wb-composer-input', host) as HTMLTextAreaElement, 'draft-action trigger check')
    expect(byTestIdOrNull('wb-thinking', host)).not.toBe(null)
  })

  test('thinking indicator hidden when last item is assistant or not running, and hasMoreBefore load older works via click and scroll', async () => {
    const olderGate = deferred<ReturnType<typeof makeTranscriptPage>>()
    let olderPending = false
    const items = [
      {key: 'u1', kind: 'user' as const, text: 'Earlier user'},
      {key: 'a-last', kind: 'assistant' as const, text: 'Latest assistant reply'},
    ]
    const {store, calls} = makeStoreHandle({
      page: makeTranscriptPage(items, {hasMoreBefore: true, running: true}),
      api: {
        readTranscript: req => {
          if (req.beforeItemIndex !== undefined) {
            olderPending = true
            return olderGate.promise
          }
          return Promise.resolve(makeTranscriptPage(items, {hasMoreBefore: true, running: true}))
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(byTestIdOrNull('wb-thinking', host)).toBe(null)
    expect(olderPending).toBe(false)
    const loadOlderBtn = byTestId('wb-load-older', host) as HTMLButtonElement
    expect(loadOlderBtn.getAttribute('data-loading')).toBe('false')

    const list = byTestId('wb-transcript-list', host)
    await fireScroll(list, 240)
    expect(countOf(calls, 'readTranscript')).toBe(1)

    await fireScroll(list, 5)
    expect(countOf(calls, 'readTranscript')).toBe(2)
    expect(loadOlderBtn.getAttribute('data-loading')).toBe('true')
    expect(loadOlderBtn.textContent).toBe(t('common.loadingMore'))

    await fireScroll(list, 0)
    expect(countOf(calls, 'readTranscript')).toBe(2)

    olderGate.resolve(makeTranscriptPage([{key: 'old-1', kind: 'user', text: 'Very old item'}], {hasMoreBefore: false, running: false, startItemIndex: 0, endItemIndex: 1}))
    await flushAct()
    expect(byTestIdOrNull('wb-load-older', host)).toBe(null)
    expect(host.textContent).toContain('Very old item')

    await fireScroll(list, 0)
    expect(countOf(calls, 'readTranscript')).toBe(2)
    await clickEl(byTestId('wb-toggle-draft', host))
    await clickEl(byTestId('wb-toggle-draft', host))
  })

  test('scrolling near top triggers older transcript fetch automatically', async () => {
    const items = [{key: 'u1', kind: 'user' as const, text: 'Current'}]
    const {store, calls} = makeStoreHandle({
      page: makeTranscriptPage(items, {hasMoreBefore: true, startItemIndex: 3}),
      api: {
        readTranscript: req =>
          Promise.resolve(
            req.beforeItemIndex !== undefined
              ? makeTranscriptPage([{key: 'older', kind: 'user', text: 'Older loaded'}], {hasMoreBefore: false, startItemIndex: 0, endItemIndex: 1})
              : makeTranscriptPage(items, {hasMoreBefore: true, startItemIndex: 3, endItemIndex: 4}),
          ),
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await fireScroll(byTestId('wb-transcript-list', host), 5)
    expect(countOf(calls, 'readTranscript')).toBe(2)
    expect(lastArg(calls, 'readTranscript')).toMatchObject({sessionId: 'sess-1', beforeItemIndex: 3})
    expect(host.textContent).toContain('Older loaded')
  })

  test('draft-action pill click highlights pill and scrolls matching draft card into view or safely when pane hidden/no match', async () => {
    const draft = makeDraft('draft-1')
    const page = makeTranscriptPage([
      {key: 'act-1', kind: 'draft-action', toolName: 'propose_prompt', path: 'units/delivery.md'},
      {key: 'act-null', kind: 'draft-action', toolName: 'propose_misc', path: null},
    ])
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft), page})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    let scrollCalls = 0
    const proto = Element.prototype as unknown as {scrollIntoView: (opts?: unknown) => void}
    const original = proto.scrollIntoView
    proto.scrollIntoView = () => {
      scrollCalls += 1
    }
    try {
      await clickEl(mustQuery<HTMLButtonElement>(host, '[data-action-key="act-1"]'))
      expect(scrollCalls).toBe(1)
      expect(mustQuery<HTMLButtonElement>(host, '[data-action-key="act-1"]').className.length > 0).toBe(true)
      await clickEl(mustQuery<HTMLButtonElement>(host, '[data-action-key="act-null"]'))
      expect(scrollCalls).toBe(2)

      await clickEl(byTestId('wb-toggle-draft', host))
      expect(byTestIdOrNull('wb-draft-pane', host)).toBe(null)
      await clickEl(mustQuery<HTMLButtonElement>(host, '[data-action-key="act-1"]'))
      expect(byTestIdOrNull('wb-draft-pane', host)).not.toBe(null)
      expect(scrollCalls).toBe(3)
      await flushAct()
      expect(scrollCalls).toBe(3)
    } finally {
      proto.scrollIntoView = original
    }
  })

  test('composer suggestion chips fill and focus input, manual typing works, send success clears and refreshes via real sendSessionPrompt', async () => {
    const fakeSessions = makeFakeSessions()
    const {store, calls} = makeStoreHandle()
    const flows = makeFlows(fakeSessions.sessions)
    const {host} = await mountWb(makeProps(store, 'sess-1', {flows}))
    const ta = byTestId('wb-composer-input', host) as HTMLTextAreaElement
    const sendBtn = byTestId('wb-send', host) as HTMLButtonElement
    expect(sendBtn.disabled).toBe(true)

    const chip1 = mustQuery<HTMLButtonElement>(host, '[data-suggestion-key="wb.newSuggestion1"]')
    const chip2 = mustQuery<HTMLButtonElement>(host, '[data-suggestion-key="wb.newSuggestion2"]')
    const chip3 = mustQuery<HTMLButtonElement>(host, '[data-suggestion-key="wb.newSuggestion3"]')
    await clickEl(chip1)
    expect(ta.value).toBe(t('wb.newSuggestion1'))
    expect(document.activeElement).toBe(ta)
    await clickEl(chip2)
    expect(ta.value).toBe(t('wb.newSuggestion2'))
    await clickEl(chip3)
    expect(ta.value).toBe(t('wb.newSuggestion3'))

    await inputText(ta, '   ')
    expect(sendBtn.disabled).toBe(true)
    await inputText(ta, '  Add masking rules  ')
    expect(sendBtn.disabled).toBe(false)

    const transcriptBefore = countOf(calls, 'readTranscript')
    await clickEl(sendBtn)
    expect(fakeSessions.prompts).toEqual([{text: 'Add masking rules', mode: 'queue'}])
    expect(fakeSessions.retained).toEqual(['sess-1'])
    expect(fakeSessions.released).toEqual(['sess-1'])
    expect(ta.value).toBe('')
    expect(countOf(calls, 'readTranscript')).toBeGreaterThan(transcriptBefore)
    expect(byTestIdOrNull('wb-send-error', host)).toBe(null)
  })

  test('composer keyboard branches: normal Enter sends once, Shift+Enter / IME / 229 / letter / empty Enter / sending Enter do not send', async () => {
    const gate = deferred<RemoteResultLike>()
    let blockFirst = false
    const fakeSessions = makeFakeSessions(text => {
      void text
      if (blockFirst) return gate.promise
      return Promise.resolve(OK_RESULT)
    })
    const {store} = makeStoreHandle()
    const {host} = await mountWb(makeProps(store, 'sess-1', {flows: makeFlows(fakeSessions.sessions)}))
    const ta = byTestId('wb-composer-input', host) as HTMLTextAreaElement

    await pressKey(ta, {key: 'Enter', keyCode: 13})
    expect(fakeSessions.prompts.length).toBe(0)

    await inputText(ta, 'Keyboard message')
    await pressKey(ta, {key: 'Enter', shiftKey: true, keyCode: 13})
    await pressKey(ta, {key: 'a', keyCode: 65})
    await pressKey(ta, {key: 'Enter', isComposing: true, keyCode: 13})
    await pressKey(ta, {key: 'Enter', keyCode: 229})
    expect(fakeSessions.prompts.length).toBe(0)
    expect(ta.value).toBe('Keyboard message')

    await pressKey(ta, {key: 'Enter', keyCode: 13})
    expect(fakeSessions.prompts).toEqual([{text: 'Keyboard message', mode: 'queue'}])
    expect(ta.value).toBe('')

    blockFirst = true
    await inputText(ta, 'Second slow message')
    await pressKey(ta, {key: 'Enter', keyCode: 13})
    expect(fakeSessions.prompts.length).toBe(2)
    expect((byTestId('wb-send', host) as HTMLButtonElement).disabled).toBe(true)
    await pressKey(ta, {key: 'Enter', keyCode: 13})
    expect(fakeSessions.prompts.length).toBe(2)
    gate.resolve(OK_RESULT)
    await flushAct()
    expect(ta.value).toBe('')
    expect((byTestId('wb-send', host) as HTMLButtonElement).disabled).toBe(true)
  })

  test('composer send failure restores previous text and shows error line for RPC error and non-Error rejection, then recovers', async () => {
    let mode: 'failRpc' | 'failRaw' | 'ok' = 'failRpc'
    const fakeSessions = makeFakeSessions(text => {
      void text
      if (mode === 'failRpc') return Promise.resolve<RemoteResultLike>({ok: false, error: {message: 'Prompt RPC rejected'}})
      if (mode === 'failRaw') return Promise.reject(new Error(''))
      return Promise.resolve(OK_RESULT)
    })
    const {store} = makeStoreHandle()
    const {host} = await mountWb(makeProps(store, 'sess-1', {flows: makeFlows(fakeSessions.sessions)}))
    const ta = byTestId('wb-composer-input', host) as HTMLTextAreaElement

    await inputText(ta, 'Keep this draft prompt')
    await clickEl(byTestId('wb-send', host))
    expect(ta.value).toBe('Keep this draft prompt')
    expect(byTestId('wb-send-error', host).textContent).toBe('Prompt RPC rejected')

    mode = 'failRaw'
    await clickEl(byTestId('wb-send', host))
    expect(ta.value).toBe('Keep this draft prompt')
    expect(byTestId('wb-send-error', host).textContent).toBe(t('wb.send'))

    mode = 'ok'
    await clickEl(byTestId('wb-send', host))
    expect(ta.value).toBe('')
    expect(byTestIdOrNull('wb-send-error', host)).toBe(null)
  })

  test('sessionId prop change reloads workbench and transcript for the new session', async () => {
    const {store, calls} = makeStoreHandle({workbench: makeWb('sess-a', 'alpha')})
    const props = makeProps(store, 'sess-a')
    const item = await mountWb(props)
    await rerenderWb(item, {...props, sessionId: 'sess-b'})
    expect(calls.some(c => c.method === 'getWorkbench' && (c.args.at(0) as {sessionId: string}).sessionId === 'sess-b')).toBe(true)
    await unmountWb(item)
    await act(async () => {
      await Promise.resolve()
    })
  })
})
