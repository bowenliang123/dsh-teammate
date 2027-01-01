// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act} from 'react'
import {afterEach, describe, test} from 'vitest'
import {ApiError} from '../../src/client/api'
import {
  CreateModal,
  type ConflictPolicy,
  type CreateModalApiSlice,
  type CreateModalProps,
  type ImportConflictOptions,
  type ImportHostFolderRequest,
  type QuickCreateRequest,
} from '../../src/client/components/CreateModals'
import type {DirectoryListingLike, UiWorkspaceClientFace} from '../../src/client/services'
import type {ImportResult} from '../../src/shared/types'
import {
  buttonEl,
  cleanups,
  clickEl,
  clearDialogNodes,
  collectSpy,
  countSpy,
  deferred,
  fakeStore,
  flush,
  inputEl,
  listingOf,
  makeFile,
  makeFlowDeps,
  mountNode,
  noopFn,
  pathSel,
  queryAll,
  queryEl,
  queryOpt,
  selectEl,
  selectOption,
  setFiles,
  t,
  typeText,
} from './createModalFixtures'

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  clearDialogNodes()
})

const okZipImport = async (): Promise<ImportResult> => ({slug: 'ok', version: '1'})
const stubZipBytes = async (): Promise<ImportResult> => ({slug: 'z', version: '1'})

type ApiHostReq = Parameters<CreateModalApiSlice['importFromHostFolder']>[0]
function baseProps(extra: Partial<CreateModalProps> = {}): CreateModalProps {
  const {flows} = makeFlowDeps()
  return {open: true, initialTab: 'guide', t, flows, onClose: noopFn, onCreated: noopFn, ...extra}
}

function dialogCount(): number {
  return document.querySelectorAll('[role=dialog]').length
}

function activeTabTestId(): string | null {
  const tabs = queryAll('[role=tab]')
  const active = tabs.find(el => el.getAttribute('aria-selected') === 'true')
  return active === undefined ? null : active.getAttribute('data-testid')
}

describe('CreateModal shell and tabs', () => {
  test('renders nothing when closed and renders TmModal when open with default close label', async () => {
    await mountNode(<CreateModal {...baseProps({open: false})} />)
    assert.equal(dialogCount(), 0)
    await mountNode(<CreateModal {...baseProps({initialTab: 'quick', closeLabel: undefined})} />)
    assert.equal(dialogCount(), 1)
    assert.equal(queryEl('.tm-modal-title').textContent, t('create.title'))
  })

  test('opens on initialTab, switches tabs and resets when instanceKey changes', async () => {
    const initialProps = baseProps({initialTab: 'quick', closeLabel: 'Close custom', instanceKey: 1})
    const mounted = await mountNode(<CreateModal {...initialProps} />)
    assert.equal(activeTabTestId(), 'tab-quick')
    assert.equal(queryOpt('[data-testid=panel-guide]'), null)
    assert.ok(queryOpt('[data-testid=panel-quick]') !== null)
    await clickEl(queryEl('[data-testid=tab-import]'))
    assert.equal(activeTabTestId(), 'tab-import')
    assert.ok(queryOpt('[data-testid=panel-import]') !== null)
    await clickEl(queryEl('[data-testid=tab-guide]'))
    assert.equal(activeTabTestId(), 'tab-guide')
    await clickEl(queryEl('[data-testid=tab-import]'))
    await mounted.update(<CreateModal {...initialProps} instanceKey={2} />)
    assert.equal(activeTabTestId(), 'tab-quick')
    await mounted.update(<CreateModal {...initialProps} open={false} instanceKey={3} />)
    assert.equal(dialogCount(), 0)
  })

  test('close button invokes onClose callback', async () => {
    const closeCounter = countSpy()
    await mountNode(<CreateModal {...baseProps({closeLabel: 'Shut', onClose: closeCounter.bump})} />)
    const closeBtn = document.querySelector('button[aria-label=Shut]')
    assert.ok(closeBtn !== null)
    await clickEl(closeBtn)
    assert.equal(closeCounter.get(), 1)
  })
})

describe('CreateModal guide tab', () => {
  test('starts guided flow with fallback title and calls onGuideStarted then onClose', async () => {
    const {flows, createCalls, registerCalls} = makeFlowDeps({sessionId: 'sess-guide-1', withWorkspaces: true})
    const started = collectSpy<string>()
    const closeCounter = countSpy()
    await mountNode(<CreateModal {...baseProps({flows, initialTab: 'guide', onGuideStarted: started.push, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.equal(createCalls.length, 1)
    assert.equal(registerCalls.length, 1)
    assert.equal(registerCalls[0]?.title, t('action.guidedCreate'))
    assert.equal(registerCalls[0]?.purpose, 'create')
    assert.deepEqual(started.items, ['sess-guide-1'])
    assert.equal(closeCounter.get(), 1)
    assert.equal(dialogCount(), 1)
  })

  test('starts guided flow with typed trimmed title via onStartGuideSession fallback', async () => {
    const {flows, registerCalls} = makeFlowDeps({sessionId: 'sess-guide-2'})
    const started = collectSpy<string>()
    const closeCounter = countSpy()
    await mountNode(<CreateModal {...baseProps({flows, initialTab: 'guide', onStartGuideSession: started.push, onClose: closeCounter.bump})} />)
    await typeText(inputEl('[data-testid=guide-title]'), '  Build a research bot  ')
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.equal(registerCalls[0]?.title, 'Build a research bot')
    assert.deepEqual(started.items, ['sess-guide-2'])
    assert.equal(closeCounter.get(), 1)
  })

  test('opens session via uiWorkspace when no callbacks and closes directly when uiWorkspace absent', async () => {
    const opened: string[] = []
    const uw: UiWorkspaceClientFace = {
      openSession: id => {
        opened.push(id)
      },
      listDirectory: async () => listingOf('/', '/', []),
    }
    const first = makeFlowDeps({sessionId: 'sess-ws', uiWorkspace: uw})
    const closeFirst = countSpy()
    const mounted = await mountNode(<CreateModal {...baseProps({flows: first.flows, initialTab: 'guide', onClose: closeFirst.bump})} />)
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.deepEqual(opened, ['sess-ws'])
    assert.equal(closeFirst.get(), 1)

    const second = makeFlowDeps({sessionId: 'sess-plain'})
    const closeSecond = countSpy()
    await mounted.update(<CreateModal {...baseProps({flows: second.flows, initialTab: 'guide', instanceKey: 2, onClose: closeSecond.bump})} />)
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.equal(closeSecond.get(), 1)
  })

  test('guide busy disables start button and rejections show error without closing', async () => {
    const gate = deferred<string>()
    const first = makeFlowDeps({createImpl: () => gate.promise})
    const closeCounter = countSpy()
    const mounted = await mountNode(<CreateModal {...baseProps({flows: first.flows, initialTab: 'guide', onClose: closeCounter.bump})} />)
    await act(async () => {
      buttonEl('[data-testid=guide-start]').click()
      await Promise.resolve()
    })
    assert.ok(buttonEl('[data-testid=guide-start]').disabled)
    await act(async () => {
      gate.resolve('sess-ok')
    })
    await flush()
    assert.equal(closeCounter.get(), 1)

    const failFlows = makeFlowDeps({createImpl: () => Promise.reject(new Error('guide boom'))}).flows
    await mounted.update(<CreateModal {...baseProps({flows: failFlows, initialTab: 'guide', instanceKey: 2, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'guide boom')
    assert.equal(dialogCount(), 1)
    assert.equal(closeCounter.get(), 1)

    const rawFlows = makeFlowDeps({createImpl: () => Promise.reject('raw guide')}).flows
    await mounted.update(<CreateModal {...baseProps({flows: rawFlows, initialTab: 'guide', instanceKey: 3, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=guide-start]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('create.guideStart'))
    assert.equal(closeCounter.get(), 1)
  })
})

describe('CreateModal quick tab', () => {
  test('disables submit on empty title, falls back summary, changes hue select and creates via onCreateQuick', async () => {
    const requests: QuickCreateRequest[] = []
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    const onCreateQuick = async (req: QuickCreateRequest): Promise<{slug: string; version: string}> => {
      requests.push(req)
      return {slug: 'quick-one', version: '1.0.0'}
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'quick', onCreateQuick, onCreated: created.push, onClose: closeCounter.bump})} />)
    assert.ok(buttonEl('[data-testid=quick-submit]').disabled)
    await typeText(inputEl('[data-testid=quick-title]'), '   ')
    assert.ok(buttonEl('[data-testid=quick-submit]').disabled)
    await typeText(inputEl('[data-testid=quick-title]'), '  Analyst ')
    assert.equal(buttonEl('[data-testid=quick-submit]').disabled, false)
    await selectOption(selectEl('[data-testid=quick-hue]'), 'celadon')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.deepEqual(requests, [{title: 'Analyst', summary: 'Analyst', hue: 'celadon'}])
    assert.deepEqual(created.items, ['quick-one'])
    assert.equal(closeCounter.get(), 1)
    assert.equal(dialogCount(), 1)
  })

  test('supports swatch hue buttons, summary, model and reasoning effort inputs', async () => {
    const requests: QuickCreateRequest[] = []
    const onCreateQuick = async (req: QuickCreateRequest): Promise<{slug: string; version: string}> => {
      requests.push(req)
      return {slug: 'swatch-one', version: '1.0.0'}
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'quick', onCreateQuick})} />)
    await clickEl(queryEl('[data-testid=hue-swatch-terracotta]'))
    assert.equal(queryEl('[data-testid=hue-swatch-terracotta]').getAttribute('aria-pressed'), 'true')
    assert.equal(queryEl('[data-testid=hue-swatch-mist]').getAttribute('aria-pressed'), 'false')
    await clickEl(queryEl('[data-testid=hue-swatch-mist]'))
    await typeText(inputEl('[data-testid=quick-title]'), 'Reviewer')
    await typeText(inputEl('[data-testid=quick-summary]'), '  Reviews diffs  ')
    await typeText(inputEl('[data-testid=quick-model]'), ' deepseek-reasoner ')
    await selectOption(selectEl('[data-testid=quick-effort]'), 'high')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.deepEqual(requests, [{title: 'Reviewer', summary: 'Reviews diffs', hue: 'mist', model: 'deepseek-reasoner', reasoningEffort: 'high'}])
  })

  test('quick tab falls back to store.createQuickMember and api.createQuick when onCreateQuick omitted', async () => {
    const seen: string[] = []
    const created = collectSpy<string>()
    const store = fakeStore(async req => {
      seen.push((req as {title: string}).title)
      return {slug: 'store-made', version: '1.0.0'}
    })
    const mounted = await mountNode(<CreateModal {...baseProps({initialTab: 'quick', store, onCreated: created.push})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'StoreBot')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.deepEqual(seen, ['StoreBot'])
    assert.deepEqual(created.items, ['store-made'])

    const api = {
      importZipBytes: stubZipBytes,
      importFromHostFolder: async (): Promise<ImportResult> => ({slug: 'h', version: '1'}),
      createQuick: async (req: QuickCreateRequest): Promise<{slug: string; version: string}> => ({slug: `api-${req.title}`, version: '1'}),
    }
    await mounted.update(<CreateModal {...baseProps({initialTab: 'quick', instanceKey: 2, store: undefined, api, onCreated: created.push})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'ApiBot')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.deepEqual(created.items, ['store-made', 'api-ApiBot'])
  })

  test('quick busy disables submit and rejections or missing creator show inline error', async () => {
    const gate = deferred<{slug: string; version: string}>()
    const slowQuick = async (): Promise<{slug: string; version: string}> => gate.promise
    const closeCounter = countSpy()
    const mounted = await mountNode(<CreateModal {...baseProps({initialTab: 'quick', onCreateQuick: slowQuick, onClose: closeCounter.bump})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'BusyBot')
    await act(async () => {
      buttonEl('[data-testid=quick-submit]').click()
      await Promise.resolve()
    })
    assert.ok(buttonEl('[data-testid=quick-submit]').disabled)
    await act(async () => {
      gate.resolve({slug: 'busy-ok', version: '1'})
    })
    await flush()
    assert.equal(closeCounter.get(), 1)

    const errQuick = async (): Promise<{slug: string; version: string}> => {
      throw new Error('quick rejected')
    }
    await mounted.update(<CreateModal {...baseProps({initialTab: 'quick', instanceKey: 2, onCreateQuick: errQuick, onClose: closeCounter.bump})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'ErrBot')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'quick rejected')

    const rawQuick = async (): Promise<{slug: string; version: string}> => Promise.reject('string reason')
    await mounted.update(<CreateModal {...baseProps({initialTab: 'quick', instanceKey: 3, onCreateQuick: rawQuick, onClose: closeCounter.bump})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'RawBot')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('create.submitQuick'))

    await mounted.update(<CreateModal {...baseProps({initialTab: 'quick', instanceKey: 4, onClose: closeCounter.bump})} />)
    await typeText(inputEl('[data-testid=quick-title]'), 'NoRunner')
    await clickEl(queryEl('[data-testid=quick-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('create.submitQuick'))
    assert.equal(closeCounter.get(), 1)
  })
})
describe('CreateModal import sources and conflict controls', () => {
  test('switches all 3 sources, handles empty and null file lists and gates submit', async () => {
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip: okZipImport})} />)
    assert.ok(queryOpt('[data-testid=zip-input]') !== null)
    assert.equal(queryOpt('[data-testid=zip-selected]'), null)
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)

    const zip = makeFile('pack.zip', 'zipbytes')
    await setFiles(inputEl('[data-testid=zip-input]'), [zip])
    assert.equal(queryEl('[data-testid=zip-selected]').textContent, 'pack.zip')
    assert.equal(buttonEl('[data-testid=import-submit]').disabled, false)

    await setFiles(inputEl('[data-testid=zip-input]'), [])
    assert.equal(queryOpt('[data-testid=zip-selected]'), null)
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)

    await setFiles(inputEl('[data-testid=zip-input]'), null)
    assert.equal(queryOpt('[data-testid=zip-selected]'), null)
    await setFiles(inputEl('[data-testid=zip-input]'), [zip])
    assert.equal(buttonEl('[data-testid=import-submit]').disabled, false)

    await clickEl(queryEl('[data-testid=source-folder]'))
    assert.equal(queryEl('[data-testid=source-folder]').getAttribute('aria-checked'), 'true')
    assert.ok(queryOpt('[data-testid=folder-input]') !== null)
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)
    await setFiles(inputEl('[data-testid=folder-input]'), [makeFile('TEAMMATE.md', 'x', 'pkg/TEAMMATE.md'), makeFile('SKILL.md', 'y')])
    assert.equal(queryEl('[data-testid=folder-count]').textContent, '2')
    assert.equal(buttonEl('[data-testid=import-submit]').disabled, false)

    await clickEl(queryEl('[data-testid=source-host]'))
    assert.equal(queryEl('[data-testid=source-host]').getAttribute('aria-checked'), 'true')
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)
    await typeText(inputEl('[data-testid=host-path]'), '/srv/pkg')
    assert.equal(buttonEl('[data-testid=import-submit]').disabled, false)
    await clickEl(queryEl('[data-testid=source-zip]'))
    assert.ok(queryOpt('[data-testid=zip-input]') !== null)
  })

  test('overwrite policy reveals confirm checkbox and requires checked state', async () => {
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip: okZipImport})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await typeText(inputEl('[data-testid=host-path]'), '/srv/pkg')
    assert.equal(queryOpt('[data-testid=overwrite-box]'), null)
    await clickEl(queryEl('[data-testid=conflict-overwrite]'))
    assert.ok(queryOpt('[data-testid=overwrite-box]') !== null)
    assert.ok(queryOpt('[data-testid=overwrite-warning]') !== null)
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)
    await clickEl(queryEl('[data-testid=overwrite-check]'))
    assert.equal(inputEl('[data-testid=overwrite-check]').checked, true)
    assert.equal(buttonEl('[data-testid=import-submit]').disabled, false)
    await switchHostAndSubmitFalseCheck()
  })

  async function switchHostAndSubmitFalseCheck(): Promise<void> {
    await clickEl(queryEl('[data-testid=conflict-rename]'))
    assert.equal(queryOpt('[data-testid=overwrite-box]'), null)
    await clickEl(queryEl('[data-testid=conflict-overwrite]'))
    assert.equal(inputEl('[data-testid=overwrite-check]').checked, false)
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)
  }

  test('host manual-only hint renders when no lister is available and submits trimmed path', async () => {
    const calls: ImportHostFolderRequest[] = []
    const onImportHostFolder = async (req: ImportHostFolderRequest): Promise<ImportResult> => {
      calls.push(req)
      return {slug: 'host-manual', version: '1.0.0'}
    }
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportHostFolder, onCreated: created.push, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    assert.ok(queryOpt('[data-testid=host-manual-only]') !== null)
    assert.equal(queryOpt('[data-testid=import-browse]'), null)
    await typeText(inputEl('[data-testid=host-path]'), '  /host/manual  ')
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.deepEqual(calls, [{path: '/host/manual', conflictPolicy: 'rename', overwriteConfirmed: false}])
    assert.deepEqual(created.items, ['host-manual'])
    assert.equal(closeCounter.get(), 1)
  })
})
describe('CreateModal zip and folder import execution', () => {
  test('zip submit sends raw file bytes and calls onCreated and onClose', async () => {
    const raw = new Uint8Array([80, 75, 3, 4, 9, 8])
    const file = new File([raw], 'archive.zip')
    const got: Array<{bytes: number[]; opts: ImportConflictOptions}> = []
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    const onImportZip = async (bytes: Uint8Array, opts: ImportConflictOptions): Promise<ImportResult> => {
      got.push({bytes: Array.from(bytes), opts})
      return {slug: 'imported-zip', version: '1.0.0'}
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip, onCreated: created.push, onClose: closeCounter.bump})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [file])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(got.length, 1)
    assert.deepEqual(got[0]?.bytes, Array.from(raw))
    assert.deepEqual(got[0]?.opts, {conflictPolicy: 'rename', overwriteConfirmed: false, restoreArchive: true})
    assert.deepEqual(created.items, ['imported-zip'])
    assert.equal(closeCounter.get(), 1)
  })

  test('zip busy disables submit during pending request', async () => {
    const gate = deferred<ImportResult>()
    const onImportZip = async (): Promise<ImportResult> => gate.promise
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('p.zip', '12345')])
    await act(async () => {
      buttonEl('[data-testid=import-submit]').click()
      await Promise.resolve()
    })
    assert.ok(buttonEl('[data-testid=import-submit]').disabled)
    await act(async () => {
      gate.resolve({slug: 'done', version: '1'})
    })
    await flush()
  })

  test('restoreArchive checkbox defaults true, forwards false when unchecked and omits for folder', async () => {
    const optsSeen: ImportConflictOptions[] = []
    const onImportZip = async (_bytes: Uint8Array, opts: ImportConflictOptions): Promise<ImportResult> => {
      optsSeen.push(opts)
      return {slug: 'arch', version: '1'}
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('a.zip', '1234')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    await clickEl(queryEl('[data-testid=restore-archive]'))
    await clickEl(queryEl('[data-testid=import-submit]'))
    await clickEl(queryEl('[data-testid=source-folder]'))
    await setFiles(inputEl('[data-testid=folder-input]'), [makeFile('TEAMMATE.md', 'body', 'TEAMMATE.md')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.deepEqual(optsSeen[0], {conflictPolicy: 'rename', overwriteConfirmed: false, restoreArchive: true})
    assert.deepEqual(optsSeen[1], {conflictPolicy: 'rename', overwriteConfirmed: false, restoreArchive: false})
    assert.deepEqual(optsSeen[2], {conflictPolicy: 'rename', overwriteConfirmed: false})
  })

  test('folder source zips files and submits to onImportZip via api fallback too', async () => {
    const got: Uint8Array[] = []
    const onImportZip = async (bytes: Uint8Array, _opts: ImportConflictOptions): Promise<ImportResult> => {
      got.push(bytes)
      return {slug: 'folder-slug', version: '2.0.0'}
    }
    const created = collectSpy<string>()
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip, onCreated: created.push})} />)
    await clickEl(queryEl('[data-testid=source-folder]'))
    await setFiles(inputEl('[data-testid=folder-input]'), [makeFile('TEAMMATE.md', 'hello world', 'pkg/TEAMMATE.md'), makeFile('extra.md', 'more content')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(got.length, 1)
    assert.ok((got[0]?.byteLength ?? 0) > 20)
    assert.deepEqual(created.items, ['folder-slug'])

    const apiZipSeen: Uint8Array[] = []
    const api = {
      importZipBytes: async (bytes: Uint8Array): Promise<ImportResult> => {
        apiZipSeen.push(bytes)
        return {slug: 'api-zip-slug', version: '1.0.0'}
      },
      importFromHostFolder: async (): Promise<ImportResult> => ({slug: 'api-host-fallback', version: '1'}),
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', api})} />)
    await setFiles(queryAll('[data-testid=zip-input]').at(-1) as HTMLInputElement, [makeFile('via-api.zip', 'abcdef')])
    const submits = queryAll('[data-testid=import-submit]')
    await clickEl(submits.at(-1) ?? document.body)
    assert.equal(apiZipSeen.length, 1)
    assert.ok(apiZipSeen[0]?.byteLength === 6)
  })

  async function runConflictRetryScenario(kind: ConflictPolicy, secondFails: boolean): Promise<void> {
    const optsSeen: ImportConflictOptions[] = []
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    const onImportZip = async (_bytes: Uint8Array, opts: ImportConflictOptions): Promise<ImportResult> => {
      optsSeen.push(opts)
      if (optsSeen.length === 1) throw new ApiError('tm/conflict-path', 'path exists')
      if (secondFails) throw new Error('overwrite denied')
      return {slug: ['retried-', opts.conflictPolicy].join(''), version: '1.0.0'}
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip, onCreated: created.push, onClose: closeCounter.bump})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('c.zip', '123456')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.ok(queryOpt('[data-testid=import-conflict]') !== null)
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'path exists')
    await clickEl(queryEl(kind === 'rename' ? '[data-testid=import-rename-retry]' : '[data-testid=import-overwrite-retry]'))
    assert.equal(optsSeen.length, 2)
    if (kind === 'rename') {
      assert.deepEqual(optsSeen[1], {conflictPolicy: 'rename', overwriteConfirmed: false, restoreArchive: true})
    } else {
      assert.deepEqual(optsSeen[1], {conflictPolicy: 'overwrite', overwriteConfirmed: true, restoreArchive: true})
    }
    if (secondFails) {
      assert.equal(queryEl('[data-testid=modal-error]').textContent, 'overwrite denied')
      assert.deepEqual(created.items, [])
      assert.equal(closeCounter.get(), 0)
    } else {
      assert.deepEqual(created.items, [['retried-', kind].join('')])
      assert.equal(closeCounter.get(), 1)
    }
  }

  test('zip conflict then retry rename succeeds', async () => {
    await runConflictRetryScenario('rename', false)
  })

  test('zip conflict then confirm overwrite succeeds', async () => {
    await runConflictRetryScenario('overwrite', false)
  })

  test('zip conflict then overwrite retry rejection stays open with error', async () => {
    await runConflictRetryScenario('overwrite', true)
  })

  test('non-conflict zip errors do not show conflict prompt', async () => {
    const first = async (): Promise<ImportResult> => Promise.reject(new Error('corrupt zip'))
    const second = async (): Promise<ImportResult> => Promise.reject('corrupt raw')
    const mounted = await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip: first})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('x.zip', 'zzz')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'corrupt zip')
    assert.equal(queryOpt('[data-testid=import-conflict]'), null)
    await mounted.update(<CreateModal {...baseProps({initialTab: 'import', instanceKey: 2, onImportZip: second})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('x.zip', 'zzz')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('import.submit'))
    assert.equal(queryOpt('[data-testid=import-conflict]'), null)
  })

  test('empty import slug and size cap and missing importer errors surface inline', async () => {
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    const onImportZip = async (): Promise<ImportResult> => ({slug: '', version: '1'})
    const mounted = await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportZip, onCreated: created.push, onClose: closeCounter.bump})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('x.zip', 'zzz')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('import.submit'))
    assert.deepEqual(created.items, [])
    assert.equal(closeCounter.get(), 0)

    await mounted.update(<CreateModal {...baseProps({initialTab: 'import', instanceKey: 2, maxZipBytes: 4, onImportZip: async () => ({slug: 'never', version: '1'})})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('big.zip', '0123456789')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'Zip archive exceeds size limit')

    await mounted.update(<CreateModal {...baseProps({initialTab: 'import', instanceKey: 3})} />)
    await setFiles(inputEl('[data-testid=zip-input]'), [makeFile('nomethod.zip', 'abc')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('import.submit'))
  })

  test('folder zipFileList size cap exceeded surfaces inline error', async () => {
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', maxZipBytes: 4, onImportZip: async () => ({slug: 'no', version: '1'})})} />)
    await clickEl(queryEl('[data-testid=source-folder]'))
    await setFiles(inputEl('[data-testid=folder-input]'), [makeFile('TEAMMATE.md', '0123456789', 'TEAMMATE.md')])
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.match(queryEl('[data-testid=modal-error]').textContent, /Folder too large/)
  })
})
describe('CreateModal host folder browse and import', () => {
  test('browse loads home initially, drills entries, selects folder into path and toggles closed', async () => {
    const root = listingOf('/', '/home', ['home'], [])
    const homeDir = listingOf('/home', '/home', ['work'], [])
    const workDir = listingOf('/home/work', '/home', [], [])
    const calls: Array<string | undefined> = []
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      calls.push(path)
      if (path === '/home') return homeDir
      if (path === '/home/work') return workDir
      return root
    }
    const hostReqs: ImportHostFolderRequest[] = []
    const onImportHostFolder = async (req: ImportHostFolderRequest): Promise<ImportResult> => {
      hostReqs.push(req)
      return {slug: 'picked-host', version: '1.0.0'}
    }
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', listDirectory: lister, onImportHostFolder, onCreated: created.push, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.ok(queryOpt('[data-testid=embedded-picker]') !== null)
    assert.ok(queryOpt('[data-testid=picker-native-pick]') === null)
    assert.deepEqual(calls, [undefined])

    await clickEl(queryEl(pathSel('/home')))
    await clickEl(queryEl(pathSel('/home/work')))
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/home/work')
    await clickEl(queryEl('[data-testid=picker-use]'))
    assert.equal(inputEl('[data-testid=host-path]').value, '/home/work')
    assert.equal(queryOpt('[data-testid=embedded-picker]'), null)

    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.ok(queryOpt('[data-testid=embedded-picker]') !== null)
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.equal(queryOpt('[data-testid=embedded-picker]'), null)
    assert.deepEqual(calls, [undefined, '/home', '/home/work', '/home/work'])

    await clickEl(queryImportSubmitAllLast())
    assert.deepEqual(hostReqs, [{path: '/home/work', conflictPolicy: 'rename', overwriteConfirmed: false}])
    assert.deepEqual(created.items, ['picked-host'])
    assert.equal(closeCounter.get(), 1)
  })

  function queryImportSubmitAllLast(): HTMLElement {
    const all = queryAll('[data-testid=import-submit]')
    const last = all.at(-1)
    assert.ok(last !== undefined)
    return last
  }

  test('browse passes typed hostPath and shows browse load errors on rejection', async () => {
    let mode: 'ok' | 'err' | 'raw' = 'err'
    const seen: Array<string | undefined> = []
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      seen.push(path)
      if (mode === 'err') throw new Error('no access')
      if (mode === 'raw') throw 'raw browse fail'
      return listingOf(path ?? '/home', '/home', [])
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', listDirectory: lister})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await typeText(inputEl('[data-testid=host-path]'), '  /custom/start  ')
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.deepEqual(seen, ['/custom/start'])
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'no access')
    assert.equal(queryOpt('[data-testid=embedded-picker]'), null)

    mode = 'raw'
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('import.browseHost'))

    mode = 'ok'
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.ok(queryOpt('[data-testid=embedded-picker]') !== null)
    assert.equal(queryOpt('[data-testid=modal-error]'), null)
  })

  test('falls back to flows.uiWorkspace.listDirectory and supports native pick inside embedded picker', async () => {
    const home = listingOf('/home', '/home', [], [])
    const picked = listingOf('/native/dir', '/home', [], [])
    const uw = {
      openSession: (_id: string): void => {},
      listDirectory: async (p?: string): Promise<DirectoryListingLike> => (p === '/native/dir' ? picked : home),
      pickDirectory: async (): Promise<string | null> => '/native/dir',
    }
    const {flows} = makeFlowDeps({uiWorkspace: uw})
    await mountNode(<CreateModal {...baseProps({flows, initialTab: 'import', instanceKey: 77})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await clickEl(queryEl('[data-testid=import-browse]'))
    assert.ok(queryOpt('[data-testid=picker-native-pick]') !== null)
    await clickEl(queryEl('[data-testid=picker-native-pick]'))
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/native/dir')
    await clickEl(queryEl('[data-testid=picker-use]'))
    assert.equal(inputEl('[data-testid=host-path]').value, '/native/dir')
  })

  test('host import via api.importFromHostFolder conflict rename retry and overwrite retry branches', async () => {
    const seen: ApiHostReq[] = []
    const created = collectSpy<string>()
    const closeCounter = countSpy()
    const api = {
      importZipBytes: stubZipBytes,
      importFromHostFolder: async (req: ApiHostReq): Promise<ImportResult> => {
        seen.push(req)
        if (seen.length === 1) throw new Error('conflict host path')
        return {slug: 'host-renamed', version: '1.0.0'}
      },
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', api, onCreated: created.push, onClose: closeCounter.bump})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await typeText(inputEl('[data-testid=host-path]'), '/host/first')
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.ok(queryOpt('[data-testid=import-conflict]') !== null)
    await clickEl(queryEl('[data-testid=import-rename-retry]'))
    assert.deepEqual(seen[1], {path: '/host/first', conflictPolicy: 'rename', overwriteConfirmed: false})
    assert.deepEqual(created.items, ['host-renamed'])
    assert.equal(closeCounter.get(), 1)

    let call2 = 0
    const failApi = {
      importZipBytes: stubZipBytes,
      importFromHostFolder: async (): Promise<ImportResult> => {
        call2 += 1
        throw new ApiError('tm/conflict-path', call2 === 1 ? 'occupied' : 'still occupied')
      },
    }
    await mountNode(<CreateModal {...baseProps({initialTab: 'import', api: failApi, onCreated: noopFn})} />)
    const hosts = queryAll('[data-testid=source-host]')
    await clickEl(hosts.at(-1) ?? document.body)
    const hostInputs = queryAll('[data-testid=host-path]')
    const targetInput = hostInputs.at(-1)
    assert.ok(targetInput instanceof HTMLInputElement)
    await typeText(targetInput, '/host/second')
    await clickEl(queryAll('[data-testid=import-submit]').at(-1) ?? document.body)
    await clickEl(queryAll('[data-testid=import-overwrite-retry]').at(-1) ?? document.body)
    assert.equal(call2, 2)
    assert.equal(queryEl('[data-testid=modal-error]').textContent, 'still occupied')
  })

  test('host import overwrite confirmed policy passes overwriteConfirmed true and missing importer errors', async () => {
    const reqs: ImportHostFolderRequest[] = []
    const onImportHostFolder = async (req: ImportHostFolderRequest): Promise<ImportResult> => {
      reqs.push(req)
      return {slug: 'host-over', version: '1'}
    }
    const mounted = await mountNode(<CreateModal {...baseProps({initialTab: 'import', onImportHostFolder})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await typeText(inputEl('[data-testid=host-path]'), '/overwrite/me')
    await clickEl(queryEl('[data-testid=conflict-overwrite]'))
    await clickEl(queryEl('[data-testid=overwrite-check]'))
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.deepEqual(reqs, [{path: '/overwrite/me', conflictPolicy: 'overwrite', overwriteConfirmed: true}])

    await mounted.update(<CreateModal {...baseProps({initialTab: 'import', instanceKey: 91})} />)
    await clickEl(queryEl('[data-testid=source-host]'))
    await typeText(inputEl('[data-testid=host-path]'), '/no/importer')
    await clickEl(queryEl('[data-testid=import-submit]'))
    assert.equal(queryEl('[data-testid=modal-error]').textContent, t('import.submit'))
  })
})
