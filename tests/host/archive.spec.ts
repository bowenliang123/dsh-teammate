import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {mkdir, mkdtemp, open, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {unzipSync, zipSync} from 'fflate'
import {afterEach, describe, test} from 'vitest'
import {buildExportZip, extractBundleToFolder, parseZipBundle, readHostFolderBundle, type ExportBundleInput, type ParsedArchive, type VersionArchiveEntry} from '../../src/host/archive'
import {StoreError} from '../../src/host/errors'
import type {CapabilityTree} from '../../src/host/fsTree'
import {parseResourcesYaml, serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {LIMITS} from '../../src/shared/constants'
import type {ResourceEntry, TaskInvocation} from '../../src/shared/types'

const enc = new TextEncoder()
const dec = new TextDecoder()
const bytes = (s: string): Uint8Array => enc.encode(s)
const text = (b: Uint8Array | undefined): string => (b === undefined ? '' : dec.decode(b))
const dv = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength)

const tempDirs: string[] = []

const makeTempDir = async (): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-t6-archive-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) await rm(dir, {recursive: true, force: true})
  }
})

const expectCode = async (p: Promise<unknown>, code: string): Promise<void> => {
  try {
    await p
  } catch (err) {
    assert.ok(err instanceof StoreError, `Expected StoreError, got ${err instanceof Error ? err.message : 'non-error throw'}`)
    assert.equal(err.code, code)
    return
  }
  assert.fail(`Expected StoreError with code ${code}`)
}

const expectZipError = async (entries: Parameters<typeof zipSync>[0], code = 'tm/invalid-spec'): Promise<void> => {
  await expectCode(parseZipBundle(zipSync(entries)), code)
}

const makeMd = (name = 'demo-tm', version = '1.2.3'): string => serializeTeammateMd({name, title: 'Demo TM', summary: 'Demo summary', version, hue: 'mist', tags: ['dev']}, '\n# Resume\nBody text.\n')

const validSkillMd = (name = 'code-review'): string => `---\nname: ${name}\ndescription: Review code carefully\n---\n\nBody of skill.\n`

const sampleResources = (): ResourceEntry[] => [{name: 'web-ref', kind: 'url', target: 'https://example.com/spec', usage: 'External reference', mode: 'on-demand', bundled: false}]

const samplePackageTree = (name = 'demo-tm', version = '1.2.3', resources: ResourceEntry[] = sampleResources()): CapabilityTree => {
  const tree: CapabilityTree = {
    'TEAMMATE.md': bytes(makeMd(name, version)),
    'prompts/01-role.md': bytes('# Role\nBe precise.\n'),
    'context/notes.md': bytes('Some context notes\n'),
    'skills/code-review/SKILL.md': bytes(validSkillMd('code-review')),
    'skills/code-review/ref.txt': bytes('reference attachment'),
    'permissions.yaml': bytes(serializePermissionsYaml({allow: ['web_fetch'], deny: ['bash']})),
    'avatar.svg': bytes('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6"/></svg>'),
  }
  if (resources.length > 0) tree['resources.yaml'] = bytes(serializeResourcesYaml(resources))
  return tree
}

const assertTreesEqual = (a: CapabilityTree, b: CapabilityTree): void => {
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort())
  for (const k of Object.keys(a)) assert.deepEqual(a[k], b[k])
}

const makeInvocation = (id: string, version: string): TaskInvocation => ({
  id,
  tmSlug: 'demo-tm',
  tmVersion: version,
  rootSessionId: `root-${id}`,
  childSessionId: `child-${id}`,
  childAgentName: 'worker',
  segment: 1,
  startEventIndex: 0,
  endEventIndex: 12,
  taskSummary: 'Do a task',
  startedAt: 1700000000000,
  endedAt: 1700000005000,
  status: 'completed',
  metrics: {durationMs: 5000, cacheReadTokens: 0, inputTokens: 100, outputTokens: 50, turns: 2, toolCalls: 3, llmCalls: 2},
  agentScore: 8,
  agentComment: 'good',
  userScore: 9,
  userComment: 'nice',
  updatedAt: 1700000006000,
})

const makeBundleInput = (overrides: Partial<ExportBundleInput> = {}): ExportBundleInput => ({
  slug: 'demo-tm',
  mode: 'package',
  includeResources: false,
  packageTree: samplePackageTree(),
  resources: sampleResources(),
  versions: [],
  invocations: [],
  ...overrides,
})

const makeSparseFile = async (filePath: string, size: number): Promise<void> => {
  await mkdir(dirname(filePath), {recursive: true})
  const fh = await open(filePath, 'w')
  try {
    await fh.truncate(size)
  } finally {
    await fh.close()
  }
}

const findEocd = (zip: Uint8Array): number => {
  const d = dv(zip)
  for (let i = zip.length - 22; i >= 0; i -= 1) {
    if (d.getUint32(i, true) === 0x06054b50) return i
  }
  throw new Error('EOCD not found')
}

const cdirPositions = (zip: Uint8Array, limit?: number): number[] => {
  const d = dv(zip)
  const e = findEocd(zip)
  const count = limit ?? d.getUint16(e + 10, true)
  let p = d.getUint32(e + 16, true)
  const out: number[] = []
  for (let i = 0; i < count; i += 1) {
    out.push(p)
    p += 46 + d.getUint16(p + 28, true) + d.getUint16(p + 30, true) + d.getUint16(p + 32, true)
  }
  return out
}

describe('buildExportZip package mode', () => {
  test('builds clean <slug>/ package entries without archive metadata or resource copies by default', async () => {
    const dir = await makeTempDir()
    const localFile = join(dir, 'notes.md')
    await writeFile(localFile, 'local notes')
    const resources: ResourceEntry[] = [{name: 'local-notes', kind: 'file', target: localFile, usage: 'Read notes', mode: 'on-demand', bundled: false}, ...sampleResources()]
    const packageTree = samplePackageTree('demo-tm', '1.2.3', resources)
    packageTree['resources/pre.md'] = bytes('already bundled')
    const beforeResources = structuredClone(resources)
    const beforeKeys = Object.keys(packageTree).sort()
    const beforeYaml = text(packageTree['resources.yaml'])
    const zipBytes = await buildExportZip(makeBundleInput({packageTree, resources, includeResources: false}))
    const raw = unzipSync(zipBytes)
    const keys = Object.keys(raw)
    assert.ok(keys.length > 0)
    assert.ok(keys.every(k => k.startsWith('demo-tm/')))
    assert.ok(!keys.some(k => k.startsWith('demo-tm/resources/local-notes')))
    assert.ok(!keys.some(k => k.startsWith('.tm-archive/')))
    assert.equal(text(raw['demo-tm/resources.yaml']), serializeResourcesYaml(resources))
    assert.deepEqual(resources, beforeResources)
    assert.deepEqual(Object.keys(packageTree).sort(), beforeKeys)
    assert.equal(text(packageTree['resources.yaml']), beforeYaml)
    assert.ok(packageTree['resources/pre.md'] !== undefined)
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(parsed.slug, 'demo-tm')
    assert.equal(parsed.rootPrefix, 'demo-tm/')
    assert.equal(parsed.manifestPresent, false)
    assert.deepEqual(parsed.versions, [])
    assert.deepEqual(parsed.versionMetas, [])
    assert.deepEqual(parsed.invocations, [])
    assertTreesEqual(parsed.packageTree, packageTree)
  })

  test('rejects invalid export slug and unsafe packageTree paths', async () => {
    await expectCode(buildExportZip(makeBundleInput({slug: 'Bad Slug'})), 'tm/invalid-request')
    await expectCode(buildExportZip(makeBundleInput({packageTree: {'../escape.md': bytes('bad')}})), 'tm/invalid-spec')
  })
})

describe('buildExportZip includeResources', () => {
  test('copies existing local file and dir resources into resources/<name> and rewrites only exported resources.yaml', async () => {
    const dir = await makeTempDir()
    const fileSrc = join(dir, 'guide.md')
    await writeFile(fileSrc, '# Guide content')
    const dirSrc = join(dir, 'refs-src')
    await mkdir(join(dirSrc, 'sub'), {recursive: true})
    await writeFile(join(dirSrc, 'a.md'), 'alpha')
    await writeFile(join(dirSrc, 'sub', 'b.txt'), 'beta')
    await writeFile(join(dirSrc, '.hidden'), 'secret')
    const resources: ResourceEntry[] = [
      {name: 'guide', kind: 'file', target: fileSrc, usage: 'Read guide', mode: 'on-demand', bundled: false},
      {name: 'refs', kind: 'dir', target: dirSrc, usage: 'Read refs', mode: 'preload', bundled: false},
      ...sampleResources(),
      {name: 'pre', kind: 'file', target: 'resources/pre.md', usage: 'Already bundled', mode: 'on-demand', bundled: true},
      {name: 'missing-local', kind: 'file', target: join(dir, 'does-not-exist.md'), usage: 'Missing file', mode: 'on-demand', bundled: false},
    ]
    const packageTree = samplePackageTree('demo-tm', '1.2.3', resources)
    packageTree['resources/pre.md'] = bytes('bundled original')
    const beforeRes = structuredClone(resources)
    const beforeYaml = text(packageTree['resources.yaml'])
    const zipBytes = await buildExportZip(makeBundleInput({packageTree, resources, includeResources: true}))
    assert.deepEqual(resources, beforeRes)
    assert.equal(text(packageTree['resources.yaml']), beforeYaml)
    assert.equal(existsSync(join(dir, 'guide.md')), true)
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(text(parsed.packageTree['resources/guide/guide.md']), '# Guide content')
    assert.equal(text(parsed.packageTree['resources/refs/a.md']), 'alpha')
    assert.equal(text(parsed.packageTree['resources/refs/sub/b.txt']), 'beta')
    assert.equal(parsed.packageTree['resources/refs/.hidden'], undefined)
    assert.equal(text(parsed.packageTree['resources/pre.md']), 'bundled original')
    assert.equal(parsed.packageTree['resources/pre/resources/pre.md'], undefined)
    const exportedRes = parseResourcesYaml(text(parsed.packageTree['resources.yaml']))
    const byName = new Map(exportedRes.map(r => [r.name, r]))
    assert.equal(byName.get('guide')?.target, 'resources/guide/guide.md')
    assert.equal(byName.get('guide')?.bundled, true)
    assert.equal(byName.get('refs')?.target, 'resources/refs/')
    assert.equal(byName.get('refs')?.bundled, true)
    assert.equal(byName.get('refs')?.mode, 'preload')
    assert.equal(byName.get('web-ref')?.target, 'https://example.com/spec')
    assert.equal(byName.get('web-ref')?.bundled, false)
    assert.equal(byName.get('pre')?.target, 'resources/pre.md')
    assert.equal(byName.get('pre')?.bundled, true)
    assert.equal(byName.get('missing-local')?.bundled, false)
    assert.ok(byName.get('missing-local')?.target.endsWith('does-not-exist.md'))
  })

  test('handles resources.yaml presence when resources list is empty and rejects invalid resource names when bundling', async () => {
    const dir = await makeTempDir()
    const withYaml = samplePackageTree('demo-tm', '1.2.3', [])
    withYaml['resources.yaml'] = bytes('version: 1\n')
    const parsedWithYaml = await parseZipBundle(await buildExportZip(makeBundleInput({packageTree: withYaml, resources: [], includeResources: true})))
    assert.ok('resources.yaml' in parsedWithYaml.packageTree)
    assert.deepEqual(parseResourcesYaml(text(parsedWithYaml.packageTree['resources.yaml'])), [])
    const withoutYaml = samplePackageTree('demo-tm', '1.2.3', [])
    const parsedWithout = await parseZipBundle(await buildExportZip(makeBundleInput({packageTree: withoutYaml, resources: [], includeResources: true})))
    assert.equal('resources.yaml' in parsedWithout.packageTree, false)
    const fileSrc = join(dir, 'x.md')
    await writeFile(fileSrc, 'x')
    const badNameRes: ResourceEntry[] = [{name: '../Bad', kind: 'file', target: fileSrc, usage: 'bad', mode: 'on-demand', bundled: false}]
    await expectCode(buildExportZip(makeBundleInput({resources: badNameRes, includeResources: true})), 'tm/invalid-spec')
  })

  test('enforces 50 MiB per-resource cap for both file and dir resources', async () => {
    const dir = await makeTempDir()
    const bigFile = join(dir, 'big.bin')
    await makeSparseFile(bigFile, 50 * 1024 * 1024 + 1)
    const fileRes: ResourceEntry[] = [{name: 'bigfile', kind: 'file', target: bigFile, usage: 'big', mode: 'on-demand', bundled: false}]
    await expectCode(buildExportZip(makeBundleInput({resources: fileRes, includeResources: true})), 'tm/too-large')
    const bigDir = join(dir, 'big-dir')
    await makeSparseFile(join(bigDir, 'huge.bin'), 50 * 1024 * 1024 + 1)
    const dirRes: ResourceEntry[] = [{name: 'bigdir', kind: 'dir', target: bigDir, usage: 'big dir', mode: 'on-demand', bundled: false}]
    await expectCode(buildExportZip(makeBundleInput({resources: dirRes, includeResources: true})), 'tm/too-large')
  })

  test('enforces 200 MiB total resource cap across multiple resources', async () => {
    const dir = await makeTempDir()
    const resources: ResourceEntry[] = []
    for (let i = 0; i < 5; i += 1) {
      const p = join(dir, `chunk-${i}.bin`)
      await makeSparseFile(p, 45 * 1024 * 1024)
      resources.push({name: `chunk-${i}`, kind: 'file', target: p, usage: 'chunk', mode: 'on-demand', bundled: false})
    }
    await expectCode(buildExportZip(makeBundleInput({resources, includeResources: true})), 'tm/too-large')
  })

  test('enforces 5000 files cap per resource directory', async () => {
    const dir = await makeTempDir()
    const manyDir = join(dir, 'many')
    await mkdir(manyDir, {recursive: true})
    for (let batch = 0; batch < 5001; batch += 300) {
      const jobs: Array<Promise<void>> = []
      for (let j = batch; j < Math.min(batch + 300, 5001); j += 1) jobs.push(writeFile(join(manyDir, `f-${j}.txt`), ''))
      await Promise.all(jobs)
    }
    const res: ResourceEntry[] = [{name: 'manyfiles', kind: 'dir', target: manyDir, usage: 'many files', mode: 'on-demand', bundled: false}]
    await expectCode(buildExportZip(makeBundleInput({resources: res, includeResources: true})), 'tm/too-large')
  }, 60000)
})

describe('archive mode roundtrip', () => {
  const makeVersions = (): VersionArchiveEntry[] => [
    {version: '1.0.0', tree: {'TEAMMATE.md': bytes(makeMd('demo-tm', '1.0.0')), 'blob.bin': new Uint8Array([0, 255, 128, 1])}, meta: {note: 'first', origin: 'init', createdAt: 1000}},
    {version: '1.1.0', tree: samplePackageTree('demo-tm', '1.1.0'), meta: {note: 'second', origin: 'accept', createdAt: 2000}},
  ]

  test('writes .tm-archive metadata and snapshots and roundtrips versions, metas and invocations', async () => {
    const versions = makeVersions()
    const invocations = [makeInvocation('inv-1', '1.0.0'), makeInvocation('inv-2', '1.1.0')]
    const input = makeBundleInput({mode: 'archive', versions, invocations})
    const zipBytes = await buildExportZip(input)
    const raw = unzipSync(zipBytes)
    assert.ok(raw['.tm-archive/manifest.json'] !== undefined)
    const manifest: unknown = JSON.parse(text(raw['.tm-archive/manifest.json']))
    assert.ok(typeof manifest === 'object' && manifest !== null)
    assert.equal((manifest as {format?: unknown}).format, 1)
    assert.equal((manifest as {slug?: unknown}).slug, 'demo-tm')
    assert.equal(typeof (manifest as {exportedAt?: unknown}).exportedAt, 'number')
    assert.ok(raw['.tm-archive/versions/1.0.0/tree/TEAMMATE.md'] !== undefined)
    assert.ok(raw['.tm-archive/versions/1.0.0/meta.json'] !== undefined)
    assert.ok(raw['.tm-archive/versions-meta.json'] !== undefined)
    assert.ok(raw['.tm-archive/invocations.json'] !== undefined)
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(parsed.slug, 'demo-tm')
    assert.equal(parsed.rootPrefix, 'demo-tm/')
    assert.equal(parsed.manifestPresent, true)
    assertTreesEqual(parsed.packageTree, input.packageTree)
    assert.equal(parsed.versions.length, 2)
    assert.deepEqual(parsed.versions.map(v => v.version).sort(), ['1.0.0', '1.1.0'])
    for (const expected of versions) {
      const found = parsed.versions.find(v => v.version === expected.version)
      assert.ok(found !== undefined)
      assertTreesEqual(found.tree, expected.tree)
      assert.deepEqual(found.meta, expected.meta)
    }
    assert.deepEqual(
      parsed.versionMetas,
      versions.map(v => v.meta),
    )
    assert.deepEqual(parsed.invocations, invocations)
  })

  test('archive mode with empty versions and invocations roundtrips empty arrays', async () => {
    const parsed = await parseZipBundle(await buildExportZip(makeBundleInput({mode: 'archive'})))
    assert.equal(parsed.manifestPresent, true)
    assert.deepEqual(parsed.versions, [])
    assert.deepEqual(parsed.versionMetas, [])
    assert.deepEqual(parsed.invocations, [])
  })

  test('rejects invalid version labels and unsafe snapshot paths in archive export', async () => {
    await expectCode(buildExportZip(makeBundleInput({mode: 'archive', versions: [{version: 'bad version', tree: {}, meta: {}}]})), 'tm/invalid-spec')
    await expectCode(buildExportZip(makeBundleInput({mode: 'archive', versions: [{version: '1.0.0', tree: {'../evil.md': bytes('x')}, meta: {}}]})), 'tm/invalid-spec')
  })
})

describe('parseZipBundle layouts and validation', () => {
  test('supports root-level TEAMMATE.md layout and ignores dot files anywhere', async () => {
    const zipBytes = zipSync({
      'TEAMMATE.md': bytes(makeMd('root-tm')),
      'prompts/01-role.md': bytes('prompt body'),
      '.DS_Store': bytes('junk'),
      '.hidden/config': bytes('junk'),
      'prompts/.DS_Store': bytes('junk'),
    })
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(parsed.slug, 'root-tm')
    assert.equal(parsed.rootPrefix, '')
    assertTreesEqual(parsed.packageTree, {'TEAMMATE.md': bytes(makeMd('root-tm')), 'prompts/01-role.md': bytes('prompt body')})
  })

  test('normalizes backslashes in entry names and accepts unix regular file modes', async () => {
    const mdBytes = bytes(makeMd('pkg-tm'))
    const unixMode = {os: 3, attrs: (0o100644 << 16) >>> 0}
    const zipBytes = zipSync({'pkg\\TEAMMATE.md': [mdBytes, unixMode], 'pkg\\prompts\\01-role.md': [bytes('hi'), unixMode], 'pkg\\.DS_Store': [bytes('junk'), unixMode]})
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(parsed.slug, 'pkg-tm')
    assert.equal(parsed.rootPrefix, 'pkg/')
    assertTreesEqual(parsed.packageTree, {'TEAMMATE.md': mdBytes, 'prompts/01-role.md': bytes('hi')})
  })

  test('parses inner <rootPrefix>.tm-archive metadata and ignores unknown archive sidecar files', async () => {
    const zipBytes = zipSync({
      'pkg/TEAMMATE.md': bytes(makeMd('pkg-tm')),
      'pkg/.tm-archive/manifest.json': bytes('{"format":1}'),
      'pkg/.tm-archive/versions/1.0.0/tree/TEAMMATE.md': bytes(makeMd('pkg-tm', '1.0.0')),
      'pkg/.tm-archive/versions/1.0.0/meta.json': bytes('{"note":"snap"}'),
      'pkg/.tm-archive/versions/1.0.0/extra.txt': bytes('ignored'),
      'pkg/.tm-archive/versions/orphan-file': bytes('ignored too'),
      'pkg/.tm-archive/unknown-future.json': bytes('{"future":true}'),
    })
    const parsed = await parseZipBundle(zipBytes)
    assert.equal(parsed.manifestPresent, true)
    assert.deepEqual(Object.keys(parsed.packageTree), ['TEAMMATE.md'])
    assert.equal(parsed.versions.length, 1)
    assert.equal(parsed.versions[0].version, '1.0.0')
    assert.deepEqual(Object.keys(parsed.versions[0].tree), ['TEAMMATE.md'])
    assert.deepEqual(parsed.versions[0].meta, {note: 'snap'})
    assert.deepEqual(parsed.versionMetas, [])
  })

  test('uses versions-meta.json positional fallback and default meta/tree when snapshot pieces are absent', async () => {
    const zipA = zipSync({
      'TEAMMATE.md': bytes(makeMd('demo-tm')),
      '.tm-archive/versions/1.0.0/tree/TEAMMATE.md': bytes(makeMd('demo-tm', '1.0.0')),
      '.tm-archive/versions-meta.json': bytes(JSON.stringify([{note: 'from list'}])),
    })
    const parsedA = await parseZipBundle(zipA)
    assert.equal(parsedA.manifestPresent, true)
    assert.deepEqual(parsedA.versions[0].meta, {note: 'from list'})
    assert.deepEqual(parsedA.versionMetas, [{note: 'from list'}])

    const zipB = zipSync({'TEAMMATE.md': bytes(makeMd('demo-tm')), '.tm-archive/versions/1.0.0/tree/TEAMMATE.md': bytes(makeMd('demo-tm', '1.0.0'))})
    const parsedB = await parseZipBundle(zipB)
    assert.equal(parsedB.manifestPresent, true)
    assert.deepEqual(parsedB.versions[0].meta, {})
    assert.deepEqual(parsedB.versionMetas, [])

    const zipC = zipSync({'TEAMMATE.md': bytes(makeMd('demo-tm')), '.tm-archive/versions/2.0.0/meta.json': bytes('{"onlyMeta":true}')})
    const parsedC = await parseZipBundle(zipC)
    assert.equal(parsedC.versions.length, 1)
    assert.equal(parsedC.versions[0].version, '2.0.0')
    assert.deepEqual(parsedC.versions[0].tree, {})
    assert.deepEqual(parsedC.versions[0].meta, {onlyMeta: true})
  })

  test('rejects missing TEAMMATE.md, ambiguous TEAMMATE.md, and zero-entry zips', async () => {
    await expectZipError({'prompts/01-a.md': bytes('x')})
    await expectZipError({'TEAMMATE.md': bytes(makeMd()), 'sub/TEAMMATE.md': bytes(makeMd())})
    await expectZipError({'a/b/TEAMMATE.md': bytes(makeMd())})
    const z = zipSync({'TEAMMATE.md': bytes(makeMd())})
    const d = dv(z)
    const e = findEocd(z)
    d.setUint16(e + 8, 0, true)
    d.setUint16(e + 10, 0, true)
    await expectCode(parseZipBundle(z), 'tm/invalid-spec')
  })

  test('rejects unsafe zip entry names across traversal, absolute, drive, control and directory cases', async () => {
    await expectZipError({'/abs.md': bytes('x')})
    await expectZipError({'\\abs.md': bytes('x')})
    await expectZipError({'C:/evil.md': bytes('x')})
    await expectZipError({'C:\\evil.md': bytes('x')})
    await expectZipError({'../evil.md': bytes('x')})
    await expectZipError({'pkg/../evil.md': bytes('x')})
    await expectZipError({'pkg/./TEAMMATE.md': bytes('x')})
    await expectZipError({'pkg//a.md': bytes('x')})
    await expectZipError({'pkg/a\u0000b.md': bytes('x')})
    await expectZipError({'pkg/a\u0007b.md': bytes('x')})
    await expectZipError({'pkg/subdir/': [bytes(''), {level: 0}]})
    await expectZipError({'': [bytes('x'), {level: 0}]})
    await expectZipError({'TEAMMATE.md': bytes(makeMd()), 'a\\b.md': bytes('1'), 'a/b.md': bytes('2')})
  })

  test('rejects entries outside rootPrefix unless dot-prefixed and rejects disallowed package files', async () => {
    await expectZipError({'pkg/TEAMMATE.md': bytes(makeMd('pkg-tm')), 'outside.txt': bytes('x')})
    const okDot = await parseZipBundle(zipSync({'pkg/TEAMMATE.md': bytes(makeMd('pkg-tm')), '.well-known/asset': bytes('ok'), 'pkg/.DS_Store': bytes('skip')}))
    assert.deepEqual(Object.keys(okDot.packageTree), ['TEAMMATE.md'])
    await expectZipError({'pkg/TEAMMATE.md': bytes(makeMd('pkg-tm')), 'pkg/README.md': bytes('readme')})
    await expectZipError({'pkg/TEAMMATE.md': bytes(makeMd('pkg-tm')), 'pkg/scripts/tool.sh': bytes('echo hi')})
  })

  test('validates skills, resources, permissions, avatar and TEAMMATE.md specs on zip import', async () => {
    const md = bytes(makeMd())
    await expectZipError({'TEAMMATE.md': md, 'skills/foo': bytes('file not dir')})
    await expectZipError({'TEAMMATE.md': md, 'skills/foo/ref.txt': bytes('no skill md')})
    await expectZipError({'TEAMMATE.md': md, 'skills/foo/SKILL.md': bytes(validSkillMd('other-name'))})
    await expectZipError({'TEAMMATE.md': md, 'skills/foo/SKILL.md': bytes('---\nname: foo\ndescription: ok\ndisableModelInvocation: true\n---\nbody')})
    await expectZipError({'TEAMMATE.md': md, 'resources.yaml': bytes('version: 2\n')})
    await expectZipError({'TEAMMATE.md': md, 'permissions.yaml': bytes('version: 1\ntools:\n  allow:\n    - run_code\n')})
    await expectZipError({'TEAMMATE.md': bytes('no front matter')})
    await expectZipError({'TEAMMATE.md': bytes(makeMd('demo-tm', 'not-semver'))})
    await expectZipError({'TEAMMATE.md': md, 'avatar.svg': bytes('<svg><script>alert(1)</script></svg>')})
    await expectZipError({'TEAMMATE.md': md, 'avatar.svg': bytes('<svg onclick="steal()"></svg>')})
    await expectZipError({'TEAMMATE.md': md, 'avatar.svg': bytes('<svg><image href="https://evil.example/a.png"/></svg>')})
    await expectZipError({'TEAMMATE.md': md, 'avatar.svg': bytes("<svg><image src='http://evil.example/a.png'/></svg>")})
    await expectZipError({'TEAMMATE.md': md, 'avatar.svg': new Uint8Array(65537)})
    const ok = await parseZipBundle(zipSync({'TEAMMATE.md': md, 'avatar.svg': bytes('<svg width="4" height="4"></svg>')}))
    assert.ok(ok.packageTree['avatar.svg'] !== undefined)
  })

  test('rejects malformed JSON and non-object/non-array archive metadata', async () => {
    const md = bytes(makeMd())
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/manifest.json': bytes('{bad')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/manifest.json': bytes('[1]')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/versions-meta.json': bytes('{bad')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/versions-meta.json': bytes('{}')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/versions-meta.json': bytes('[1]')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/invocations.json': bytes('{bad')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/invocations.json': bytes('{}')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/invocations.json': bytes('[null]')})
    await expectZipError({'TEAMMATE.md': md, '.tm-archive/versions/1.0.0/meta.json': bytes('[1]')})
  })
})

describe('zip size, count, symlink and corruption safety', () => {
  test('rejects compressed uploads larger than LIMITS.maxZipBytes before unzip', async () => {
    await expectCode(parseZipBundle(new Uint8Array(LIMITS.maxZipBytes + 1)), 'tm/too-large')
  })

  test('rejects empty, short, and non-zip buffers', async () => {
    await expectCode(parseZipBundle(new Uint8Array(0)), 'tm/invalid-spec')
    await expectCode(parseZipBundle(new Uint8Array(5)), 'tm/invalid-spec')
    await expectCode(parseZipBundle(new Uint8Array(100)), 'tm/invalid-spec')
  })

  test('enforces maxZipEntries and rejects multi-disk and zip64 EOCD markers', async () => {
    const base = zipSync({'TEAMMATE.md': bytes(makeMd())})
    const tooMany = new Uint8Array(base)
    dv(tooMany).setUint16(findEocd(tooMany) + 8, LIMITS.maxZipEntries + 1, true)
    dv(tooMany).setUint16(findEocd(tooMany) + 10, LIMITS.maxZipEntries + 1, true)
    await expectCode(parseZipBundle(tooMany), 'tm/too-large')

    const mismatch = new Uint8Array(base)
    dv(mismatch).setUint16(findEocd(mismatch) + 8, 2, true)
    await expectCode(parseZipBundle(mismatch), 'tm/invalid-spec')

    const z64count = new Uint8Array(base)
    dv(z64count).setUint16(findEocd(z64count) + 8, 0xffff, true)
    dv(z64count).setUint16(findEocd(z64count) + 10, 0xffff, true)
    await expectCode(parseZipBundle(z64count), 'tm/invalid-spec')

    const z64size = new Uint8Array(base)
    dv(z64size).setUint32(findEocd(z64size) + 12, 0xffffffff, true)
    await expectCode(parseZipBundle(z64size), 'tm/invalid-spec')

    const z64off = new Uint8Array(base)
    dv(z64off).setUint32(findEocd(z64off) + 16, 0xffffffff, true)
    await expectCode(parseZipBundle(z64off), 'tm/invalid-spec')
  })

  test('rejects malformed central directory offsets and lengths', async () => {
    const base = zipSync({'TEAMMATE.md': bytes(makeMd())})
    const pastEnd = new Uint8Array(base)
    dv(pastEnd).setUint32(findEocd(pastEnd) + 16, base.length - 10, true)
    await expectCode(parseZipBundle(pastEnd), 'tm/invalid-spec')

    const badSig = new Uint8Array(base)
    badSig[dv(badSig).getUint32(findEocd(badSig) + 16, true)] = 0x00
    await expectCode(parseZipBundle(badSig), 'tm/invalid-spec')

    const badLen = new Uint8Array(base)
    const cdOff = dv(badLen).getUint32(findEocd(badLen) + 16, true)
    dv(badLen).setUint16(cdOff + 28, 0xffff, true)
    await expectCode(parseZipBundle(badLen), 'tm/invalid-spec')
  })

  test('rejects single entry > 64 MiB and total uncompressed > 512 MiB from header sizes before inflating', async () => {
    const single = zipSync({'TEAMMATE.md': bytes(makeMd())})
    const dSingle = dv(single)
    const cdSingle = dSingle.getUint32(findEocd(single) + 16, true)
    dSingle.setUint32(cdSingle + 24, LIMITS.maxZipEntryBytes + 1, true)
    await expectCode(parseZipBundle(single), 'tm/too-large')

    const manyFiles: Record<string, Uint8Array> = {}
    for (let i = 0; i < 10; i += 1) manyFiles[`f${i}.txt`] = bytes('x')
    const totalZip = zipSync(manyFiles)
    const dTotal = dv(totalZip)
    for (const pos of cdirPositions(totalZip, 9)) dTotal.setUint32(pos + 24, 60 * 1024 * 1024, true)
    await expectCode(parseZipBundle(totalZip), 'tm/too-large')
  })

  test('rejects symlink, fifo, special mode and directory attribute entries', async () => {
    const md = bytes(makeMd())
    await expectZipError({'TEAMMATE.md': md, 'link.md': [bytes('target'), {os: 3, attrs: (0o120777 << 16) >>> 0}]})
    await expectZipError({'TEAMMATE.md': md, fifo: [bytes('x'), {os: 3, attrs: (0o010644 << 16) >>> 0}]})
    await expectZipError({'TEAMMATE.md': md, unixdir: [bytes('x'), {os: 3, attrs: (0o040755 << 16) >>> 0}]})
    await expectZipError({'TEAMMATE.md': md, dosdir: [bytes('x'), {attrs: 0x10}]})
  })

  test('wraps non-StoreError inflate failures from corrupt deflate streams into tm/invalid-spec', async () => {
    const zipBytes = zipSync({'TEAMMATE.md': bytes(makeMd())}, {level: 9})
    const d = dv(zipBytes)
    const cdOff = d.getUint32(findEocd(zipBytes) + 16, true)
    const localOff = d.getUint32(cdOff + 42, true)
    const dataStart = localOff + 30 + d.getUint16(localOff + 26, true) + d.getUint16(localOff + 28, true)
    for (let i = dataStart; i < Math.min(dataStart + 20, zipBytes.length - 22); i += 1) zipBytes[i] = 0xff
    try {
      await parseZipBundle(zipBytes)
      assert.fail('Expected corrupt zip to fail')
    } catch (err) {
      assert.ok(err instanceof StoreError)
      assert.equal(err.code, 'tm/invalid-spec')
      assert.equal(err.message, 'Invalid zip archive')
    }
  })

  test('accepts valid zip archives carrying an EOCD comment', async () => {
    const base = zipSync({'TEAMMATE.md': bytes(makeMd('comment-tm'))})
    const comment = bytes('12345678')
    const merged = new Uint8Array(base.length + comment.length)
    merged.set(base, 0)
    merged.set(comment, base.length)
    dv(merged).setUint16(findEocd(merged) + 20, comment.length, true)
    const parsed = await parseZipBundle(merged)
    assert.equal(parsed.slug, 'comment-tm')
  })
})

describe('extractBundleToFolder and readHostFolderBundle', () => {
  test('extracts archive bundle to folder and reloads clean package tree while removing stale managed files', async () => {
    const versions: VersionArchiveEntry[] = [{version: '1.0.0', tree: {'TEAMMATE.md': bytes(makeMd('demo-tm', '1.0.0'))}, meta: {note: 'v1'}}]
    const invocations = [makeInvocation('inv-1', '1.0.0')]
    const parsed = await parseZipBundle(await buildExportZip(makeBundleInput({mode: 'archive', versions, invocations})))
    const dest = join(await makeTempDir(), 'out-folder')
    await mkdir(join(dest, 'prompts'), {recursive: true})
    await writeFile(join(dest, 'prompts', '99-stale.md'), 'stale')
    await extractBundleToFolder(parsed, dest)
    assert.equal(existsSync(join(dest, 'prompts', '99-stale.md')), false)
    assert.equal(existsSync(join(dest, '.tm-archive', 'manifest.json')), true)
    assert.equal(existsSync(join(dest, '.tm-archive', 'versions-meta.json')), true)
    assert.equal(existsSync(join(dest, '.tm-archive', 'invocations.json')), true)
    assert.equal(existsSync(join(dest, '.tm-archive', 'versions', '1.0.0', 'meta.json')), true)
    assert.equal(existsSync(join(dest, '.tm-archive', 'versions', '1.0.0', 'tree', 'TEAMMATE.md')), true)
    const pluginDataRoot = join(await makeTempDir(), 'plugin-data')
    await mkdir(pluginDataRoot, {recursive: true})
    const reloaded = await readHostFolderBundle(dest, pluginDataRoot)
    assert.equal(reloaded.slug, 'demo-tm')
    assertTreesEqual(reloaded.packageTree, parsed.packageTree)
  })

  test('extracts package-mode bundle without writing .tm-archive directory', async () => {
    const parsed = await parseZipBundle(await buildExportZip(makeBundleInput()))
    const dest = join(await makeTempDir(), 'pkg-out')
    await extractBundleToFolder(parsed, dest)
    assert.equal(existsSync(join(dest, '.tm-archive')), false)
    const reloaded = await readHostFolderBundle(dest)
    assert.equal(reloaded.slug, 'demo-tm')
    assertTreesEqual(reloaded.packageTree, parsed.packageTree)
  })

  test('rejects unsafe extraction destinations and paths before writing anything', async () => {
    const baseParsed = await parseZipBundle(await buildExportZip(makeBundleInput()))
    await expectCode(extractBundleToFolder(baseParsed, '   '), 'tm/invalid-request')
    const tmp = await makeTempDir()
    const dest = join(tmp, 'dest')
    const evilTree: ParsedArchive = {...baseParsed, packageTree: {'../evil.txt': bytes('x')}}
    await expectCode(extractBundleToFolder(evilTree, dest), 'tm/invalid-spec')
    assert.equal(existsSync(join(tmp, 'evil.txt')), false)
    assert.equal(existsSync(dest), false)
    const badVer: ParsedArchive = {...baseParsed, manifestPresent: true, versions: [{version: '../v', tree: {}, meta: {}}]}
    await expectCode(extractBundleToFolder(badVer, dest), 'tm/invalid-spec')
    const badVerTree: ParsedArchive = {...baseParsed, manifestPresent: true, versions: [{version: '1.0.0', tree: {'../t.md': bytes('x')}, meta: {}}]}
    await expectCode(extractBundleToFolder(badVerTree, dest), 'tm/invalid-spec')
    assert.equal(existsSync(dest), false)
  })

  test('readHostFolderBundle returns allowed package files and skips dot files, symlinks and non-package files', async () => {
    const dir = await makeTempDir()
    const pkgDir = join(dir, 'host-pkg')
    await mkdir(pkgDir, {recursive: true})
    const expectedTree = samplePackageTree('host-tm', '2.0.0')
    for (const [rel, data] of Object.entries(expectedTree)) {
      const p = join(pkgDir, ...rel.split('/'))
      await mkdir(dirname(p), {recursive: true})
      await writeFile(p, data)
    }
    await writeFile(join(pkgDir, 'README.md'), 'ignored non-package file')
    await writeFile(join(pkgDir, '.DS_Store'), 'ignored dot file')
    await writeFile(join(dir, 'external-secret.txt'), 'outside secret')
    await symlink(join(dir, 'external-secret.txt'), join(pkgDir, 'prompts', '02-link.md'))
    const result = await readHostFolderBundle(pkgDir)
    assert.equal(result.slug, 'host-tm')
    assertTreesEqual(result.packageTree, expectedTree)
  })

  test('readHostFolderBundle validates folder existence, type, and rejects paths inside plugin data root', async () => {
    const tmp = await makeTempDir()
    const pluginDataRoot = join(tmp, 'plugin-data')
    const innerPkg = join(pluginDataRoot, 'inner-pkg')
    await mkdir(innerPkg, {recursive: true})
    await writeFile(join(innerPkg, 'TEAMMATE.md'), makeMd('inner-tm'))
    await expectCode(readHostFolderBundle('  ', pluginDataRoot), 'tm/invalid-request')
    await expectCode(readHostFolderBundle(join(tmp, 'missing-folder')), 'tm/not-found')
    const plainFile = join(tmp, 'plain.txt')
    await writeFile(plainFile, 'not a dir')
    await expectCode(readHostFolderBundle(plainFile, pluginDataRoot), 'tm/invalid-spec')
    await expectCode(readHostFolderBundle(pluginDataRoot, pluginDataRoot), 'tm/conflict-path')
    await expectCode(readHostFolderBundle(innerPkg, pluginDataRoot), 'tm/conflict-path')
    const junctionPath = join(tmp, 'junction-to-inner')
    await symlink(innerPkg, junctionPath, 'junction')
    await expectCode(readHostFolderBundle(junctionPath, pluginDataRoot), 'tm/conflict-path')
    const outsidePkg = join(tmp, 'outside-pkg')
    await mkdir(outsidePkg, {recursive: true})
    await writeFile(join(outsidePkg, 'TEAMMATE.md'), makeMd('outside-tm'))
    const nonexistentRoot = join(tmp, 'nonexistent-plugin-root')
    const ok = await readHostFolderBundle(outsidePkg, nonexistentRoot)
    assert.equal(ok.slug, 'outside-tm')
  })

  test('readHostFolderBundle rejects folders missing TEAMMATE.md or containing invalid specs', async () => {
    const dir = await makeTempDir()
    const emptyDir = join(dir, 'no-md')
    await mkdir(emptyDir, {recursive: true})
    await expectCode(readHostFolderBundle(emptyDir), 'tm/invalid-spec')
    const badPerm = join(dir, 'bad-perm')
    await mkdir(badPerm, {recursive: true})
    await writeFile(join(badPerm, 'TEAMMATE.md'), makeMd('bad-perm-tm'))
    await writeFile(join(badPerm, 'permissions.yaml'), 'version: 1\ntools:\n  deny:\n    - run_code\n')
    await expectCode(readHostFolderBundle(badPerm), 'tm/invalid-spec')
    const badSkill = join(dir, 'bad-skill')
    await mkdir(join(badSkill, 'skills', 'x'), {recursive: true})
    await writeFile(join(badSkill, 'TEAMMATE.md'), makeMd('bad-skill-tm'))
    await writeFile(join(badSkill, 'skills', 'x', 'note.txt'), 'no SKILL.md')
    await expectCode(readHostFolderBundle(badSkill), 'tm/invalid-spec')
  })
})
