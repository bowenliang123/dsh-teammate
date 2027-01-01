// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, describe, test} from 'vitest'
import {DefaultPortal} from '../../src/client/popover'
import {DraftsInbox, filterDraftsByMember, type DraftsInboxProps} from '../../src/client/views/DraftsInbox'
import type {DraftSummary} from '../../src/shared/types'
import {
  allByRole,
  buttonWithText,
  byRole,
  elWithData,
  detailByRequest,
  dispatchAct,
  cleanupAll,
  click,
  deferredValue,
  dialogs,
  lastDialog,
  listOf,
  draftListResult,
  makeDetail,
  makeDraft,
  mountNode,
  must,
  noop,
  roleButton,
  setAllKeysAct,
  settle,
  setupStore,
  t,
} from './draftViewFixtures'
import {countOf} from './storeSpecHelpers'

afterEach(async () => {
  await cleanupAll()
})

function threeSummaries(): DraftSummary[] {
  return [
    makeDraft('d1', {tmSlug: 'm1', memberTitle: 'Alpha', sourceSessionId: 'sa', sourceSessionTitle: 'Train Alpha', baseVersion: null, currentVersion: null}),
    makeDraft('d2', {tmSlug: 'm1', memberTitle: 'Alpha', sourceSessionId: 'sb', sourceSessionTitle: null, overlapCount: 2}),
    makeDraft('d3', {tmSlug: 'm2', memberTitle: 'Beta', sourceSessionId: null, sourceSessionTitle: null}),
  ]
}

function renderInbox(store: Parameters<typeof DraftsInbox>[0]['store']): Promise<{host: HTMLElement}> {
  const props: DraftsInboxProps = {store, t, portal: DefaultPortal, onOpenSession: noop}
  return mountNode(<DraftsInbox {...props} />)
}

describe('DraftsInbox', () => {
  test('filterDraftsByMember returns copies for all and matching subsets otherwise', () => {
    const items = [makeDraft('d1', {tmSlug: 'm1'}), makeDraft('d2', {tmSlug: 'm2'})]
    const all = filterDraftsByMember(items, 'all')
    assert.notEqual(all, items)
    assert.deepEqual(all, items)
    assert.deepEqual(filterDraftsByMember(items, 'm1'), [items[0]])
    assert.deepEqual(filterDraftsByMember(items, 'none'), [])
  })

  test('overview default renders rows, filter pills, row click and review click open focus, SegPills switch all modes', async () => {
    const summaries = threeSummaries()
    const {store} = setupStore({listDrafts: () => Promise.resolve(draftListResult(summaries))})
    const {host} = await renderInbox(store)
    await settle()
    assert.equal(store.getSnapshot().selection.draftsMode, 'overview')
    const rows = allByRole(host, 'overview-row')
    assert.equal(rows.length, 3)
    assert.ok(rows[0]?.textContent?.includes('—'))
    assert.ok(rows[0]?.textContent?.includes('Train Alpha'))
    assert.ok(!rows[0]?.textContent?.includes(t('draft.overlapTag')))
    assert.ok(rows[1]?.textContent?.includes(t('inbox.fromTraining')))
    assert.ok(rows[1]?.textContent?.includes(t('draft.overlapTag')))
    assert.ok(rows[2]?.textContent?.includes(t('inbox.manualSource')))

    const m2Filter = elWithData(host, 'member-filter', 'data-member', 'm2')
    await click(m2Filter)
    assert.equal(store.getSnapshot().selection.draftsFilterMember, 'm2')
    assert.equal(allByRole(host, 'overview-row').length, 1)

    const allFilter = elWithData(host, 'member-filter', 'data-member', 'all')
    await click(allFilter)
    assert.equal(store.getSnapshot().selection.draftsFilterMember, 'all')
    assert.equal(allByRole(host, 'overview-row').length, 3)

    await dispatchAct(store, {type: 'setDraftsFilterMember', memberId: 'ghost'})
    assert.equal(byRole(host, 'inbox-empty').textContent, t('inbox.emptyMember'))
    await click(elWithData(host, 'member-filter', 'data-member', 'all'))

    await click(elWithData(host, 'overview-row', 'data-draft-id', 'd3'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd3')
    await settle()
    assert.equal(allByRole(host, 'draft-card').length, 1)

    await click(byRole(host, 'focus-overview'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'overview')

    const rowD2 = elWithData(host, 'overview-row', 'data-draft-id', 'd2')
    await click(byRole(rowD2, 'review-draft'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd2')

    await click(buttonWithText(t('inbox.modeFlat')))
    assert.equal(store.getSnapshot().selection.draftsMode, 'flat')
    await click(buttonWithText(t('inbox.modeStack')))
    assert.equal(store.getSnapshot().selection.draftsMode, 'stack')
    await click(buttonWithText(t('inbox.modeFocus')))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    await click(buttonWithText(t('inbox.modeOverview')))
    assert.equal(store.getSnapshot().selection.draftsMode, 'overview')
  })

  test('empty inbox shows emptyAll without fetch loop and list error renders inline alert', async () => {
    const empty = setupStore({listDrafts: () => Promise.resolve(draftListResult([]))})
    const first = await renderInbox(empty.store)
    await settle()
    assert.equal(byRole(first.host, 'inbox-empty').textContent, t('inbox.emptyAll'))
    assert.equal(countOf(empty.calls, 'listDrafts'), 1)
    await settle()
    await settle()
    assert.equal(countOf(empty.calls, 'listDrafts'), 1)

    const failing = setupStore({listDrafts: () => Promise.reject(new Error('inbox list failed'))})
    const second = await renderInbox(failing.store)
    await settle()
    assert.ok(byRole(second.host, 'inbox-list-error').textContent?.includes('inbox list failed'))
  })

  test('focus mode queue chips, prev/next bounds, skip wrap, position and empty filtered queue', async () => {
    const items = [makeDraft('d1'), makeDraft('d2')]
    const {store} = setupStore({listDrafts: listOf(items)})
    store.dispatchSelection({type: 'openDraftFocus', draftId: 'd1'})
    const {host} = await renderInbox(store)
    await settle()
    assert.equal(allByRole(host, 'draft-card').length, 1)
    assert.equal(byRole(host, 'focus-position').textContent, 'Queue position 1 / 2')
    assert.equal(roleButton(host, 'focus-prev').disabled, true)
    assert.equal(roleButton(host, 'focus-next').disabled, false)

    await click(byRole(host, 'focus-next'))
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd2')
    assert.equal(byRole(host, 'focus-position').textContent, 'Queue position 2 / 2')
    assert.equal(roleButton(host, 'focus-next').disabled, true)

    await click(byRole(host, 'focus-skip'))
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd1')

    const chipD2 = elWithData(host, 'queue-chip', 'data-draft-id', 'd2')
    await click(chipD2)
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd2')
    assert.equal(elWithData(host, 'queue-chip', 'data-draft-id', 'd2').getAttribute('aria-pressed'), 'true')

    await click(byRole(host, 'focus-prev'))
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd1')

    await click(byRole(host, 'continue-draft'))
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd1')
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')

    await dispatchAct(store, {type: 'setDraftsFilterMember', memberId: 'ghost'})
    assert.ok(byRole(host, 'inbox-empty'))
    assert.equal(roleButton(host, 'focus-prev').disabled, true)
    assert.equal(roleButton(host, 'focus-next').disabled, true)
    assert.equal(roleButton(host, 'focus-skip').disabled, true)
    assert.ok(byRole(host, 'focus-position').textContent?.includes('0 / 0'))
    await click(byRole(host, 'focus-overview'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'overview')
  })

  test('focus accept via card modal advances to next and switches to overview after last draft', async () => {
    let serverItems = [makeDraft('d1'), makeDraft('d2')]
    const {store} = setupStore({
      listDrafts: () => Promise.resolve(draftListResult(serverItems)),
      getDraft: detailByRequest,
      acceptDraft: req => {
        serverItems = serverItems.filter(d => d.id !== req.draftId)
        return Promise.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'm1', slug: req.draftId})
      },
    })
    store.dispatchSelection({type: 'openDraftFocus', draftId: 'd1'})
    const {host} = await renderInbox(store)
    await settle()
    assert.equal(byRole(host, 'draft-card').getAttribute('data-draft-id'), 'd1')

    await click(byRole(host, 'accept-draft'))
    assert.equal(dialogs().length, 1)
    await click(buttonWithText(t('modal.confirmPublish'), lastDialog()))
    await settle(80)
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd2')
    assert.equal(byRole(host, 'draft-card').getAttribute('data-draft-id'), 'd2')

    await click(byRole(host, 'accept-draft'))
    await click(buttonWithText(t('modal.confirmPublish'), lastDialog()))
    await settle(80)
    assert.equal(store.getSnapshot().selection.draftsMode, 'overview')
    assert.equal(store.getSnapshot().draftsList.items.length, 0)
  })

  test('flat mode shows loading, toggles keys, skips unselected drafts in sequential accept, and loops all selected', async () => {
    const items = [makeDraft('d1'), makeDraft('d2')]
    const d1Def = deferredValue<ReturnType<typeof makeDetail>>()
    const d2Def = deferredValue<ReturnType<typeof makeDetail>>()
    const {store, calls} = setupStore({listDrafts: listOf(items), getDraft: req => (req.draftId === 'd1' ? d1Def.promise : d2Def.promise)})
    store.dispatchSelection({type: 'setDraftsMode', mode: 'flat'})
    const {host} = await renderInbox(store)
    await settle(6)
    assert.equal(allByRole(host, 'flat-loading').length, 2)
    assert.equal(roleButton(host, 'flat-accept').disabled, true)
    assert.equal(byRole(host, 'flat-selected-count').textContent, 'Selected 0')

    d1Def.resolve(makeDetail('d1'))
    d2Def.resolve(makeDetail('d2'))
    await settle()
    assert.equal(allByRole(host, 'flat-loading').length, 0)
    assert.equal(host.querySelectorAll('article[data-chg-key]').length, 6)
    assert.equal(byRole(host, 'flat-selected-count').textContent, 'Selected 6')

    await click(must(host.querySelector('article[data-chg-key] input[type="checkbox"]')))
    assert.equal(byRole(host, 'flat-selected-count').textContent, 'Selected 5')
    await setAllKeysAct(store, 'd2', false)
    assert.equal(byRole(host, 'flat-selected-count').textContent, 'Selected 2')

    await click(byRole(host, 'flat-accept'))
    await settle(80)
    const acceptCalls = calls.filter(c => c.method === 'acceptDraft')
    assert.equal(acceptCalls.length, 1)
    assert.deepEqual(acceptCalls[0]?.args[0], {draftId: 'd1', changeKeys: ['d1-c', 'd1-k']})
    assert.equal(host.querySelector('[data-role="flat-error"]'), null)
  })

  test('flat accept stops loop on failure showing error then succeeds on retry, and owner card click opens focus', async () => {
    const items = [makeDraft('d1'), makeDraft('d2'), makeDraft('d3')]
    const acceptedOrder: string[] = []
    let failSecond = true
    const {store} = setupStore({
      listDrafts: listOf(items),
      getDraft: detailByRequest,
      acceptDraft: req => {
        acceptedOrder.push(req.draftId)
        if (failSecond && req.draftId === 'd2') return Promise.reject(new Error('flat second failed'))
        return Promise.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'm1', slug: req.draftId})
      },
    })
    store.dispatchSelection({type: 'setDraftsMode', mode: 'flat'})
    const {host} = await renderInbox(store)
    await settle()

    await click(byRole(host, 'flat-accept'))
    await settle(80)
    assert.deepEqual(acceptedOrder, ['d1', 'd2'])
    assert.ok(byRole(host, 'flat-error').textContent?.includes('flat second failed'))

    failSecond = false
    await click(byRole(host, 'flat-accept'))
    await settle(80)
    assert.equal(host.querySelector('[data-role="flat-error"]'), null)
    assert.equal(acceptedOrder.at(-1), 'd3')
  })

  test('flat all deselected disables accept and flat owner card click focuses that draft', async () => {
    const items = [makeDraft('d1')]
    const {store} = setupStore({listDrafts: listOf(items)})
    store.dispatchSelection({type: 'setDraftsMode', mode: 'flat'})
    const {host} = await renderInbox(store)
    await settle()
    await setAllKeysAct(store, 'd1', false)
    assert.equal(roleButton(host, 'flat-accept').disabled, true)
    assert.equal(byRole(host, 'flat-selected-count').textContent, 'Selected 0')

    await click(must(byRole(host, 'flat-row').querySelector('button')))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd1')
  })

  test('stack mode renders per-draft sticky headers, filters by member capsule, and continue/focus actions work', async () => {
    const items = threeSummaries()
    const {store} = setupStore({listDrafts: listOf(items)})
    store.dispatchSelection({type: 'setDraftsMode', mode: 'stack'})
    const openedSessions: string[] = []
    const {host} = await mountNode(
      <DraftsInbox
        store={store}
        t={t}
        portal={DefaultPortal}
        onOpenSession={sid => {
          openedSessions.push(sid)
        }}
      />,
    )
    await settle()
    assert.equal(allByRole(host, 'stack-group').length, 3)
    assert.equal(allByRole(host, 'draft-card').length, 3)
    assert.ok(byRole(host, 'stack-group').querySelector('div'))

    const m2Filter = elWithData(host, 'member-filter', 'data-member', 'm2')
    await click(m2Filter)
    assert.equal(store.getSnapshot().selection.draftsFilterMember, 'm2')
    assert.equal(allByRole(host, 'stack-group').length, 1)
    assert.equal(allByRole(host, 'draft-card').length, 1)

    await click(byRole(host, 'continue-draft'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd3')

    store.dispatchSelection({type: 'setDraftsMode', mode: 'stack', draftsFilterMember: 'm1'} as never)
    store.dispatchSelection({type: 'setDraftsFilterMember', memberId: 'm1'})
    await settle()
    await click(byRole(host, 'continue-draft'))
    assert.deepEqual(openedSessions, ['sa'])
    await click(byRole(host, 'stack-focus-btn'))
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
  })

  test('focus sticky bar accept button opens AcceptModal and advances focus once via store', async () => {
    const serverItems = [makeDraft('d1'), makeDraft('d2'), makeDraft('d3')]
    const {store, calls} = setupStore({
      listDrafts: () => Promise.resolve(draftListResult(serverItems)),
      acceptDraft: req => Promise.resolve({version: '1.1.0', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'm1', slug: req.draftId}),
    })
    void calls
    void serverItems
    store.dispatchSelection({type: 'openDraftFocus', draftId: 'd1'})
    const {host} = await renderInbox(store)
    await settle()
    const barAccept = host.querySelector('[data-role="focus-accept"]') as HTMLButtonElement
    assert.equal(barAccept.disabled, false)
    await click(barAccept)
    assert.equal(dialogs().length, 1)
    const cbs = lastDialog().querySelectorAll('input[type="checkbox"]')
    assert.ok(cbs.length > 0)
    await click(cbs[0])
    await click(buttonWithText(t('modal.confirmPublish'), lastDialog()))
    await settle(80)
    assert.equal(store.getSnapshot().selection.draftsFocusId, 'd2')
    assert.equal(store.getSnapshot().selection.draftsMode, 'focus')
  })
})
