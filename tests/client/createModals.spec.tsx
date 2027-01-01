// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act} from 'react'
import {afterEach, describe, test} from 'vitest'
import {ApiError} from '../../src/client/api'
import {
  buildQuickRequest,
  canSubmitImport,
  filesArray,
  importReady,
  isConflictError,
  readFolderEntries,
  readZipFileBytes,
  requireSelectedFile,
  resolveHostImporter,
  resolveListDirectory,
  resolveNativePicker,
  resolveQuickCreator,
  resolveZipImporter,
} from '../../src/client/components/CreateModals'
import {errorTextOf, HostFolderPicker, loadInitialDirectory, pickerParentTarget} from '../../src/client/components/HostFolderPicker'
import type {DirectoryListingLike, UiWorkspaceClientFace} from '../../src/client/services'
import {
  buttonEl,
  cleanups,
  clickEl,
  clearDialogNodes,
  collectSpy,
  deferred,
  fakeStore,
  flush,
  listingOf,
  makeFile,
  mountNode,
  noopFn,
  pathSel,
  queryAll,
  queryEl,
  queryOpt,
  t,
  zipFileLike,
} from './createModalFixtures'

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
  clearDialogNodes()
})

const rootLister = async (): Promise<DirectoryListingLike> => listingOf('/', '/', [])

describe('pure helpers', () => {
  test('errorTextOf handles Error instances and non-Error rejections', () => {
    assert.equal(errorTextOf(new Error('boom'), 'fallback'), 'boom')
    assert.equal(errorTextOf('plain', 'fallback'), 'fallback')
    assert.equal(errorTextOf(null, 'fallback'), 'fallback')
  })

  test('loadInitialDirectory calls listDirectory with optional path', async () => {
    const seen: Array<string | undefined> = []
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      seen.push(path)
      return listingOf(path ?? '/home/me', '/home/me', [])
    }
    const explicit = await loadInitialDirectory(lister, '/home/me/work')
    assert.equal(explicit.path, '/home/me/work')
    const home = await loadInitialDirectory(lister)
    assert.equal(home.path, '/home/me')
    assert.deepEqual(seen, ['/home/me/work', undefined])
  })

  test('pickerParentTarget resolves second-to-last crumb or home fallback', () => {
    const emptyCrumbs = {path: '/x', home: '/home', crumbs: [], entries: []}
    assert.equal(pickerParentTarget(emptyCrumbs), '/home')
    const root = listingOf('/', '/home', [])
    assert.equal(pickerParentTarget(root), root.home)
    const one = {path: '/a', home: '/home', crumbs: [{name: 'a', path: '/a'}], entries: []}
    assert.equal(pickerParentTarget(one), '/home')
    const two = {
      path: '/a/b',
      home: '/home',
      crumbs: [
        {name: 'a', path: '/a'},
        {name: 'b', path: '/a/b'},
      ],
      entries: [],
    }
    assert.equal(pickerParentTarget(two), '/a')
    const nested = listingOf('/a/b/c', '/home', [])
    assert.equal(pickerParentTarget(nested), '/a/b')
  })

  test('filesArray handles null, undefined, arrays and FileList', () => {
    assert.deepEqual(filesArray(null), [])
    assert.deepEqual(filesArray(undefined), [])
    const f = makeFile('a.zip', 'zip')
    assert.deepEqual(filesArray([f]), [f])
    const input = document.createElement('input')
    input.type = 'file'
    const arrayLike: ArrayLike<File> = {0: f, length: 1}
    assert.deepEqual(filesArray(arrayLike), [f])
    Object.defineProperty(input, 'files', {configurable: true, value: arrayLike})
    assert.deepEqual(filesArray(input.files), [f])
  })

  test('requireSelectedFile returns file or throws with message', () => {
    const f = makeFile('b.zip', 'data')
    assert.equal(requireSelectedFile(f, 'missing'), f)
    assert.throws(() => requireSelectedFile(null, 'missing file'), /missing file/)
  })

  test('readFolderEntries maps relative paths and file bytes', async () => {
    assert.deepEqual(await readFolderEntries([]), [])
    const entries = await readFolderEntries([zipFileLike('a.md', 'alpha', 'pkg/a.md'), zipFileLike('b.md', 'beta', ''), zipFileLike('c.md', 'gamma')])
    assert.deepEqual(
      entries.map(e => e.relativePath),
      ['pkg/a.md', 'b.md', 'c.md'],
    )
    assert.equal(new TextDecoder().decode(entries[0]?.data), 'alpha')
    assert.equal(new TextDecoder().decode(entries[2]?.data), 'gamma')
  })

  test('readZipFileBytes enforces maxBytes cap', async () => {
    const small = await readZipFileBytes(zipFileLike('s.zip', 'abc'), 3)
    assert.equal(small.byteLength, 3)
    await assert.rejects(readZipFileBytes(zipFileLike('l.zip', 'abcd'), 3), /Zip archive exceeds size limit/)
  })

  test('importReady and canSubmitImport enforce conflict policy gates', () => {
    assert.equal(importReady('rename', false, false), false)
    assert.equal(importReady('overwrite', true, false), false)
    assert.equal(importReady('rename', false, true), true)
    assert.equal(importReady('rename', true, true), true)
    assert.equal(importReady('overwrite', true, true), true)
    assert.equal(importReady('overwrite', false, true), false)
    assert.equal(canSubmitImport('overwrite', true, true), true)
    assert.equal(canSubmitImport('overwrite', false, true), false)
    assert.equal(canSubmitImport('rename', false, true), true)
  })

  test('isConflictError detects ApiError codes and conflict messages only', () => {
    assert.equal(isConflictError('text'), false)
    assert.equal(isConflictError(new ApiError('tm/conflict-path', 'exists')), true)
    assert.equal(isConflictError(new ApiError('tm/other', 'Conflict detected')), true)
    assert.equal(isConflictError(new ApiError('tm/other', 'denied')), false)
    assert.equal(isConflictError(new Error('name conflict at target')), true)
    assert.equal(isConflictError(new Error('disk full')), false)
  })

  test('resolveListDirectory picks prop lister, uiWorkspace fallback or undefined', async () => {
    const l1 = async (path?: string): Promise<DirectoryListingLike> => listingOf(path ?? '/p', '/h', [])
    const l2 = async (path?: string): Promise<DirectoryListingLike> => listingOf(path ?? '/u', '/h', [])
    const uw: UiWorkspaceClientFace = {openSession: noopFn, listDirectory: l2}
    const first = resolveListDirectory(l1, uw)
    assert.equal(first, l1)
    const second = resolveListDirectory(undefined, uw)
    assert.ok(second !== undefined)
    assert.equal((await second('/custom')).path, '/custom')
    assert.equal((await second()).path, '/u')
    assert.equal(resolveListDirectory(undefined, undefined), undefined)
  })

  test('resolveNativePicker handles absent workspace, absent method and native pick', async () => {
    assert.equal(resolveNativePicker(undefined), undefined)
    const noPick = resolveNativePicker({openSession: noopFn, listDirectory: rootLister})
    assert.ok(noPick !== undefined)
    assert.equal(await noPick(), null)
    const withPick = resolveNativePicker({openSession: noopFn, listDirectory: rootLister, pickDirectory: () => Promise.resolve('/picked')})
    assert.ok(withPick !== undefined)
    assert.equal(await withPick(), '/picked')
  })

  test('buildQuickRequest trims and falls back summary and optional fields', () => {
    const bare = buildQuickRequest({title: '  Bot  ', summary: '   ', hue: 'mist', model: '  ', reasoningEffort: ''})
    assert.deepEqual(bare, {title: 'Bot', summary: 'Bot', hue: 'mist'})
    const full = buildQuickRequest({title: 'Bot', summary: '  Summary ', hue: 'celadon', model: ' deepseek-chat ', reasoningEffort: 'high'})
    assert.deepEqual(full, {title: 'Bot', summary: 'Summary', hue: 'celadon', model: 'deepseek-chat', reasoningEffort: 'high'})
    const effortOnly = buildQuickRequest({title: 'Bot', summary: 'S', hue: 'iris', model: '', reasoningEffort: 'low'})
    assert.deepEqual(effortOnly, {title: 'Bot', summary: 'S', hue: 'iris', reasoningEffort: 'low'})
  })

  test('resolveQuickCreator supports callback, store, api or null', async () => {
    const cb = async (req: {title: string; summary: string}): Promise<{slug: string; version: string}> => ({slug: `cb-${req.title}`, version: '1'})
    const viaCb = resolveQuickCreator({onCreateQuick: cb})
    assert.ok(viaCb !== null)
    assert.equal((await viaCb({title: 'a', summary: 'a'})).slug, 'cb-a')
    const st = fakeStore(async () => ({slug: 'store-slug', version: '2'}))
    const viaStore = resolveQuickCreator({store: st})
    assert.ok(viaStore !== null)
    assert.equal((await viaStore({title: 'b', summary: 'b'})).slug, 'store-slug')
    const api = {
      importZipBytes: async () => ({slug: 'z', version: '1'}),
      importFromHostFolder: async () => ({slug: 'h', version: '1'}),
      createQuick: async (req: {title: string}) => ({slug: `api-${req.title}`, version: '1'}),
    }
    const viaApi = resolveQuickCreator({api})
    assert.ok(viaApi !== null)
    assert.equal((await viaApi({title: 'c', summary: 'c'})).slug, 'api-c')
    assert.equal(resolveQuickCreator({}), null)
  })

  test('resolveZipImporter and resolveHostImporter pick callbacks, api or null', async () => {
    const onZip = async (bytes: Uint8Array): Promise<{slug: string; version: string}> => ({slug: `z-${bytes.byteLength}`, version: '1'})
    const zipCb = resolveZipImporter({onImportZip: onZip})
    assert.ok(zipCb !== null)
    assert.equal((await zipCb(new Uint8Array(4), {conflictPolicy: 'rename', overwriteConfirmed: false})).slug, 'z-4')
    const api = {
      importZipBytes: async (bytes: Uint8Array, opts?: {conflictPolicy?: 'rename' | 'overwrite'}) => ({slug: `api-${bytes.byteLength}-${opts?.conflictPolicy ?? 'none'}`, version: '1'}),
      importFromHostFolder: async (req: {path: string}) => ({slug: `host-${req.path}`, version: '1'}),
    }
    const zipApi = resolveZipImporter({api})
    assert.ok(zipApi !== null)
    assert.equal((await zipApi(new Uint8Array(7), {conflictPolicy: 'overwrite', overwriteConfirmed: true})).slug, 'api-7-overwrite')
    assert.equal(resolveZipImporter({}), null)
    const onHost = async (req: {path: string}): Promise<{slug: string; version: string}> => ({slug: `cb-${req.path}`, version: '1'})
    const hostCb = resolveHostImporter({onImportHostFolder: onHost})
    assert.ok(hostCb !== null)
    assert.equal((await hostCb({path: '/x', conflictPolicy: 'rename', overwriteConfirmed: false})).slug, 'cb-/x')
    const hostApi = resolveHostImporter({api})
    assert.ok(hostApi !== null)
    assert.equal((await hostApi({path: '/dir', conflictPolicy: 'rename', overwriteConfirmed: false})).slug, 'host-/dir')
    assert.equal(resolveHostImporter({}), null)
  })
})

describe('HostFolderPicker', () => {
  test('renders path, crumbs and non-hidden entries and emits onSelect', async () => {
    const initial = listingOf('/home/me/work', '/home/me', ['docs', 'src'], ['.hidden'])
    const selected = collectSpy<string>()
    const lister = async (): Promise<DirectoryListingLike> => initial
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={initial} initialPath="/home/me/work" t={t} onSelect={selected.push} />)
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/home/me/work')
    assert.ok(queryAll('[data-testid=picker-crumb]').length >= 3)
    const rows = queryAll('[data-testid=picker-entry]')
    assert.deepEqual(
      rows.map(r => r.getAttribute('data-path')),
      ['/home/me/work/docs', '/home/me/work/src'],
    )
    assert.equal(queryOpt(pathSel('/home/me/work/.hidden')), null)
    assert.equal(queryEl('[data-testid=host-folder-picker]').getAttribute('data-initial-path'), '/home/me/work')
    assert.equal(queryOpt('[data-testid=picker-native-pick]'), null)
    await clickEl(queryEl('[data-testid=picker-use]'))
    assert.deepEqual(selected.items, ['/home/me/work'])
  })

  test('drills into directories and breadcrumbs with busy state', async () => {
    const initial = listingOf('/root', '/root', ['child'], [])
    const child = listingOf('/root/child', '/root', ['leaf'], [])
    const gate = deferred<DirectoryListingLike>()
    const calls: Array<string | undefined> = []
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      calls.push(path)
      if (path === '/root/child') return gate.promise
      return initial
    }
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={initial} t={t} onSelect={noopFn} />)
    await act(async () => {
      const first = queryAll('[data-testid=picker-entry]')[0]
      assert.ok(first !== undefined)
      first.click()
      await Promise.resolve()
    })
    assert.ok(queryOpt('[data-testid=picker-busy]') !== null)
    assert.ok(buttonEl('[data-testid=picker-use]').disabled)
    await act(async () => {
      gate.resolve(child)
    })
    await flush()
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/root/child')
    assert.equal(queryOpt('[data-testid=picker-busy]'), null)
    const crumbs = queryAll('[data-testid=picker-crumb]')
    await clickEl(crumbs[0] ?? document.body)
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/root')
    assert.deepEqual(calls, ['/root/child', '/root'])
  })

  test('shows load error on rejection and recovers on next success', async () => {
    const initial = listingOf('/root', '/root', ['bad', 'worse', 'ok'], [])
    const okListing = listingOf('/root/ok', '/root', [], [])
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      if (path === '/root/bad') throw new Error('permission denied')
      if (path === '/root/worse') throw 'string failure'
      return okListing
    }
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={initial} t={t} onSelect={noopFn} />)
    await clickEl(queryEl(pathSel('/root/bad')))
    assert.equal(queryEl('[data-testid=picker-error]').textContent, 'permission denied')
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/root')
    await clickEl(queryEl(pathSel('/root/worse')))
    assert.equal(queryEl('[data-testid=picker-error]').textContent, t('import.browseHost'))
    await clickEl(queryEl(pathSel('/root/ok')))
    assert.equal(queryOpt('[data-testid=picker-error]'), null)
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/root/ok')
  })

  test('up button navigates to parent target at nested and root paths', async () => {
    const nested = listingOf('/a/b/c', '/home', [], [])
    const calls: Array<string | undefined> = []
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      calls.push(path)
      return listingOf(path ?? '/home', '/home', [])
    }
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={nested} t={t} onSelect={noopFn} />)
    await clickEl(queryEl('[data-testid=picker-up]'))
    assert.deepEqual(calls, ['/a/b'])
    const rootOnly = listingOf('/', '/home', [])
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={rootOnly} t={t} onSelect={noopFn} />)
    const ups = queryAll('[data-testid=picker-up]')
    await clickEl(ups[ups.length - 1] ?? document.body)
    assert.deepEqual(calls, ['/a/b', '/home'])
  })

  test('shows empty message when all entries are hidden', async () => {
    const hiddenOnly = listingOf('/dir', '/home', [], ['.git'])
    await mountNode(<HostFolderPicker listDirectory={async () => hiddenOnly} initialListing={hiddenOnly} t={t} onSelect={noopFn} />)
    assert.ok(queryOpt('[data-testid=picker-empty]') !== null)
  })

  test('pickDirectory native button loads picked folder, ignores null and shows errors', async () => {
    const initial = listingOf('/start', '/home', [], [])
    const picked = listingOf('/picked/dir', '/home', ['sub'], [])
    const seen: Array<string | undefined> = []
    let mode: 'ok' | 'null' | 'err' | 'raw' = 'ok'
    const lister = async (path?: string): Promise<DirectoryListingLike> => {
      seen.push(path)
      return picked
    }
    const pick = async (): Promise<string | null> => {
      if (mode === 'null') return null
      if (mode === 'err') throw new Error('native picker failed')
      if (mode === 'raw') throw 42
      return '/picked/dir'
    }
    await mountNode(<HostFolderPicker listDirectory={lister} initialListing={initial} t={t} onSelect={noopFn} pickDirectory={pick} />)
    await clickEl(queryEl('[data-testid=picker-native-pick]'))
    assert.deepEqual(seen, ['/picked/dir'])
    assert.equal(queryEl('[data-testid=picker-current-path]').textContent, '/picked/dir')
    mode = 'null'
    await clickEl(queryEl('[data-testid=picker-native-pick]'))
    assert.deepEqual(seen, ['/picked/dir'])
    mode = 'err'
    await clickEl(queryEl('[data-testid=picker-native-pick]'))
    assert.equal(queryEl('[data-testid=picker-error]').textContent, 'native picker failed')
    mode = 'raw'
    await clickEl(queryEl('[data-testid=picker-native-pick]'))
    assert.equal(queryEl('[data-testid=picker-error]').textContent, t('import.browseHost'))
  })
})
