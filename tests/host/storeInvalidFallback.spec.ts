import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, test} from 'vitest'
import {errorCode} from '../../src/host/errors'
import {writeSnapshotDir} from '../../src/host/fsTree'
import {serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {TeammateStore} from '../../src/host/store'
import {pathsFor} from '../../src/host/storeCore'
import {getMemberDetail, rebuildReadModelData} from '../../src/host/storeRecords'
import type {ResourceEntry} from '../../src/shared/types'

const dirs: string[] = []
afterEach(async () => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d !== undefined) await rm(d, {recursive: true, force: true})
  }
})

async function seed(): Promise<{store: TeammateStore; slug: string; ctx: ReturnType<TeammateStore['getContext']>; rootDir: string}> {
  const rootDir = await mkdtemp(join(tmpdir(), 'tm-bad-tree-'))
  dirs.push(rootDir)
  const store = new TeammateStore(rootDir)
  await store.init()
  const created = await store.createQuick({title: 'Review Buddy', summary: 'Reviews pull requests'})
  const ctx = store.getContext()
  const tmBody = '# Review Buddy\n\nResume for code review.\n'
  const resources: ResourceEntry[] = [
    {name: 'docs-url', kind: 'url', target: 'https://example.com/docs', usage: 'Reference docs', mode: 'on-demand', bundled: false},
    {name: 'present-file', kind: 'file', target: 'resources/present.txt', usage: 'Bundled present', mode: 'on-demand', bundled: true},
    {name: 'missing-file', kind: 'file', target: 'resources/absent.txt', usage: 'Bundled missing', mode: 'on-demand', bundled: true},
  ]
  const extFile = join(rootDir, 'external-note.txt')
  await writeFile(extFile, 'external ok', 'utf8')
  resources.push({name: 'external-file', kind: 'file', target: extFile, usage: 'External local', mode: 'preload', bundled: false})
  const tree020 = {
    'TEAMMATE.md': new TextEncoder().encode(serializeTeammateMd({name: created.slug, title: 'Review Buddy', summary: 'Reviews PRs v2', version: '0.2.0', hue: 'petrol', tags: ['review']}, tmBody)),
    'resources.yaml': new TextEncoder().encode(serializeResourcesYaml(resources)),
    'permissions.yaml': new TextEncoder().encode(serializePermissionsYaml({allow: [], deny: ['bash']})),
    'resources/present.txt': new TextEncoder().encode('present payload'),
    'prompts/10-base.md': new TextEncoder().encode('# Base Rule\nAlways review cleanly.\n'),
  }
  await writeSnapshotDir(pathsFor(ctx).versionDir(created.slug, '0.2.0'), tree020, {version: '0.2.0', note: 'v2', origin: 'train', createdAt: 200})
  return {store, slug: created.slug, ctx, rootDir}
}

describe('transient broken external working files fall back to last good snapshot', () => {
  test('valid working tree returns directly and preserves explicit map warnings without mutating map', async () => {
    const {slug, ctx, store} = await seed()
    ctx.readModel.validationWarnings.set(slug, ['api-warning'])
    const detail = await getMemberDetail(ctx, {slug})
    assert.equal(detail.summary.version, '0.1.0')
    assert.deepEqual(detail.validationWarnings, ['api-warning'])
    assert.deepEqual(ctx.readModel.validationWarnings.get(slug), ['api-warning'])
    await rebuildReadModelData(ctx)
    const clean = await getMemberDetail(ctx, {slug})
    assert.deepEqual(clean.validationWarnings, [])
    store.dispose()
  })

  test('broken working TEAMMATE.md serves preferred snapshot with union warnings and snapshot resource checks', async () => {
    const {slug, ctx, rootDir, store} = await seed()
    const sum = ctx.readModel.teammates.get(slug)
    if (sum) sum.version = '0.2.0'
    ctx.readModel.validationWarnings.set(slug, ['watcher-warning'])
    const tmPath = join(rootDir, 'teammates', slug, 'TEAMMATE.md')
    const origTm = await readFile(tmPath, 'utf8')
    await writeFile(tmPath, origTm.replace('version:', 'version_broken:'), 'utf8')
    const detail = await store.getMember({slug})
    assert.equal(detail.summary.version, '0.2.0')
    assert.equal(detail.frontMatter.version, '0.2.0')
    assert.ok(detail.validationWarnings.includes('watcher-warning'))
    assert.ok(detail.validationWarnings.length >= 2)
    assert.deepEqual(ctx.readModel.validationWarnings.get(slug), ['watcher-warning'])
    const urlRes = detail.resources.find(r => r.kind === 'url')
    const presentRes = detail.resources.find(r => r.name === 'present-file')
    const missingRes = detail.resources.find(r => r.name === 'missing-file')
    assert.deepEqual([urlRes?.exists, urlRes?.resolvedPath, presentRes?.exists, missingRes?.exists], [true, null, true, false])
    assert.equal(detail.hasLocalResources, true)
    assert.deepEqual(detail.permissions.deny, ['bash'])

    await writeFile(tmPath, origTm, 'utf8')
    const restored = await getMemberDetail(ctx, {slug})
    assert.equal(restored.frontMatter.version, '0.1.0')
    store.dispose()
  })

  test('fallback skips broken/newer snapshot dirs and missing preferred to find valid snapshot', async () => {
    const {slug, ctx, rootDir, store} = await seed()
    const p = pathsFor(ctx)
    await mkdir(p.versionDir(slug, '0.9.9'), {recursive: true})
    await writeSnapshotDir(p.versionDir(slug, '0.9.8'), {'TEAMMATE.md': new TextEncoder().encode('broken: [yaml')}, {version: '0.9.8'})
    const sum = ctx.readModel.teammates.get(slug)
    if (sum) sum.version = '0.5.0'
    await writeFile(join(rootDir, 'teammates', slug, 'TEAMMATE.md'), 'garbage without front matter', 'utf8')
    const detail = await store.getMember({slug})
    assert.equal(detail.summary.version, '0.2.0')
    store.dispose()
  })

  test('deleted directory reports not-found and zero-snapshot broken folder reports invalid-spec', async () => {
    const {ctx, rootDir, store} = await seed()
    const p = pathsFor(ctx)
    const ghostDir = join(p.teammatesRoot, 'ghost-bad')
    await mkdir(ghostDir, {recursive: true})
    await writeFile(join(ghostDir, 'TEAMMATE.md'), 'not: [valid', 'utf8')
    await assert.rejects(getMemberDetail(ctx, {slug: 'ghost-bad'}), (e: unknown) => errorCode(e) === 'tm/invalid-spec')
    await assert.rejects(getMemberDetail(ctx, {slug: 'never-exists'}), (e: unknown) => errorCode(e) === 'tm/not-found')
    await rm(join(rootDir, 'teammates', 'review-buddy'), {recursive: true, force: true})
    await assert.rejects(getMemberDetail(ctx, {slug: 'review-buddy'}), (e: unknown) => errorCode(e) === 'tm/not-found')
    store.dispose()
  })

  test('strict getMemberDetail still throws while resilient store.getMember falls back or rethrows non-invalid-spec', async () => {
    const {slug, ctx, rootDir, store} = await seed()
    const tmPath = join(rootDir, 'teammates', slug, 'TEAMMATE.md')
    await writeFile(tmPath, 'garbage no yaml', 'utf8')
    await assert.rejects(getMemberDetail(ctx, {slug}), (e: unknown) => errorCode(e) === 'tm/invalid-spec')
    const d = await store.getMember({slug})
    assert.ok(d.validationWarnings.length >= 1)
    await assert.rejects(store.getMember({slug: 'missing-one'}), (e: unknown) => errorCode(e) === 'tm/not-found')
    await assert.rejects(store.getMember({slug: 'BAD SLUG'}), (e: unknown) => errorCode(e) === 'tm/invalid-request')
    await writeFile(tmPath, serializeTeammateMd({name: slug, title: 'Review Buddy', summary: 's', version: '0.1.0', hue: 'mist', tags: []}, '# R\n'), 'utf8')
    await writeFile(join(rootDir, 'teammates', slug, 'resources.yaml'), 'resources: 42', 'utf8')
    const d2 = await store.getMember({slug})
    assert.ok(d2.validationWarnings.length >= 1)
    store.dispose()
  })
  test('loop exhaustion returns null when every snapshot candidate is broken or empty', async () => {
    const {slug, ctx, rootDir, store} = await seed()
    const p = pathsFor(ctx)
    await rm(p.versionDir(slug, '0.1.0'), {recursive: true, force: true})
    await rm(p.versionDir(slug, '0.2.0'), {recursive: true, force: true})
    await writeSnapshotDir(p.versionDir(slug, '0.3.0'), {'TEAMMATE.md': new TextEncoder().encode('bad: [yaml')}, {version: '0.3.0'})
    ctx.readModel.teammates.delete(slug)
    await writeFile(join(rootDir, 'teammates', slug, 'TEAMMATE.md'), 'broken front matter', 'utf8')
    await assert.rejects(store.getMember({slug}), (e: unknown) => errorCode(e) === 'tm/invalid-spec')
    store.dispose()
  })
})
