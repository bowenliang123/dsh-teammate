// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, describe, test} from 'vitest'
import type {TeamStore} from '../../src/client/store'
import {DraftCard, draftRelativeTime} from '../../src/client/views/DraftCard'
import {TrainingRecords, type TrainingRecordsProps} from '../../src/client/views/TrainingRecords'
import type {FileDiffDto, MemberDetailDto} from '../../src/shared/types'
import {
  allByRole,
  buttonWithText,
  byRole,
  cleanupAll,
  emptyDiffLoader,
  itemsFor,
  makeFileDiff,
  makeVersion,
  click,
  detailByRequest,
  deferredValue,
  dialogs,
  lastDialog,
  makeDetail,
  makeDraft,
  mountNode,
  must,
  noop,
  recorder,
  roleButton,
  settle,
  setupStore,
  t,
  typeInto,
} from './draftViewFixtures'
import {countOf, lastArg, makeMember} from './storeSpecHelpers'

afterEach(async () => {
  await cleanupAll()
})

function firstCardCheckbox(host: HTMLElement, key: string): Element {
  return must(host.querySelector(`article[data-chg-key="${key}"] input[type="checkbox"]`), `checkbox ${key}`)
}

function inputOf(el: HTMLElement): HTMLInputElement {
  if (!(el instanceof HTMLInputElement)) throw new Error('Expected input')
  return el
}

describe('DraftCard', () => {
  test('draftRelativeTime covers all four relative time units', () => {
    assert.equal(draftRelativeTime(t, 1_000, 2_000), 'Just now')
    assert.equal(draftRelativeTime(t, 0, 120_000), '2m ago')
    assert.equal(draftRelativeTime(t, 0, 7_200_000), '2h ago')
    assert.equal(draftRelativeTime(t, 0, 172_800_000), '2d ago')
  })

  test('skeleton then ready card covers tags, mode switch, kind filter, file collapse, footer controls', async () => {
    const deferred = deferredValue<ReturnType<typeof makeDetail>>()
    const {store} = setupStore({getDraft: () => deferred.promise})
    const draft = makeDraft('d1', {sourceSessionId: 'sess-1', sourceSessionTitle: 'Train A', overlapCount: 1})
    const detail = makeDetail('d1', {baseVersion: '1.0.0', currentVersion: '1.1.0', overlapCount: 2})
    const opened = recorder<string>()
    const continued = recorder<string>()
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={draft} onOpenSession={opened.push} onContinueDraft={continued.push} />)
    assert.ok(byRole(host, 'draft-skeleton'))
    deferred.resolve(detail)
    await settle()
    assert.ok(byRole(host, 'draft-card'))
    const headerText = byRole(host, 'draft-header').textContent ?? ''
    assert.ok(headerText.includes('1.0.0'))
    assert.ok(headerText.includes(t('draft.alignedTag')))
    assert.ok(headerText.includes(t('draft.overlapTag')))
    assert.equal(byRole(host, 'selected-count').textContent, 'Selected 3 / 3')

    await click(byRole(host, 'source-session'))
    assert.deepEqual(opened.items, ['sess-1'])
    await click(byRole(host, 'continue-draft'))
    assert.deepEqual(continued.items, ['d1'])

    const versionInput = inputOf(byRole(host, 'version-input'))
    assert.equal(versionInput.value, '1.1.0')
    await typeInto(versionInput, '2.0.0')
    assert.equal(versionInput.value, '2.0.0')
    assert.equal(store.getSnapshot().perDraftUi['d1']?.versionInput, '2.0.0')

    await click(byRole(host, 'mode-file'))
    assert.equal(store.getSnapshot().perDraftUi['d1']?.mode, 'file')
    const fileHeads = allByRole(host, 'file-head')
    assert.equal(fileHeads.length, 2)
    assert.equal(fileHeads.at(0)?.getAttribute('aria-expanded'), 'true')
    await click(must(fileHeads.at(0)))
    assert.equal(must(fileHeads.at(0)).getAttribute('aria-expanded'), 'false')
    assert.ok(!must(host.querySelector('[data-file="TEAMMATE.md"]')).textContent?.includes('shared context line'))
    await click(must(fileHeads.at(0)))
    assert.equal(must(fileHeads.at(0)).getAttribute('aria-expanded'), 'true')
    await click(must(fileHeads.at(1)))
    assert.equal(must(fileHeads.at(1)).getAttribute('aria-expanded'), 'false')

    await click(byRole(host, 'mode-semantic'))
    assert.equal(store.getSnapshot().perDraftUi['d1']?.mode, 'semantic')
    assert.equal(host.querySelectorAll('article[data-chg-key]').length, 3)
    const kindButtons = allByRole(host, 'kind-filter')
    const promptPill = must(kindButtons.find(b => b.getAttribute('data-kind') === 'prompt'))
    await click(promptPill)
    assert.equal(host.querySelectorAll('article[data-chg-key]').length, 1)
    const allPill = must(kindButtons.find(b => b.getAttribute('data-kind') === 'all'))
    await click(allPill)
    assert.equal(host.querySelectorAll('article[data-chg-key]').length, 3)

    await click(firstCardCheckbox(host, 'd1-p'))
    assert.equal(byRole(host, 'selected-count').textContent, 'Selected 2 / 3')
    await click(byRole(host, 'toggle-all'))
    assert.equal(byRole(host, 'selected-count').textContent, 'Selected 3 / 3')
    await click(byRole(host, 'toggle-all'))
    assert.equal(byRole(host, 'selected-count').textContent, 'Selected 0 / 3')
    assert.equal(roleButton(host, 'accept-draft').disabled, true)
  })

  test('null base version, null source session, zero overlap and empty fileDiffs branches', async () => {
    const {store} = setupStore({getDraft: () => Promise.resolve(makeDetail('d2', {baseVersion: null, currentVersion: null, overlapCount: 0, fileDiffs: []}))})
    const draft = makeDraft('d2', {sourceSessionId: null})
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={draft} onOpenSession={noop} onContinueDraft={noop} />)
    await settle()
    const headerText = byRole(host, 'draft-header').textContent ?? ''
    assert.ok(headerText.includes('—'))
    assert.ok(!headerText.includes(t('draft.alignedTag')))
    assert.ok(!headerText.includes(t('draft.overlapTag')))
    assert.equal(host.querySelector('[data-role="source-session"]'), null)
    await click(byRole(host, 'mode-file'))
    assert.ok(byRole(host, 'draft-card').textContent?.includes(t('diff.noChanges')))
  })

  test('error card retries with force and renders ready detail on success', async () => {
    const detail = makeDetail('d1')
    let attempts = 0
    const {store} = setupStore({
      getDraft: () => {
        attempts += 1
        return attempts === 1 ? Promise.reject(new Error('detail boom')) : Promise.resolve(detail)
      },
    })
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={makeDraft('d1')} onOpenSession={noop} onContinueDraft={noop} />)
    await settle()
    assert.ok(byRole(host, 'draft-error').textContent?.includes('detail boom'))
    await click(byRole(host, 'retry-draft'))
    await settle()
    assert.ok(byRole(host, 'draft-card'))
    assert.equal(attempts, 2)
  })

  test('discard modal confirm resolves and closes modal', async () => {
    const {store, calls} = setupStore()
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={makeDraft('d1')} onOpenSession={noop} onContinueDraft={noop} />)
    await settle()
    await click(byRole(host, 'discard-draft'))
    assert.equal(dialogs().length, 1)
    await click(buttonWithText(t('draft.discard'), lastDialog()))
    await settle()
    assert.equal(dialogs().length, 0)
    assert.equal(countOf(calls, 'discardDraft'), 1)
  })

  test('discard modal rejection keeps modal open with error then cancel and close reset error', async () => {
    const {store} = setupStore({discardDraft: () => Promise.reject(new Error('discard rejected'))})
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={makeDraft('d1')} onOpenSession={noop} onContinueDraft={noop} />)
    await settle()
    await click(byRole(host, 'discard-draft'))
    await click(buttonWithText(t('draft.discard'), lastDialog()))
    await settle()
    assert.equal(dialogs().length, 1)
    assert.ok(must(lastDialog().querySelector('[role="alert"]')).textContent?.includes('discard rejected'))
    await click(buttonWithText(t('common.cancel'), lastDialog()))
    assert.equal(dialogs().length, 0)
    await click(byRole(host, 'discard-draft'))
    assert.equal(lastDialog().querySelector('[role="alert"]'), null)
    await click(must(lastDialog().querySelector('button[aria-label="Close"]')))
    assert.equal(dialogs().length, 0)
  })

  test('accept modal partial selection submits chosen keys and calls onAccepted when provided', async () => {
    const items = itemsFor('a')
    const {store, calls} = setupStore({getDraft: () => Promise.resolve(makeDetail('d1', {items}))})
    const accepted: string[] = []
    const {host} = await mountNode(
      <DraftCard
        store={store}
        t={t}
        draft={makeDraft('d1')}
        onOpenSession={noop}
        onContinueDraft={noop}
        onAccepted={id => {
          accepted.push(id)
        }}
      />,
    )
    await settle()
    await click(firstCardCheckbox(host, 'a-p'))
    assert.equal(byRole(host, 'selected-count').textContent, 'Selected 2 / 3')
    await click(byRole(host, 'accept-draft'))
    const dialog = lastDialog()
    const modalBoxes = dialog.querySelectorAll('input[type="checkbox"]')
    assert.equal(modalBoxes.length, 3)
    await click(must(modalBoxes.item(1) instanceof HTMLElement ? modalBoxes.item(1) : undefined, 'modal checkbox'))
    await typeInto(inputOf(must(dialog.querySelector('input[data-field="version"]'))), '1.2.0')
    await click(buttonWithText(t('modal.confirmPublish'), dialog))
    await settle()
    const req = lastArg(calls, 'acceptDraft') as {draftId: string; changeKeys?: string[]; newVersion?: string}
    assert.equal(req.draftId, 'd1')
    assert.deepEqual(req.changeKeys, ['a-k'])
    assert.equal(req.newVersion, '1.2.0')
    assert.deepEqual(accepted, ['d1'])
    assert.equal(dialogs().length, 0)
  })

  test('accept modal full selection submits all keys and tolerates omitted onAccepted', async () => {
    const {store, calls} = setupStore({getDraft: detailByRequest})
    const {host} = await mountNode(<DraftCard store={store} t={t} draft={makeDraft('d1')} onOpenSession={noop} onContinueDraft={noop} />)
    await settle()
    await click(byRole(host, 'accept-draft'))
    await click(buttonWithText(t('modal.confirmPublish'), lastDialog()))
    await settle()
    const req = lastArg(calls, 'acceptDraft') as {draftId: string; changeKeys?: string[]}
    assert.deepEqual(req.changeKeys, ['d1-p', 'd1-c', 'd1-k'])
    assert.equal(dialogs().length, 0)
  })
})

function compareButtons(host: HTMLElement, version: string): HTMLButtonElement {
  const btn = [...host.querySelectorAll('button[data-role="compare-version"]')].find(b => b.getAttribute('data-version') === version)
  return must(btn instanceof HTMLButtonElement ? btn : undefined, `compare ${version}`)
}

describe('TrainingRecords', () => {
  function renderRecords(member: MemberDetailDto, store: TeamStore, extra: Partial<TrainingRecordsProps> = {}): Promise<{host: HTMLElement}> {
    const props: TrainingRecordsProps = {store, t, member, onOpenSession: noop, onContinueDraft: noop, onStartTraining: noop, onLoadVersionDiff: emptyDiffLoader, ...extra}
    return mountNode(<TrainingRecords {...props} />)
  }

  test('open drafts list renders DraftCards wired with callbacks and version tags/deltas branches', async () => {
    const d1 = makeDraft('d1', {sourceSessionId: 'sess-9'})
    const firstDraft = deferredValue<ReturnType<typeof makeDetail>>()
    const {store} = setupStore({getDraft: req => (req.draftId === 'd1' ? firstDraft.promise : Promise.resolve(makeDetail(req.draftId)))})
    const member = makeMember('m1', [d1, makeDraft('d2')])
    member.versions = [
      makeVersion('1.0.0', {current: true, avg: 9.25, delta: null}),
      makeVersion('0.9.0', {current: false, avg: null, delta: 0.6}),
      makeVersion('0.8.0', {current: false, avg: 7.1, delta: -0.4}),
    ]
    const opened = recorder<string>()
    const continued = recorder<string>()
    const {host} = await renderRecords(member, store, {onOpenSession: opened.push, onContinueDraft: continued.push})
    assert.ok(byRole(host, 'records-preloading'))
    firstDraft.resolve(makeDetail('d1'))
    await settle()
    assert.equal(byRole(host, 'open-drafts-count').textContent, '2')
    assert.equal(allByRole(host, 'draft-card').length, 2)
    await click(byRole(host, 'continue-draft'))
    assert.deepEqual(continued.items, ['d1'])
    await click(byRole(host, 'source-session'))
    assert.deepEqual(opened.items, ['sess-9'])

    const rows = allByRole(host, 'version-row')
    assert.equal(rows.length, 3)
    assert.ok(rows[0]?.querySelector('[data-role="current-version-tag"]'))
    assert.equal(rows[0]?.querySelector('[data-role="rollback-version"]'), null)
    assert.equal(rows[0]?.querySelector('[data-role="version-delta"]'), null)
    assert.ok(rows[0]?.querySelector('[data-role="version-avg"]')?.textContent?.includes('9.3'))
    assert.equal(rows[1]?.querySelector('[data-role="current-version-tag"]'), null)
    assert.equal(rows[1]?.querySelector('[data-role="version-avg"]')?.textContent, t('version.unrated'))
    assert.equal(rows[1]?.querySelector('[data-role="version-delta"]')?.textContent, '+0.6')
    assert.equal(rows[2]?.querySelector('[data-role="version-delta"]')?.textContent, '-0.4')
  })

  test('empty openDrafts panel start training button calls onStartTraining', async () => {
    const {store} = setupStore()
    const member = makeMember('m1', [])
    let starts = 0
    const {host} = await renderRecords(member, store, {
      onStartTraining: () => {
        starts += 1
      },
    })
    await settle()
    assert.equal(byRole(host, 'open-drafts-count').textContent, '0')
    await click(byRole(host, 'start-training'))
    assert.equal(starts, 1)
  })

  test('compare version loads on first click, caches on reopen, closes without refetch, and shows rejection error', async () => {
    const {store} = setupStore()
    const member = makeMember('m1', [])
    member.versions = [makeVersion('1.0.0', {current: true}), makeVersion('0.9.0')]
    const calls: string[] = []
    const first = deferredValue<{files: FileDiffDto[]}>()
    let attempt = 0
    const onLoadVersionDiff = (fromVersion: string): Promise<{files: FileDiffDto[]}> => {
      calls.push(fromVersion)
      attempt += 1
      if (attempt === 1) return first.promise
      return Promise.resolve({files: [makeFileDiff(`path-${fromVersion}.md`)]})
    }
    const {host} = await renderRecords(member, store, {onLoadVersionDiff})
    await settle()

    await click(compareButtons(host, '0.9.0'))
    assert.ok(byRole(host, 'diff-loading'))
    first.reject(new Error('diff failed'))
    await settle()
    assert.ok(byRole(host, 'diff-error').textContent?.includes('diff failed'))
    assert.equal(host.querySelector('[data-role="diff-loading"]'), null)
    assert.deepEqual(calls, ['0.9.0'])

    await click(compareButtons(host, '0.9.0'))
    await settle()
    assert.ok(byRole(host, 'version-diff').textContent?.includes('path-0.9.0.md'))
    assert.equal(host.querySelector('[data-role="diff-error"]'), null)
    assert.equal(compareButtons(host, '0.9.0').textContent, t('version.hideDiff'))
    assert.deepEqual(calls, ['0.9.0', '0.9.0'])

    await click(compareButtons(host, '0.9.0'))
    assert.equal(host.querySelector('[data-role="version-diff"]'), null)
    assert.equal(compareButtons(host, '0.9.0').textContent, t('version.compareCurrent'))
    assert.deepEqual(calls, ['0.9.0', '0.9.0'])

    await click(compareButtons(host, '0.9.0'))
    assert.ok(byRole(host, 'version-diff').textContent?.includes('path-0.9.0.md'))
    assert.deepEqual(calls, ['0.9.0', '0.9.0'])

    await click(compareButtons(host, '1.0.0'))
    await settle()
    const openDiffs = allByRole(host, 'version-diff')
    assert.equal(openDiffs.length, 1)
    assert.equal(openDiffs[0]?.getAttribute('data-version'), '1.0.0')
    assert.deepEqual(calls, ['0.9.0', '0.9.0', '1.0.0'])
  })

  test('rollback modal rejects then succeeds via store.rollbackVersion and current version has no rollback button', async () => {
    let attempts = 0
    const {store, calls} = setupStore({
      rollbackVersion: () => {
        attempts += 1
        return attempts === 1 ? Promise.reject(new Error('rollback denied')) : Promise.resolve({version: '0.9.1'})
      },
    })
    const member = makeMember('m1', [])
    member.versions = [makeVersion('1.0.0', {current: true}), makeVersion('0.9.0')]
    const {host} = await renderRecords(member, store)
    await settle()

    const rollbacks = allByRole(host, 'rollback-version')
    assert.equal(rollbacks.length, 1)
    assert.equal(rollbacks[0]?.getAttribute('data-version'), '0.9.0')

    await click(must(rollbacks.at(0)))
    assert.equal(dialogs().length, 1)
    await click(buttonWithText(t('version.rollback'), lastDialog()))
    await settle()
    assert.equal(dialogs().length, 1)
    assert.ok(must(lastDialog().querySelector('[role="alert"]')).textContent?.includes('rollback denied'))
    await click(must(lastDialog().querySelector('button[aria-label="Close"]')))
    assert.equal(dialogs().length, 0)

    await click(allByRole(host, 'rollback-version')[0] ?? must(rollbacks.at(0)))
    await click(buttonWithText(t('version.rollback'), lastDialog()))
    await settle()
    assert.equal(dialogs().length, 0)
    assert.equal(countOf(calls, 'rollbackVersion'), 2)
    assert.deepEqual(lastArg(calls, 'rollbackVersion'), {tmSlug: 'm1', version: '0.9.0'})
  })
})
