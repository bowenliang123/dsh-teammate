// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, describe, expect, test} from 'vitest'
import {countOf, lastArg, makeTranscriptPage} from './storeSpecHelpers'
import {
  byTestId,
  byTestIdOrNull,
  buttonByText,
  cleanupWorkbenchTests,
  clickEl,
  deferred,
  flushAct,
  inputText,
  makeDraft,
  makeFileDiff,
  makeProps,
  makeStoreHandle,
  makeWb,
  mountWb,
  mustQuery,
  selectValue,
  t,
} from './workbenchFixtures'

afterEach(async () => {
  await cleanupWorkbenchTests()
})

function dialogOrNull(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

function dialogEl(): HTMLElement {
  const el = dialogOrNull()
  assert.ok(el !== null, 'expected open dialog')
  return el
}

function dialogCloseButton(): HTMLButtonElement {
  return mustQuery<HTMLButtonElement>(dialogEl(), `button[aria-label="${t('common.close')}"]`)
}

function modalCheckbox(key: string): HTMLInputElement {
  return mustQuery<HTMLInputElement>(dialogEl(), `input[data-change-key="${key}"]`)
}

function selectedCountText(): string {
  return byTestId('wb-selected-count').textContent ?? ''
}

describe('TrainingWorkbench archived state and restore', () => {
  test('archived workbench shows read-only transcript and archived notice instead of composer and draft pane, restores on success', async () => {
    const sessionId = 'sess-arch'
    const wbArchived = makeWb(sessionId, 'alpha', null, true)
    const wbLive = makeWb(sessionId, 'alpha', null, false)
    const page = makeTranscriptPage([{key: 'u-arch', kind: 'user', text: 'Archived message'}])
    let restored = false
    const gate = deferred<{slug: string; version: string}>()
    const {store, calls} = makeStoreHandle({
      workbench: wbArchived,
      page,
      api: {
        getWorkbench: () => Promise.resolve(restored ? wbLive : wbArchived),
        restoreMember: () =>
          Promise.resolve(
            gate.promise.then(r => {
              restored = true
              return r
            }),
          ),
      },
    })
    const {host} = await mountWb(makeProps(store, sessionId))
    expect(byTestId('wb-archived', host).textContent).toContain(t('wb.archivedNotice'))
    expect(byTestId('wb-chat-pane', host).getAttribute('data-readonly')).toBe('true')
    expect(host.textContent).toContain('Archived message')
    expect(byTestIdOrNull('wb-composer', host)).toBe(null)
    expect(byTestIdOrNull('wb-draft-pane', host)).toBe(null)

    await clickEl(byTestId('wb-restore', host))
    const restoringBtn = byTestId('wb-restore', host) as HTMLButtonElement
    expect(restoringBtn.disabled).toBe(true)
    expect(restoringBtn.textContent).toBe(t('common.loading'))

    gate.resolve({slug: 'alpha', version: '1.0.0'})
    await flushAct()
    expect(byTestIdOrNull('wb-archived', host)).toBe(null)
    expect(byTestIdOrNull('wb-composer', host)).not.toBe(null)
    expect(byTestId('wb-chat-pane', host).getAttribute('data-readonly')).toBe('false')
    expect(store.getSnapshot().notice?.text).toBe(t('wb.archiveRestored'))
    expect(countOf(calls, 'restoreMember')).toBe(1)
  })

  test('archived restore failure shows Error message, fallback for non-Error, and re-enables button', async () => {
    const wbArchived = makeWb('sess-arej', 'alpha', null, true)
    let mode: 'boom' | 'raw' = 'boom'
    const {store} = makeStoreHandle({workbench: wbArchived, api: {restoreMember: () => (mode === 'boom' ? Promise.reject(new Error('Restore boom')) : Promise.reject('plain reject string'))}})
    const {host} = await mountWb(makeProps(store, 'sess-arej'))
    await clickEl(byTestId('wb-restore', host))
    expect(byTestId('wb-restore-error', host).textContent).toBe('Restore boom')
    const btn = byTestId('wb-restore', host) as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    expect(btn.textContent).toBe(t('wb.restore'))

    mode = 'raw'
    await clickEl(btn)
    expect(byTestId('wb-restore-error', host).textContent).toBe(t('wb.restore'))
  })
})

describe('TrainingWorkbench right draft pane selection and modes', () => {
  test('renders draft title, version tags, overlap banner, selectable cards and toggle callbacks', async () => {
    const draft = makeDraft('draft-1', 'alpha', {stats: {itemCount: 2, added: 2, removed: 1, overlapCount: 1}})
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(host.querySelector('h3')?.textContent).toBe('Draft draft-1')
    expect(byTestId('wb-overlap-banner', host).textContent).toBe(t('draft.overlapBanner'))
    expect(host.textContent).toContain(`${t('draft.baseTag')} v1.0.0`)
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 2 / 2`)

    expect(host.querySelector('[data-chg-key="draft-1-k1"] input[type="checkbox"]')).toBe(null)
    await clickEl(byTestId('wb-open-accept', host))
    expect(modalCheckbox('draft-1-k1').checked).toBe(true)
    await clickEl(modalCheckbox('draft-1-k1'))
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 1 / 2`)
    expect(modalCheckbox('draft-1-k1').checked).toBe(false)
    await clickEl(modalCheckbox('draft-1-k1'))
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 2 / 2`)
    await clickEl(byTestId('wb-accept-cancel'))

    const selectAll = byTestId('wb-select-all', host)
    expect(selectAll.textContent).toBe(t('common.clear'))
    await clickEl(selectAll)
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 0 / 2`)
    expect(byTestId('wb-select-all', host).textContent).toBe(t('common.all'))
    await clickEl(byTestId('wb-select-all', host))
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 2 / 2`)

    const kindSelect = byTestId('wb-kind-filter', host) as HTMLSelectElement
    await selectValue(kindSelect, 'prompt')
    expect(host.querySelectorAll('[data-chg-key]').length).toBe(1)
    await selectValue(kindSelect, 'permission')
    expect(host.querySelectorAll('[data-chg-key]').length).toBe(1)
    expect(host.querySelector('[data-kind="permission"]')).not.toBe(null)
    await selectValue(kindSelect, 'skill')
    expect(host.querySelectorAll('[data-chg-key]').length).toBe(0)
    expect(byTestId('wb-semantic-cards', host).textContent).toContain(t('diff.noChanges'))
    await selectValue(kindSelect, 'all')
    expect(host.querySelectorAll('[data-chg-key]').length).toBe(2)

    const onlyBox = byTestId('wb-only-changes', host) as HTMLInputElement
    expect(onlyBox.checked).toBe(false)
    await clickEl(onlyBox)
    expect((byTestId('wb-only-changes', host) as HTMLInputElement).checked).toBe(true)
    await clickEl(byTestId('wb-only-changes', host))
    expect((byTestId('wb-only-changes', host) as HTMLInputElement).checked).toBe(false)
  })

  test('mode pills switch semantic/file views with fileDiffs and initial perDraftUi mode honored', async () => {
    const draft = makeDraft('draft-file', 'alpha', {fileDiffs: [makeFileDiff('skills/mask/SKILL.md')]})
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(byTestIdOrNull('wb-semantic-cards', host)).not.toBe(null)
    await clickEl(buttonByText(host, t('diff.fileMode')))
    expect(byTestIdOrNull('wb-semantic-cards', host)).toBe(null)
    expect(byTestId('wb-file-diffs', host).textContent).toContain('skills/mask/SKILL.md')
    await clickEl(buttonByText(host, t('diff.semanticMode')))
    expect(byTestIdOrNull('wb-semantic-cards', host)).not.toBe(null)

    const emptyFilesDraft = makeDraft('draft-empty-files', 'alpha', {fileDiffs: []})
    const second = makeStoreHandle({workbench: makeWb('sess-2', 'alpha', emptyFilesDraft)})
    second.store.setDraftUi('draft-empty-files', {mode: 'file'})
    const view2 = await mountWb(makeProps(second.store, 'sess-2'))
    expect(byTestId('wb-file-diffs', view2.host).textContent).toContain(t('diff.noChanges'))
  })

  test('empty draft items renders empty ChangeCards and zero-count selection state; baseVersion/currentVersion null tags render', async () => {
    const draft = makeDraft('draft-zero', 'alpha', {items: [], currentVersion: null, stats: {itemCount: 0, added: 0, removed: 0, overlapCount: 0}})
    draft.meta = {...draft.meta, baseVersion: null}
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect(byTestIdOrNull('wb-overlap-banner', host)).toBe(null)
    expect(host.textContent).toContain(t('draft.alignedTag'))
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 0 / 0`)
    expect(byTestId('wb-select-all', host).textContent).toBe(t('common.all'))
    expect(byTestId('wb-semantic-cards', host).textContent).toContain(t('diff.noChanges'))
    await clickEl(byTestId('wb-select-all', host))
    expect(store.getSnapshot().draftSelection['draft-zero']).toBeUndefined()
  })

  test('draft-action click with no matching cards does not throw and kindFilter invalid preset falls back to all', async () => {
    const draft = makeDraft('draft-empty-items', 'alpha', {items: [], stats: {itemCount: 0, added: 0, removed: 0, overlapCount: 0}})
    const page = makeTranscriptPage([{key: 'a-empty', kind: 'draft-action', toolName: 'tool_x', path: 'nothing/here.md'}])
    const {store} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft), page})
    store.setDraftUi('draft-empty-items', {kindFilter: 'not-a-real-kind'})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    expect((byTestId('wb-kind-filter', host) as HTMLSelectElement).value).toBe('all')
    await clickEl(mustQuery<HTMLButtonElement>(host, '[data-action-key="a-empty"]'))
    expect(byTestIdOrNull('wb-draft-pane', host)).not.toBe(null)
  })
})

describe('TrainingWorkbench inline accept modal', () => {
  test('opens with suggestedVersion, cancel and close button dismiss without calling acceptDraft', async () => {
    const draft = makeDraft('draft-1', 'alpha', {suggestedVersion: '3.0.0-beta.2'})
    const {store, calls} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-accept', host))
    expect(dialogEl().getAttribute('aria-label')).toBe(t('modal.acceptTitle'))
    expect((byTestId('wb-accept-version') as HTMLInputElement).value).toBe('3.0.0-beta.2')
    expect((byTestId('wb-accept-note') as HTMLInputElement).value).toBe('')

    await clickEl(byTestId('wb-accept-cancel'))
    expect(dialogOrNull()).toBe(null)
    expect(countOf(calls, 'acceptDraft')).toBe(0)

    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(dialogCloseButton())
    expect(dialogOrNull()).toBe(null)
    expect(countOf(calls, 'acceptDraft')).toBe(0)
  })

  test('confirm accept all selected publishes newVersion and closes modal, refreshes workbench and pushes notice', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const {store, calls, state} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {
        acceptDraft: req => {
          state.workbench = {...state.workbench, activeDraft: null}
          return Promise.resolve({version: req.newVersion ?? '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'alpha', slug: 'alpha'})
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    const transcriptBefore = countOf(calls, 'readTranscript')
    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(byTestId('wb-accept-confirm'))
    expect(lastArg(calls, 'acceptDraft')).toEqual({draftId: 'draft-1', newVersion: '1.1.0'})
    expect(dialogOrNull()).toBe(null)
    expect(store.getSnapshot().notice?.text).toBe(t('notice.accepted'))
    expect(byTestIdOrNull('wb-no-draft', host)).not.toBe(null)
    expect(countOf(calls, 'readTranscript')).toBeGreaterThan(transcriptBefore)
  })

  test('partial selection accept sends selected changeKeys and note and omits newVersion when input blank', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const {store, calls} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {acceptDraft: req => Promise.resolve({version: '1.0.0', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'alpha', slug: req.draftId})},
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(modalCheckbox('draft-1-k2'))
    expect(selectedCountText()).toBe(`${t('draft.selectedLabel')}: 1 / 2`)
    await inputText(byTestId('wb-accept-version') as HTMLInputElement, '   ')
    await inputText(byTestId('wb-accept-note') as HTMLInputElement, 'Only delivery rule')
    await clickEl(byTestId('wb-accept-confirm'))
    expect(lastArg(calls, 'acceptDraft')).toEqual({draftId: 'draft-1', changeKeys: ['draft-1-k1'], note: 'Only delivery rule'})
    expect(dialogOrNull()).toBe(null)
  })

  test('partial selection with trimmed non-empty version passes both newVersion and changeKeys', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const {store, calls} = makeStoreHandle({workbench: makeWb('sess-1', 'alpha', draft)})
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(modalCheckbox('draft-1-k1'))
    await inputText(byTestId('wb-accept-version') as HTMLInputElement, '  1.2.0  ')
    await clickEl(byTestId('wb-accept-confirm'))
    expect(lastArg(calls, 'acceptDraft')).toEqual({draftId: 'draft-1', changeKeys: ['draft-1-k2'], newVersion: '1.2.0'})
  })

  test('accept rejection keeps modal open with inline error for Error and fallback message, retry succeeds', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    let mode: 'failError' | 'failEmptyError' | 'ok' = 'failError'
    const {store, calls} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {
        acceptDraft: req => {
          if (mode === 'failError') return Promise.reject(new Error('Semver collision'))
          if (mode === 'failEmptyError') return Promise.reject(new Error(''))
          return Promise.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'alpha', slug: req.draftId})
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(byTestId('wb-accept-confirm'))
    expect(dialogOrNull()).not.toBe(null)
    expect(byTestId('wb-accept-error').textContent).toBe('Semver collision')

    mode = 'failEmptyError'
    await clickEl(byTestId('wb-accept-confirm'))
    expect(byTestId('wb-accept-error').textContent).toBe(t('modal.acceptTitle'))

    mode = 'ok'
    await clickEl(byTestId('wb-accept-confirm'))
    expect(dialogOrNull()).toBe(null)
    expect(countOf(calls, 'acceptDraft')).toBe(3)
  })

  test('accept busy state disables confirm and blocks close until deferred resolves', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const gate = deferred<{version: string; remainingChangeCount: number; draftDeleted: boolean; tmSlug: string; slug: string}>()
    const {store} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {
        acceptDraft: req => {
          void req
          return gate.promise
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-accept', host))
    await clickEl(byTestId('wb-accept-confirm'))
    expect((byTestId('wb-accept-confirm') as HTMLButtonElement).disabled).toBe(true)
    await clickEl(byTestId('wb-accept-cancel'))
    expect(dialogOrNull()).not.toBe(null)
    await clickEl(dialogCloseButton())
    expect(dialogOrNull()).not.toBe(null)
    gate.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'alpha', slug: 'alpha'})
    await flushAct()
    expect(dialogOrNull()).toBe(null)
  })
})

describe('TrainingWorkbench inline discard modal', () => {
  test('discard cancel and close icon dismiss without discarding, confirm success discards and refreshes workbench', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const {store, calls, state} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {
        discardDraft: () => {
          state.workbench = {...state.workbench, activeDraft: null}
          return Promise.resolve({discarded: true as const, tmSlug: 'alpha'})
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-discard', host))
    expect(dialogEl().getAttribute('aria-label')).toBe(t('modal.discardTitle'))
    expect(dialogEl().textContent).toContain('Draft draft-1')
    await clickEl(byTestId('wb-discard-cancel'))
    expect(dialogOrNull()).toBe(null)
    expect(countOf(calls, 'discardDraft')).toBe(0)

    await clickEl(byTestId('wb-open-discard', host))
    await clickEl(dialogCloseButton())
    expect(dialogOrNull()).toBe(null)
    expect(countOf(calls, 'discardDraft')).toBe(0)

    await clickEl(byTestId('wb-open-discard', host))
    await clickEl(byTestId('wb-discard-confirm'))
    expect(lastArg(calls, 'discardDraft')).toEqual({draftId: 'draft-1'})
    expect(countOf(calls, 'discardDraft')).toBe(1)
    expect(dialogOrNull()).toBe(null)
    expect(store.getSnapshot().notice?.text).toBe(t('notice.discarded'))
    expect(byTestIdOrNull('wb-no-draft', host)).not.toBe(null)
  })

  test('discard rejection keeps modal open with inline error and busy blocks close', async () => {
    const draft = makeDraft('draft-1', 'alpha')
    const gate = deferred<{discarded: true; tmSlug: string}>()
    let mode: 'busy' | 'failError' = 'failError'
    const {store} = makeStoreHandle({
      workbench: makeWb('sess-1', 'alpha', draft),
      api: {
        discardDraft: () => {
          if (mode === 'busy') return gate.promise
          return Promise.reject(new Error('Discard blocked'))
        },
      },
    })
    const {host} = await mountWb(makeProps(store, 'sess-1'))
    await clickEl(byTestId('wb-open-discard', host))
    await clickEl(byTestId('wb-discard-confirm'))
    expect(dialogOrNull()).not.toBe(null)
    expect(byTestId('wb-discard-error').textContent).toBe('Discard blocked')
    await clickEl(byTestId('wb-discard-cancel'))
    expect(dialogOrNull()).toBe(null)

    mode = 'busy'
    await clickEl(byTestId('wb-open-discard', host))
    await clickEl(byTestId('wb-discard-confirm'))
    expect((byTestId('wb-discard-confirm') as HTMLButtonElement).disabled).toBe(true)
    await clickEl(byTestId('wb-discard-cancel'))
    expect(dialogOrNull()).not.toBe(null)
    gate.resolve({discarded: true, tmSlug: 'alpha'})
    await flushAct()
    expect(dialogOrNull()).toBe(null)
  })
})
