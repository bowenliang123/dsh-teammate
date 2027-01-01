import {mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {hashTree, readTreeFromDir, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {parseTeammateMd} from '../../src/host/spec'
import {TeammateStore} from '../../src/host/store'
import {pathsFor, readSnapshotMeta, type StoreChangeEvent} from '../../src/host/storeCore'
import {collectWorkingTreeWarnings, handleExternalWorkingEdit as handleExternalHelper, MAX_WORKING_TREE_WARNINGS, validateWorkingTree} from '../../src/host/storeExternal'
import {createTempTracker, enc, skillRaw, tmRaw, validTreeFor, writeTreeToDir} from './integrationFixtures'

const dec = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const mergeTree = (base: CapabilityTree, extra: Record<string, string>): CapabilityTree => {
  const out: CapabilityTree = {...base}
  for (const [k, v] of Object.entries(extra)) out[k] = enc(v)
  return out
}

describe('storeExternal pure validation', () => {
  test('accepts a full valid capability tree and returns its slug', () => {
    const tree = mergeTree(validTreeFor('alpha-one'), {
      'prompts/20-style.md': '# Style\nBe clear.\n',
      'prompts/topic.md': 'Topic prompt\n',
      'context/tone.md': 'Tone context\n',
      'skills/code-review/SKILL.md': skillRaw('code-review'),
      'skills/code-review/reference.md': 'Reference notes\n',
      'resources.yaml': 'version: 1\nresources: []\n',
      'permissions.yaml': 'version: 1\ntools:\n  allow:\n    - read\n  deny:\n    - bash\n',
    })
    expect(validateWorkingTree(tree)).toEqual({ok: true, slug: 'alpha-one'})
    expect(collectWorkingTreeWarnings(tree)).toEqual([])
    expect(collectWorkingTreeWarnings(tree, 'alpha-one')).toEqual([])
  })

  test('reports missing TEAMMATE.md and invalid TEAMMATE.md front matter', () => {
    const missing = validateWorkingTree({'prompts/10-a.md': enc('hi')})
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.message).toContain('TEAMMATE.md')

    const badYaml = mergeTree({}, {'TEAMMATE.md': '---\nname: [unclosed\n---\nBody\n'})
    const res = validateWorkingTree(badYaml)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(typeof res.message).toBe('string')
    const noFront = validateWorkingTree({'TEAMMATE.md': enc('no front matter at all')})
    expect(noFront.ok).toBe(false)
  })

  test('checks expectedSlug match and mismatch branches', () => {
    const tree = validTreeFor('real-name')
    expect(collectWorkingTreeWarnings(tree, 'other-name').some(w => w.includes('does not match folder slug'))).toBe(true)
    expect(collectWorkingTreeWarnings(tree, 'real-name')).toEqual([])
    expect(collectWorkingTreeWarnings(tree)).toEqual([])
  })

  test('collects resources and permissions YAML parse errors together', () => {
    const tree = mergeTree(validTreeFor('multi-err'), {'resources.yaml': 'version: 99\nresources: []\n', 'permissions.yaml': 'version: 1\ntools:\n  deny:\n    - run_code\n'})
    const warnings = collectWorkingTreeWarnings(tree, 'multi-err')
    expect(warnings.length).toBeGreaterThanOrEqual(2)
    expect(warnings.some(w => w.includes('version must be 1'))).toBe(true)
    expect(warnings.some(w => w.includes('run_code'))).toBe(true)
  })

  test('validates prompt, context and skill entry paths and skill bodies', () => {
    const tree = mergeTree(validTreeFor('paths-check'), {
      'prompts/deep/10-x.md': 'nested prompt',
      'prompts/bad_name.md': 'bad prompt name',
      'context/deep/tone.md': 'nested context',
      'context/10-tone.md': 'bad context name',
      'skills/SKILL.md': skillRaw('SKILL'),
      'skills/a/b/SKILL.md': skillRaw('b'),
      'skills/my-skill/SKILL.md': skillRaw('wrong-dir-name'),
    })
    const warnings = collectWorkingTreeWarnings(tree, 'paths-check')
    expect(warnings.some(w => w.includes('Invalid prompt file name: prompts/deep/10-x.md'))).toBe(true)
    expect(warnings.some(w => w.includes('Invalid prompt file name: prompts/bad_name.md'))).toBe(true)
    expect(warnings.some(w => w.includes('Invalid context file name: context/deep/tone.md'))).toBe(true)
    expect(warnings.some(w => w.includes('Invalid context file name: context/10-tone.md'))).toBe(true)
    expect(warnings.some(w => w.includes('Invalid skill file path: skills/SKILL.md'))).toBe(true)
    expect(warnings.some(w => w.includes('Invalid skill file path: skills/a/b/SKILL.md'))).toBe(true)
    expect(warnings.some(w => w.includes('does not match directory'))).toBe(true)
  })

  test('caps collected warnings at MAX_WORKING_TREE_WARNINGS', () => {
    const extra: Record<string, string> = {}
    for (let i = 0; i < 35; i += 1) extra[`context/bad_${i}.md`] = `ctx ${i}`
    const warnings = collectWorkingTreeWarnings(mergeTree(validTreeFor('cap-check'), extra), 'cap-check')
    expect(MAX_WORKING_TREE_WARNINGS).toBe(20)
    expect(warnings.length).toBe(20)
  })
})

describe('storeExternal working edit handler and store delegate', () => {
  const tracker = createTempTracker()
  const stores: TeammateStore[] = []

  const makeStore = async (): Promise<{store: TeammateStore; rootDir: string}> => {
    const base = await tracker.make('store')
    const rootDir = join(base, 'root')
    const store = new TeammateStore(rootDir)
    await store.init()
    stores.push(store)
    return {store, rootDir}
  }

  const listVersionsOnDisk = async (rootDir: string, slug: string): Promise<string[]> => {
    try {
      return (await readdir(join(rootDir, 'versions', slug))).sort()
    } catch {
      return []
    }
  }

  afterEach(async () => {
    for (const s of stores.splice(0)) s.dispose()
    await tracker.cleanup()
  })

  test('invalid slugs and missing teammate folders return cleanly without SSE or versions', async () => {
    const {store, rootDir} = await makeStore()
    const events: StoreChangeEvent[] = []
    const unsub = store.onChange(ev => {
      events.push(ev)
    })
    await store.handleExternalWorkingEdit('Bad Slug')
    await store.handleExternalWorkingEdit('../escape')
    await store.handleExternalWorkingEdit('missing-slug')
    expect(events).toEqual([])
    expect(await listVersionsOnDisk(rootDir, 'missing-slug')).toEqual([])
    unsub()
  })

  test('hash-identical working tree skips publishing and skips SSE on repeated calls', async () => {
    const {store} = await makeStore()
    const {slug} = await store.createQuick({title: 'Hash Same', summary: 'Summary'})
    const events: StoreChangeEvent[] = []
    const unsub = store.onChange(ev => {
      events.push(ev)
    })
    await store.handleExternalWorkingEdit(slug)
    await store.handleExternalWorkingEdit(slug)
    expect(events).toEqual([])
    expect(await store.getActiveVersion(slug)).toBe('0.1.0')
    expect(await listVersionsOnDisk(store.getRootDir(), slug)).toEqual(['0.1.0'])
    unsub()
  })

  test('valid external edit publishes patch snapshot with origin external and updates working dir, read model and SSE', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Pub Me', summary: 'Summary'})
    const events: StoreChangeEvent[] = []
    const unsub = store.onChange(ev => {
      events.push(ev)
    })
    const dir = join(rootDir, 'teammates', slug)
    await writeFile(join(dir, 'prompts', '10-identity.md'), 'External prompt edit body\n', 'utf8')

    await store.handleExternalWorkingEdit(slug)

    expect(await store.getActiveVersion(slug)).toBe('0.1.1')
    const detail = await store.getMember({slug})
    expect(detail.summary.version).toBe('0.1.1')
    expect(detail.versions.at(0)).toMatchObject({version: '0.1.1', origin: 'external', current: true, note: 'External working-tree edit'})
    expect(detail.validationWarnings).toEqual([])

    const p = pathsFor(store.getContext())
    const snapTree = await readTreeFromDir(p.versionTreeDir(slug, '0.1.1'))
    expect(parseTeammateMd(dec(snapTree['TEAMMATE.md'])).front.version).toBe('0.1.1')
    expect(dec(snapTree['prompts/10-identity.md'])).toBe('External prompt edit body\n')
    const meta = await readSnapshotMeta(store.getContext(), slug, '0.1.1')
    expect(meta.origin).toBe('external')
    expect(meta.treeHash).toBe(hashTree(snapTree))
    expect(meta.treeHash).not.toBe('')

    const workingRaw = await readFile(join(dir, 'TEAMMATE.md'), 'utf8')
    expect(parseTeammateMd(workingRaw).front.version).toBe('0.1.1')
    expect(events).toEqual([{topics: ['teammates', 'versions'], id: slug}])

    await store.handleExternalWorkingEdit(slug)
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')
    expect(events.length).toBe(1)
    unsub()
  })

  test('concurrent external edit events for same slug publish only one version under slug lock', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Lock Me', summary: 'Summary'})
    await writeFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'Concurrent edit\n', 'utf8')
    const events: StoreChangeEvent[] = []
    const unsub = store.onChange(ev => {
      events.push(ev)
    })
    await Promise.all([store.handleExternalWorkingEdit(slug), store.handleExternalWorkingEdit(slug)])
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')
    expect(await listVersionsOnDisk(rootDir, slug)).toEqual(['0.1.0', '0.1.1'])
    expect(events.length).toBe(1)
    unsub()
  })

  test('makeUniqueVersion skips already-used patch versions on disk', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Collision', summary: 'Summary'})
    const tree011 = mergeTree(validTreeFor(slug), {'TEAMMATE.md': tmRaw(slug, '0.1.1')})
    await writeSnapshotDir(pathsFor(store.getContext()).versionDir(slug, '0.1.1'), tree011, {version: '0.1.1', createdAt: 1, note: 'other', origin: 'publish'})
    await writeFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'Collision external edit\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(await store.getActiveVersion(slug)).toBe('0.1.2')
  })

  test('version directory without snapshot tree is treated as missing baseline and still publishes', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Broken Snap', summary: 'Summary'})
    await mkdir(join(rootDir, 'versions', slug, '0.9.0'), {recursive: true})
    await writeFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'Edit after missing snapshot tree\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')
  })

  test('unversioned external folder publishes initial patch version from front matter version', async () => {
    const {store, rootDir} = await makeStore()
    const slug = 'manual-ext'
    const dir = join(rootDir, 'teammates', slug)
    await writeTreeToDir(dir, mergeTree(validTreeFor(slug), {'TEAMMATE.md': tmRaw(slug, '1.2.0')}))
    await store.handleExternalWorkingEdit(slug)
    expect(await store.getActiveVersion(slug)).toBe('1.2.1')
    expect(await listVersionsOnDisk(rootDir, slug)).toEqual(['1.2.1'])
  })

  test('invalid YAML sets validationWarnings and emits SSE without version, dedupes repeats, and recovers cleanly', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Recover', summary: 'Summary'})
    const dir = join(rootDir, 'teammates', slug)
    const originalResources = 'version: 1\nresources: []\n'
    await writeFile(join(dir, 'resources.yaml'), originalResources, 'utf8')
    await writeFile(join(dir, 'prompts', '10-identity.md'), 'Committed baseline change\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')

    const events: StoreChangeEvent[] = []
    const unsub = store.onChange(ev => {
      events.push(ev)
    })
    await writeFile(join(dir, 'resources.yaml'), 'version: 99\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug).length).toBeGreaterThan(0)
    expect(events).toEqual([{topics: ['teammates'], id: slug}])
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')

    await store.handleExternalWorkingEdit(slug)
    expect(events.length).toBe(1)

    await writeFile(join(dir, 'permissions.yaml'), 'version: 1\ntools:\n  deny:\n    - run_code\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug).length).toBeGreaterThanOrEqual(2)
    expect(events.length).toBe(2)

    await writeFile(join(dir, 'resources.yaml'), originalResources, 'utf8')
    await rm(join(dir, 'permissions.yaml'), {force: true})
    await writeFile(join(dir, 'prompts', '10-identity.md'), 'Committed baseline change\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug)).toEqual([])
    expect(await store.getActiveVersion(slug)).toBe('0.1.1')
    expect(events.at(-1)).toEqual({topics: ['teammates'], id: slug})

    await writeFile(join(dir, 'resources.yaml'), 'version: 55\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug).length).toBeGreaterThan(0)
    await writeFile(join(dir, 'resources.yaml'), originalResources, 'utf8')
    await writeFile(join(dir, 'prompts', '10-identity.md'), 'Fixed and improved externally\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug)).toEqual([])
    expect(await store.getActiveVersion(slug)).toBe('0.1.2')
    unsub()
  })

  test('deleted working folder clears internal tracking and leaves cleanly after prior invalid edit', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Delete Folder', summary: 'Summary'})
    const dir = join(rootDir, 'teammates', slug)
    await writeFile(join(dir, 'resources.yaml'), 'version: 77\n', 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug).length).toBeGreaterThan(0)
    await rm(dir, {recursive: true, force: true})
    await store.handleExternalWorkingEdit(slug)
    expect(await listVersionsOnDisk(rootDir, slug)).toEqual(['0.1.0'])
  })

  test('helper deps readTree covers ENOENT no-op, non-ENOENT Error rethrow and non-Error wrapping', async () => {
    const {store} = await makeStore()
    const {slug} = await store.createQuick({title: 'Read Dep', summary: 'Summary'})
    const enoent = Object.assign(new Error('gone'), {code: 'ENOENT'})
    await handleExternalHelper(store, slug, {readTree: () => Promise.reject(enoent)})
    await handleExternalHelper(store, slug, {readTree: () => Promise.reject({code: 'ENOENT'})})

    const boom = new Error('EACCES denied')
    await expect(handleExternalHelper(store, slug, {readTree: () => Promise.reject(boom)})).rejects.toBe(boom)
    await expect(handleExternalHelper(store, slug, {readTree: () => Promise.reject('string failure')})).rejects.toThrow('string failure')
    await handleExternalHelper(store, slug)
    expect(await store.getActiveVersion(slug)).toBe('0.1.0')
  })

  test('mismatch between TEAMMATE.md name and folder slug is reported as warning without publishing', async () => {
    const {store, rootDir} = await makeStore()
    const {slug} = await store.createQuick({title: 'Slug Match', summary: 'Summary'})
    await writeFile(join(rootDir, 'teammates', slug, 'TEAMMATE.md'), tmRaw('different-name'), 'utf8')
    await store.handleExternalWorkingEdit(slug)
    expect(store.getValidationWarnings(slug).some(w => w.includes('does not match folder slug'))).toBe(true)
    expect(await store.getActiveVersion(slug)).toBe('0.1.0')
  })
})

test('external validation warns on stray root files and unsafe avatar.svg without publishing', () => {
  const tree = mergeTree(validTreeFor('paths-check'), {'foo.js': 'console.log(1)', 'avatar.svg': '<svg><script>bad()</script></svg>', 'skills/.hidden/x.txt': 'hidden'})
  const warnings = collectWorkingTreeWarnings(tree, 'paths-check')
  expect(warnings.some(w => w.includes('Disallowed package file path: foo.js'))).toBe(true)
  expect(warnings.some(w => w.includes('script tags'))).toBe(true)
  expect(warnings.some(w => w.includes('Invalid skill file path: skills/.hidden/x.txt'))).toBe(true)
})
