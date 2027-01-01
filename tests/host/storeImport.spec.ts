import {mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, dirname, join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {parseZipBundle, type ParsedArchive} from '../../src/host/archive'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson, hashTree, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {parseTeammateMd, serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {TeammateStore} from '../../src/host/store'
import {listVersionKeys, pathsFor, readSnapshotMeta, readSnapshotTree, treeText} from '../../src/host/storeCore'
import {getExportZip, importArchiveBundle, importCapabilityTree, readAssetBytes} from '../../src/host/storeImport'
import {replaceFrontMatterFields} from '../../src/host/yamlDoc'
import type {TeamMateApi} from '../../src/shared/api'
import type {ResourceEntry, TaskInvocation} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const dec = (b: Uint8Array): string => new TextDecoder().decode(b)

const makeMd = (name: string, version: string, title = 'Demo Teammate', summary = 'A demo teammate'): string =>
  serializeTeammateMd({name, title, summary, version, hue: 'celadon', tags: ['demo']}, `# ${title}\n\nInstructions here.\n`)

const pkgTree = (name: string, version = '0.1.0'): CapabilityTree => ({'TEAMMATE.md': enc(makeMd(name, version)), 'prompts/01-role.md': enc('# Role\nBe helpful.\n')})

const makeInv = (id: string, tmSlug: string, tmVersion: string): TaskInvocation => ({
  id,
  tmSlug,
  tmVersion,
  rootSessionId: 'root-session-1',
  childSessionId: null,
  childAgentName: null,
  segment: 1,
  startEventIndex: 0,
  endEventIndex: 10,
  taskSummary: 'Did work',
  startedAt: 1000,
  endedAt: 2000,
  status: 'completed',
  metrics: {durationMs: 1000, inputTokens: 10, outputTokens: 20, cacheReadTokens: 0, turns: 1, toolCalls: 2, llmCalls: 1},
  agentScore: 7,
  agentComment: 'good',
  userScore: null,
  userComment: null,
  updatedAt: 2000,
})

const expectCode = async (fn: () => Promise<unknown>, code: string): Promise<void> => {
  let caught: unknown
  try {
    await fn()
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(StoreError)
  expect((caught as StoreError).code).toBe(code)
}

describe('storeImport', () => {
  const tempDirs: string[] = []
  const stores: TeammateStore[] = []

  const makeStore = async (opts?: {now?: () => number; rand?: () => string}): Promise<TeammateStore> => {
    const base = await mkdtemp(join(tmpdir(), 'tm-si-'))
    tempDirs.push(base)
    const store = new TeammateStore(join(base, 'data'), {now: opts?.now, rand: opts?.rand})
    await store.init()
    stores.push(store)
    return store
  }

  const tempDir = async (tag: string): Promise<string> => {
    const dir = await mkdtemp(join(tmpdir(), `tm-${tag}-`))
    tempDirs.push(dir)
    return dir
  }

  afterEach(async () => {
    for (const s of stores.splice(0)) s.dispose()
    for (const dir of tempDirs.splice(0)) await rm(dir, {recursive: true, force: true})
  })

  test('TeammateStore implements TeamMateApi and delegates folder import/export', async () => {
    const store = await makeStore()
    const apiCheck: TeamMateApi = store
    expect(typeof apiCheck.importFromHostFolder).toBe('function')
    expect(typeof apiCheck.exportToHostFolder).toBe('function')

    const srcDir = await tempDir('host-src')
    const folder = join(srcDir, 'pack')
    await mkdir(join(folder, 'prompts'), {recursive: true})
    await writeFile(join(folder, 'TEAMMATE.md'), makeMd('host-pack', '1.2.0'), 'utf8')
    await writeFile(join(folder, 'prompts', '01-role.md'), 'You are a host pack.\n', 'utf8')

    const r1 = await store.importFromHostFolder({path: folder})
    expect(r1).toEqual({slug: 'host-pack', version: '1.2.0'})
    expect(store.hasActiveTeammate('host-pack')).toBe(true)
    const detail = await store.getMember({slug: 'host-pack'})
    expect(detail.frontMatter.name).toBe('host-pack')
    expect(detail.frontMatter.version).toBe('1.2.0')

    const r2 = await store.importFromHostFolder({path: folder})
    expect(r2.slug).toBe('host-pack-2')
    expect(r2.version).toBe('1.2.0')
    const detail2 = await store.getMember({slug: r2.slug})
    expect(detail2.frontMatter.name).toBe(r2.slug)
    expect(detail2.frontMatter.version).toBe(r2.version)

    await expectCode(() => store.importFromHostFolder({path: folder, conflictPolicy: 'overwrite'}), 'tm/slug-exists')
    await expectCode(() => store.importFromHostFolder({path: folder, conflictPolicy: 'overwrite', overwriteConfirmed: false}), 'tm/slug-exists')
    const r3 = await store.importFromHostFolder({path: folder, conflictPolicy: 'overwrite', overwriteConfirmed: true})
    expect(r3.slug).toBe('host-pack')
    expect(r3.version).not.toBe('1.2.0')
    expect((await store.getMember({slug: 'host-pack'})).frontMatter.version).toBe(r3.version)
    expect(await listVersionKeys(store.getContext(), 'host-pack')).toContain('1.2.0')
  })

  test('importFromHostFolder rejects unsafe or invalid folders and importCapabilityTree validates trees and versions', async () => {
    const store = await makeStore()
    await expectCode(() => store.importFromHostFolder({path: ''}), 'tm/invalid-request')
    await expectCode(() => store.importFromHostFolder({path: join(store.getRootDir(), 'inner')}), 'tm/conflict-path')
    const nonexistentOutside = join(await tempDir('missing-parent'), 'does-not-exist')
    await expectCode(() => store.importFromHostFolder({path: nonexistentOutside}), 'tm/not-found')

    const src = await tempDir('bad-host')
    const filePath = join(src, 'plain.txt')
    await writeFile(filePath, 'hi', 'utf8')
    await expectCode(() => store.importFromHostFolder({path: filePath}), 'tm/invalid-spec')
    const noTm = join(src, 'no-tm')
    await mkdir(noTm, {recursive: true})
    await expectCode(() => store.importFromHostFolder({path: noTm}), 'tm/invalid-spec')

    await expectCode(() => importCapabilityTree(store, {slug: 'Bad Slug', tree: pkgTree('bad-slug'), conflictPolicy: 'rename'}), 'tm/invalid-request')
    await expectCode(() => importCapabilityTree(store, {slug: 'ok-slug', tree: {}, conflictPolicy: 'rename'}), 'tm/invalid-spec')
    await expectCode(() => importCapabilityTree(store, {slug: 'ok-slug', tree: {...pkgTree('ok-slug'), 'evil.bin': enc('x')}, conflictPolicy: 'rename'}), 'tm/invalid-spec')
    await expectCode(() => importCapabilityTree(store, {slug: 'ok-slug', tree: {...pkgTree('ok-slug'), 'resources.yaml': enc('items: [unclosed')}, conflictPolicy: 'rename'}), 'tm/invalid-spec')
    await expectCode(() => importCapabilityTree(store, {slug: 'ok-slug', tree: {...pkgTree('ok-slug'), 'permissions.yaml': enc('tools: [bad')}, conflictPolicy: 'rename'}), 'tm/invalid-spec')
    await expectCode(() => importCapabilityTree(store, {slug: 'ok-slug', tree: pkgTree('ok-slug'), version: 'nope', conflictPolicy: 'rename'}), 'tm/invalid-request')

    const fullTree: CapabilityTree = {...pkgTree('ok-slug'), 'resources.yaml': enc(serializeResourcesYaml([])), 'permissions.yaml': enc(serializePermissionsYaml({allow: ['read_file'], deny: []}))}
    const ok = await importCapabilityTree(store, {slug: 'ok-slug', tree: fullTree, version: '2.0.0', conflictPolicy: 'rename'})
    expect(ok).toEqual({slug: 'ok-slug', version: '2.0.0'})
    expect((await store.getMember({slug: 'ok-slug'})).frontMatter.version).toBe('2.0.0')

    const renamed = await importCapabilityTree(store, {slug: 'ok-slug', tree: fullTree, version: '2.1.0', conflictPolicy: 'rename'})
    expect(renamed).toEqual({slug: 'ok-slug-2', version: '2.1.0'})
    expect((await store.getMember({slug: 'ok-slug-2'})).frontMatter.name).toBe('ok-slug-2')
  })

  test('exportToHostFolder writes package and archive folders, checks conflicts and root containment', async () => {
    const store = await makeStore()
    await store.createQuick({title: 'Export Me', summary: 'Summary'})
    const slug = store.listTeammateSummariesCached().at(0)?.slug ?? ''
    expect(slug).not.toBe('')
    const outRoot = await tempDir('export-out')

    const rPkg = await store.exportToHostFolder({slug, targetDir: outRoot})
    expect(rPkg).toEqual({path: join(outRoot, slug)})
    expect(dec(new Uint8Array(await readFile(join(rPkg.path, 'TEAMMATE.md'))))).toContain(slug)
    const pkgEntries = await readdir(rPkg.path)
    expect(pkgEntries).not.toContain('.tm-archive')

    await expectCode(() => store.exportToHostFolder({slug, targetDir: outRoot}), 'tm/conflict-path')
    await writeFile(join(rPkg.path, 'stale-marker.txt'), 'old', 'utf8')
    const rOver = await store.exportToHostFolder({slug, targetDir: outRoot, mode: 'archive', includeResources: true, overwriteConfirmed: true})
    expect(rOver.path).toBe(rPkg.path)
    expect(await readFile(join(rOver.path, '.tm-archive', 'manifest.json'), 'utf8')).toContain(slug)
    await expect(readFile(join(rOver.path, 'stale-marker.txt'), 'utf8')).rejects.toThrow()

    await expectCode(() => store.exportToHostFolder({slug, targetDir: '   '}), 'tm/invalid-request')
    await expectCode(() => store.exportToHostFolder({slug: 'Bad!', targetDir: outRoot}), 'tm/invalid-request')
    await expectCode(() => store.exportToHostFolder({slug, targetDir: store.getRootDir()}), 'tm/conflict-path')

    const parentFile = join(outRoot, 'blocking-file')
    await writeFile(parentFile, 'x', 'utf8')
    await expect(store.exportToHostFolder({slug, targetDir: join(parentFile, 'sub')})).rejects.toThrow()
    const leftoverStaging = await readdir(join(store.getRootDir(), '.staging'))
    expect(leftoverStaging.filter(n => n.startsWith('export-'))).toEqual([])
  })

  test('getExportZip builds package and archive zips with resources and handles errors', async () => {
    const store = await makeStore()
    const resDir = await tempDir('res')
    const resFile = join(resDir, 'note.txt')
    await writeFile(resFile, 'resource body', 'utf8')
    const resEntry: ResourceEntry = {name: 'notes', kind: 'file', target: resFile, usage: 'notes', mode: 'on-demand', bundled: false}
    const baseTree = pkgTree('zip-member')
    baseTree['resources.yaml'] = enc(serializeResourcesYaml([resEntry]))
    await importCapabilityTree(store, {slug: 'zip-member', tree: baseTree, conflictPolicy: 'rename'})
    const slug = 'zip-member'

    const pkgZip = await getExportZip(store, slug, 'package', false)
    const pkgParsed = await parseZipBundle(pkgZip)
    expect(pkgParsed.slug).toBe(slug)
    expect(pkgParsed.manifestPresent).toBe(false)
    expect(pkgParsed.packageTree['resources.yaml']).toBeDefined()

    await store.saveInvocation(makeInv('inv-exp-1', slug, '0.1.0'))
    const archZip = await getExportZip(store, slug, 'archive', true)
    const archParsed = await parseZipBundle(archZip)
    expect(archParsed.manifestPresent).toBe(true)
    expect(archParsed.versions.length).toBeGreaterThanOrEqual(1)
    expect(archParsed.invocations).toHaveLength(1)
    expect(Object.keys(archParsed.packageTree).some(k => k.startsWith('resources/notes/'))).toBe(true)

    await expectCode(() => getExportZip(store, 'Bad Slug', 'package', false), 'tm/invalid-request')
    await expectCode(() => getExportZip(store, 'missing-slug', 'package', false), 'tm/not-found')
  })

  test('importArchiveBundle restores versions, remaps invocations preserving versionDir === front.version === tmVersion, and handles conflicts', async () => {
    const srcStore = await makeStore({now: () => 1111})
    await srcStore.createQuick({title: 'Archive Source', summary: 'Sum'})
    const slug = srcStore.listTeammateSummariesCached().at(0)?.slug ?? ''
    const srcTree = await srcStore.getActiveTree(slug)
    srcTree['prompts/02-extra.md'] = enc('# Extra\nMore rules.\n')
    await syncWorkingDir(join(srcStore.getRootDir(), 'teammates', slug), srcTree)
    await srcStore.rollbackVersion({tmSlug: slug, version: '0.1.0', note: 'second version'})
    await srcStore.saveInvocation(makeInv('inv-a', slug, '0.1.0'))
    await srcStore.saveInvocation(makeInv('inv-b', slug, '0.2.0'))

    const zipBytes = await getExportZip(srcStore, slug, 'archive', false)
    const parsed = await parseZipBundle(zipBytes)
    expect(parsed.versions.length).toBeGreaterThanOrEqual(2)

    const dstStore = await makeStore()
    const r1 = await importArchiveBundle(dstStore, parsed, {now: () => 7777})
    expect(r1.slug).toBe(slug)
    expect(r1.version).toBe('0.2.0')
    const ctx1 = dstStore.getContext()
    const invs1 = await dstStore.listInvocationsFromDisk({tmSlug: slug})
    expect(invs1).toHaveLength(2)
    for (const inv of invs1) {
      expect(inv.tmSlug).toBe(slug)
      const snapTree = await readSnapshotTree(ctx1, slug, inv.tmVersion)
      expect(snapTree).not.toBeNull()
      const front = parseTeammateMd(treeText(snapTree ?? {}, 'TEAMMATE.md') ?? '').front
      expect(front.version).toBe(inv.tmVersion)
      expect(basename(dirname(dstStore.getVersionTreeDir(slug, inv.tmVersion)))).toBe(inv.tmVersion)
      expect(front.name).toBe(slug)
    }
    const v1Tree = await readSnapshotTree(ctx1, slug, '0.1.0')
    expect(treeText(v1Tree ?? {}, 'prompts/02-extra.md')).toBeNull()

    const rRename = await importArchiveBundle(dstStore, parsed)
    expect(rRename.slug).toBe(`${slug}-2`)
    const renamedInvs = await dstStore.listInvocationsFromDisk({tmSlug: rRename.slug})
    expect(renamedInvs).toHaveLength(2)
    for (const inv of renamedInvs) expect(inv.tmSlug).toBe(rRename.slug)

    await expectCode(() => importArchiveBundle(dstStore, parsed, {conflictPolicy: 'overwrite'}), 'tm/slug-exists')
    await expectCode(() => importArchiveBundle(dstStore, parsed, {conflictPolicy: 'overwrite', overwriteConfirmed: false}), 'tm/slug-exists')

    const rOver = await importArchiveBundle(dstStore, parsed, {conflictPolicy: 'overwrite', overwriteConfirmed: true, now: () => 9999})
    expect(rOver.slug).toBe(slug)
    const allInvs = await dstStore.listInvocationsFromDisk({tmSlug: slug})
    expect(allInvs).toHaveLength(4)
    expect(new Set(allInvs.map(i => i.id)).size).toBe(4)
    const keysAfterOver = await listVersionKeys(ctx1, slug)
    expect(keysAfterOver).toContain('0.1.0')
    expect(keysAfterOver.length).toBe(2)
    const v1Meta = await readSnapshotMeta(ctx1, slug, '0.1.0')
    expect(v1Meta.version).toBe('0.1.0')
  })

  test('importArchiveBundle restores to brand-new slug with colliding snapshot labels and duplicate/unsafe invocation ids', async () => {
    const store = await makeStore({rand: () => 'fixedrand'})
    const base = pkgTree('arc-fresh', '1.0.0')
    const customInv = makeInv('dup-id', 'arc-fresh', '0.5.0')
    const unsafeInv = makeInv('../bad id', 'arc-fresh', '0.1.0')
    const parsed: ParsedArchive = {
      slug: 'arc-fresh',
      rootPrefix: 'arc-fresh/',
      packageTree: base,
      manifestPresent: true,
      versions: [
        {version: '0.2.0', tree: {'prompts/only-extra.md': enc('partial tree without TM.md')}, meta: {}},
        {version: '0.1.0', tree: {'TEAMMATE.md': enc(makeMd('arc-fresh', '0.1.0'))}, meta: {note: 'v1', origin: 'train', createdAt: 123}},
        {version: 'not-semver-label', tree: {}, meta: {note: 5}},
      ],
      versionMetas: [],
      invocations: [customInv, {...customInv}, unsafeInv, makeInv('other-ver', 'arc-fresh', '9.9.9')],
    }
    const res = await importArchiveBundle(store, parsed, {now: () => 4242})
    expect(res.slug).toBe('arc-fresh')
    const ctx = store.getContext()
    const keys = await listVersionKeys(ctx, res.slug)
    expect(keys.length).toBe(3)
    for (const k of keys) {
      const t = await readSnapshotTree(ctx, res.slug, k)
      const front = parseTeammateMd(treeText(t ?? {}, 'TEAMMATE.md') ?? '').front
      expect(front.version).toBe(k)
    }
    const invs = await store.listInvocationsFromDisk({tmSlug: res.slug})
    expect(invs).toHaveLength(4)
    expect(new Set(invs.map(i => i.id)).size).toBe(4)
    for (const inv of invs) {
      const t = await readSnapshotTree(ctx, res.slug, inv.tmVersion)
      expect(t).not.toBeNull()
      expect(parseTeammateMd(treeText(t ?? {}, 'TEAMMATE.md') ?? '').front.version).toBe(inv.tmVersion)
      expect(inv.updatedAt).toBe(4242)
    }
    const metas = await Promise.all(keys.map(k => readSnapshotMeta(ctx, res.slug, k)))
    expect(metas.some(m => m.createdAt === 4242 && m.origin === 'archive')).toBe(true)
    expect(metas.some(m => m.note === 'v1' && m.createdAt === 123)).toBe(true)

    const r2 = await importArchiveBundle(store, parsed, {conflictPolicy: 'rename'})
    expect(r2.slug).toBe('arc-fresh-2')
    expect((await store.listInvocationsFromDisk({tmSlug: r2.slug})).length).toBe(4)
  })

  test('importArchiveBundle fallback branches: skip restore, missing manifest, empty versions, missing package TEAMMATE.md', async () => {
    const store = await makeStore()
    const base = pkgTree('arc-opts', '1.0.0')
    const mkParsed = (over: Partial<ParsedArchive>): ParsedArchive => ({
      slug: 'arc-opts',
      rootPrefix: '',
      packageTree: base,
      manifestPresent: true,
      versions: [{version: '0.9.0', tree: {'TEAMMATE.md': enc(makeMd('arc-opts', '0.9.0'))}, meta: {}}],
      versionMetas: [],
      invocations: [makeInv('inv-skip', 'arc-opts', '0.9.0')],
      ...over,
    })

    const skipRes = await importArchiveBundle(store, mkParsed({}), {restoreArchive: false, overwriteConfirmed: true})
    expect(skipRes).toEqual({slug: 'arc-opts', version: '1.0.0'})
    expect((await store.listInvocationsFromDisk({tmSlug: 'arc-opts'})).length).toBe(0)

    const noManifest = await importArchiveBundle(store, mkParsed({slug: 'arc-no-man', packageTree: pkgTree('arc-no-man', '0.3.0'), manifestPresent: false}))
    expect(noManifest).toEqual({slug: 'arc-no-man', version: '0.3.0'})

    const emptyVersions = await importArchiveBundle(store, mkParsed({slug: 'arc-empty-v', packageTree: pkgTree('arc-empty-v', '0.4.0'), versions: []}), {})
    expect(emptyVersions).toEqual({slug: 'arc-empty-v', version: '0.4.0'})
    expect(await listVersionKeys(store.getContext(), 'arc-empty-v')).toEqual(['0.4.0'])

    await expectCode(() => importArchiveBundle(store, mkParsed({packageTree: {}})), 'tm/invalid-spec')
  })

  test('readAssetBytes serves all image MIME types from working dir and snapshots and enforces containment', async () => {
    const store = await makeStore()
    const tree = pkgTree('asset-tm')
    tree['avatar.svg'] = enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    tree['resources/pic.png'] = new Uint8Array([1, 2, 3])
    tree['resources/pic.jpg'] = new Uint8Array([4, 5])
    tree['resources/pic.jpeg'] = new Uint8Array([6])
    tree['resources/pic.webp'] = new Uint8Array([7, 8])
    tree['resources/pic.gif'] = new Uint8Array([9])
    await importCapabilityTree(store, {slug: 'asset-tm', tree, conflictPolicy: 'rename'})

    const cases: Array<[string, string]> = [
      ['avatar.svg', 'image/svg+xml'],
      ['resources/pic.png', 'image/png'],
      ['resources/pic.jpg', 'image/jpeg'],
      ['resources/pic.jpeg', 'image/jpeg'],
      ['resources/pic.webp', 'image/webp'],
      ['resources/pic.gif', 'image/gif'],
    ]
    for (const [rel, mime] of cases) {
      const working = await readAssetBytes(store, 'asset-tm', rel)
      expect(working?.mime).toBe(mime)
      expect(working?.data.byteLength).toBeGreaterThan(0)
      const snap = await readAssetBytes(store, 'asset-tm', rel, '0.1.0')
      expect(snap?.mime).toBe(mime)
      expect(snap?.data).toEqual(working?.data)
    }

    await expectCode(() => readAssetBytes(store, '../bad', 'avatar.svg'), 'tm/invalid-request')
    await expectCode(() => readAssetBytes(store, 'asset-tm', '../outside.png'), 'tm/invalid-request')
    await expectCode(() => readAssetBytes(store, 'asset-tm', '/abs.png'), 'tm/invalid-request')
    await expectCode(() => readAssetBytes(store, 'asset-tm', 'TEAMMATE.md'), 'tm/invalid-request')
    await expectCode(() => readAssetBytes(store, 'asset-tm', 'noextfile'), 'tm/invalid-request')
    await expectCode(() => readAssetBytes(store, 'asset-tm', 'avatar.svg', 'bad-version'), 'tm/invalid-request')

    expect(await readAssetBytes(store, 'asset-tm', 'resources/missing.png')).toBeNull()
    expect(await readAssetBytes(store, 'asset-tm', 'avatar.svg', '9.9.9')).toBeNull()
    const teamDir = join(store.getRootDir(), 'teammates', 'asset-tm')
    await mkdir(join(teamDir, 'resources', 'folder.png'), {recursive: true})
    expect(await readAssetBytes(store, 'asset-tm', 'resources/folder.png')).toBeNull()

    const secretPath = join(store.getRootDir(), 'secret-outside.png')
    await writeFile(secretPath, 'secret', 'utf8')
    await symlink(secretPath, join(teamDir, 'resources', 'link.png'), 'file')
    await expectCode(() => readAssetBytes(store, 'asset-tm', 'resources/link.png'), 'tm/invalid-request')
  })
})

test('archive merge reuses exact-hash label, falls back to tree hash when meta treeHash absent, keeps higher active version and remaps conflicts above max with originalVersion', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tm-imp-merge-'))
  const store = new TeammateStore(root)
  await store.init()
  try {
    const ctx = store.getContext()
    const p = pathsFor(ctx)
    const q = await store.createQuick({title: 'Merge Floor TM', summary: 'demo'})
    const slug = q.slug
    const snapTree01 = await readSnapshotTree(ctx, slug, '0.1.0')
    if (snapTree01 === null) throw new Error('expected 0.1.0 tree')
    const treeV2: CapabilityTree = {...snapTree01, 'TEAMMATE.md': enc(makeMd(slug, '2.0.0'))}
    await writeSnapshotDir(p.versionDir(slug, '2.0.0'), treeV2, {version: '2.0.0', createdAt: 2, note: 'v2', origin: 'publish'})
    const alignedTm = replaceFrontMatterFields(treeText(snapTree01, 'TEAMMATE.md') ?? '', {name: slug, version: '0.1.0'}, [])
    const alignedTree01: CapabilityTree = {...snapTree01, 'TEAMMATE.md': enc(alignedTm)}
    await writeFile(join(p.versionTreeDir(slug, '0.1.0'), 'TEAMMATE.md'), alignedTm, 'utf8')
    await atomicWriteJson(p.versionMetaFile(slug, '0.1.0'), {version: '0.1.0', createdAt: 1, note: '', origin: 'publish', treeHash: hashTree(alignedTree01)})

    const parsedA: ParsedArchive = {
      slug,
      rootPrefix: `${slug}/`,
      packageTree: alignedTree01,
      manifestPresent: true,
      versions: [{version: '0.1.0', tree: alignedTree01, meta: {}}],
      versionMetas: [],
      invocations: [],
    }
    const rA = await importArchiveBundle(store, parsedA, {conflictPolicy: 'overwrite', overwriteConfirmed: true})
    expect(rA.version).toBe('2.0.0')
    const keysAfterA = await listVersionKeys(ctx, slug)
    expect(keysAfterA).toContain('0.1.0')
    expect(keysAfterA).toContain('2.0.0')

    const changedTree: CapabilityTree = {...alignedTree01, 'prompts/10-extra.md': enc('# Extra rule\n')}
    const parsedB: ParsedArchive = {...parsedA, versions: [{version: '0.1.0', tree: changedTree, meta: {}}]}
    const rB = await importArchiveBundle(store, parsedB, {conflictPolicy: 'overwrite', overwriteConfirmed: true})
    expect(rB.version).not.toBe('0.1.0')
    const metaB = await readSnapshotMeta(ctx, slug, rB.version)
    expect(metaB.originalVersion).toBe('0.1.0')
    const treeB = await readSnapshotTree(ctx, slug, rB.version)
    expect(parseTeammateMd(treeText(treeB ?? {}, 'TEAMMATE.md') ?? '').front.version).toBe(rB.version)
  } finally {
    store.dispose()
    await rm(root, {recursive: true, force: true})
  }
})
