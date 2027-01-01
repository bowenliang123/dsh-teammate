import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson, hashTree, readJsonFile, readTreeFromDir, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {parseTeammateMd, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {TeammateStore} from '../../src/host/store'
import {pathsFor, readActiveVersionMeta, saveDraftBundle, saveSessionBinding, type StoreChangeEvent, type StoreContext} from '../../src/host/storeCore'
import {
  acceptDraft,
  assertDraftSizeLimits,
  computeActiveDraftChangesForSession,
  deleteDraftPath,
  discardDraft,
  ensureActiveDraftForSession,
  isSlugUsedByOtherCreateDraft,
  readDraftTargetText,
  writeDraftPath,
} from '../../src/host/storeDrafts'
import {getDraftDetail, registerSessionRecord} from '../../src/host/storeRecords'
import type {TeamMateApi} from '../../src/shared/api'
import type {DraftMeta, SessionBinding} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const dec = (b: Uint8Array | undefined): string => (b === undefined ? '' : new TextDecoder().decode(b))
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) await rm(dir, {recursive: true, force: true})
})

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-drafts-'))
  tempDirs.push(dir)
  return dir
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  )
}

async function expectCode(input: Promise<unknown> | (() => unknown), code: string): Promise<void> {
  let caught: unknown = null
  try {
    const p = typeof input === 'function' ? input() : input
    await p
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof StoreError, `Expected StoreError ${code}`)
  assert.equal(caught.code, code)
}

async function reg(
  ctx: StoreContext,
  req: {sessionId: string; tmSlug: string; kind: 'training' | 'chat'; purpose?: 'train' | 'create'; title: string; activeDraftId?: string},
): Promise<SessionBinding> {
  const r = await registerSessionRecord(ctx, req, {now: ctx.now, hasActive: s => ctx.readModel.teammates.has(s), isLive: () => false})
  return r.binding
}

async function seedEnv(opts?: {rand?: () => string}): Promise<{store: TeammateStore; ctx: StoreContext & {events: StoreChangeEvent[]}; slug: string}> {
  const root = await makeRoot()
  const store = new TeammateStore(root, opts?.rand !== undefined ? {rand: opts.rand} : {})
  await store.init()
  const slug = (await store.createQuick({title: 'Base Reviewer', summary: 'Reviews code'})).slug
  const p = pathsFor(store.ctx)
  const baseSnap = await readTreeFromDir(p.versionTreeDir(slug, '0.1.0'))
  const merged: CapabilityTree = {...baseSnap, 'prompts/10-shared.md': enc('# Shared\nBase shared text\n'), 'context/base.md': enc('Base context body\n')}
  await syncWorkingDir(p.teammateDir(slug), merged)
  await rm(p.versionDir(slug, '0.1.0'), {recursive: true, force: true})
  await writeSnapshotDir(p.versionDir(slug, '0.1.0'), merged, {version: '0.1.0', createdAt: 1, note: '', origin: 'init'})
  await store.rebuildReadModel()
  const evArr: StoreChangeEvent[] = []
  const baseCtx = store.ctx
  const trackedCtx: StoreContext = {
    ...baseCtx,
    emit: ev => {
      evArr.push(ev)
    },
  }
  return {store, ctx: Object.assign(trackedCtx, {events: evArr}), slug}
}

const makeMeta = (over: Partial<DraftMeta> = {}): DraftMeta => ({
  id: 'manual-draft',
  kind: 'train',
  tmSlug: 'alpha',
  title: 'Manual draft',
  sourceSessionId: null,
  sourceSessionTitle: null,
  baseVersion: '0.1.0',
  createdAt: 1,
  updatedAt: 2,
  ...over,
})

describe('storeDrafts write, delete and draft lifecycle', () => {
  test('writeDraftPath reuses active draft, applies all unit kinds, updates read model and returns resolved paths', async () => {
    const {ctx, slug} = await seedEnv()
    await expectCode(() => writeDraftPath(ctx, 'unbound-sess', 'context/a.md', 'x'), 'tm/not-found')
    await reg(ctx, {sessionId: 'chat-s', tmSlug: slug, kind: 'chat', title: 'Chat'})
    await expectCode(() => writeDraftPath(ctx, 'chat-s', 'context/a.md', 'x'), 'tm/invalid-request')
    await reg(ctx, {sessionId: 's-train', tmSlug: slug, kind: 'training', title: 'Train session'})
    const r1 = await writeDraftPath(ctx, 's-train', 'prompts/topic.md', '# Topic\nFirst prompt body\n', 'reason one', 'My draft title')
    expect(r1.title).toBe('My draft title')
    expect(r1.paths.length).toBe(1)
    expect(r1.paths.at(0) ?? '').toMatch(/^prompts\/\d+-topic\.md$/)
    expect(r1.changedLabels.length).toBe(1)
    expect(r1.itemCount).toBe(1)
    const r2 = await writeDraftPath(ctx, 's-train', 'context/rule.md', 'Rule body\n')
    expect(r2.draftId).toBe(r1.draftId)
    expect(r2.title).toBe('My draft title')
    expect((await writeDraftPath(ctx, 's-train', 'context/rule.md', 'Rule body v2\n', undefined, 'Renamed draft')).title).toBe('Renamed draft')
    expect((await writeDraftPath(ctx, 's-train', 'skills/pdf-tools/SKILL.md', '---\nname: pdf-tools\ndescription: PDF helper\n---\nBody\n')).paths).toEqual(['skills/pdf-tools/SKILL.md'])
    expect(
      (await writeDraftPath(ctx, 's-train', 'resources.yaml', serializeResourcesYaml([{name: 'doc', kind: 'url', target: 'https://example.com', usage: 'ref', mode: 'on-demand', bundled: false}])))
        .paths,
    ).toEqual(['resources.yaml'])
    expect((await writeDraftPath(ctx, 's-train', 'permissions.yaml', 'version: 1\ntools:\n  allow:\n    - read\n')).paths).toEqual(['permissions.yaml'])
    const tmRaw = await readFile(join(pathsFor(ctx).teammateDir(slug), 'TEAMMATE.md'), 'utf8')
    expect((await writeDraftPath(ctx, 's-train', 'TEAMMATE.md', tmRaw.replace('hue: mist', 'hue: rosewood'))).paths).toEqual(['TEAMMATE.md'])
    const closeIdx = tmRaw.indexOf('---', 4)
    const bodyOnlyTm = `${tmRaw.slice(0, closeIdx + 3)}\nUpdated resume paragraph\n`
    await writeDraftPath(ctx, 's-train', 'TEAMMATE.md', bodyOnlyTm)
    expect((await writeDraftPath(ctx, 's-train', 'avatar.svg', '<svg>new</svg>')).paths).toEqual(['avatar.svg'])
    expect((await deleteDraftPath(ctx, 's-train', 'skills/pdf-tools')).paths.length).toBe(1)
    expect((await deleteDraftPath(ctx, 's-train', 'context/base.md')).paths).toEqual(['context/base.md'])
    await deleteDraftPath(ctx, 's-train', 'prompts/topic.md')
    const detail = await computeActiveDraftChangesForSession(ctx, 's-train')
    expect(detail).not.toBe(null)
    expect(detail?.stats.itemCount).toBe(detail?.items.length)
    expect(detail?.items.some(i => i.changeKey === 'context:rule')).toBe(true)
    expect(ctx.readModel.draftSummaries.get(r1.draftId)?.id).toBe(r1.draftId)
    expect(ctx.events).toContainEqual({topics: ['drafts', 'transcript', 'teammates'], id: slug, sessionId: 's-train'})
    expect((await writeDraftPath(ctx, 's-train', 'context/base.md', 'Base context body\n')).paths).toEqual(['context/base.md'])
  })

  test('writeDraftPath size caps, draft id allocation collisions, dangling activeDraftId and role guards', async () => {
    const {ctx, slug, store} = await seedEnv({rand: () => 'fixed'})
    for (const id of ['s-1', 's-2', 's-3']) await reg(ctx, {sessionId: id, tmSlug: slug, kind: 'training', title: `Train ${id}`})
    const m1 = await ensureActiveDraftForSession(ctx, 's-1', 'Custom A')
    expect(m1.id).toBe('draft-fixed')
    const m1b = await ensureActiveDraftForSession(ctx, 's-1')
    expect(m1b.id).toBe('draft-fixed')
    expect(m1b.title).toBe('Custom A')
    expect((await ensureActiveDraftForSession(ctx, 's-2', '  ')).id).toBe('draft-fixed-2')
    expect((await ensureActiveDraftForSession(ctx, 's-3')).id).toBe('draft-fixed-3')
    expect((await writeDraftPath(ctx, 's-2', 'context/extra.md', 'Extra')).draftId).toBe('draft-fixed-2')
    await expectCode(() => ensureActiveDraftForSession(ctx, '../bad'), 'tm/invalid-request')
    await expectCode(() => writeDraftPath(ctx, 's-1', 'context/big.md', 'x'.repeat(262145)), 'tm/too-large')
    assertDraftSizeLimits({'a.txt': enc('12345')})
    assert.throws(() => {
      assertDraftSizeLimits({'a.txt': enc('12345')}, 2)
    }, StoreError)
    const emptyTitleBinding: SessionBinding = {
      sessionId: 's-empty-title',
      tmSlug: slug,
      kind: 'training',
      purpose: 'train',
      title: '',
      activeDraftId: null,
      acceptedVersions: [],
      createdAt: 1,
      lastActivityAt: 1,
    }
    await saveSessionBinding(ctx, emptyTitleBinding)
    expect((await ensureActiveDraftForSession(ctx, 's-empty-title')).title).toBe('Untitled draft')
    await reg(ctx, {sessionId: 's-dangling', tmSlug: slug, kind: 'training', title: 'Dangling', activeDraftId: 'missing-draft'})
    expect((await writeDraftPath(ctx, 's-dangling', 'context/new.md', 'New')).draftId).not.toBe('missing-draft')
    await expectCode(
      () => writeDraftPath(ctx, 's-1', 'TEAMMATE.md', serializeTeammateMd({name: 'renamed-name', title: 'T', summary: 'S', version: '0.1.0', hue: 'mist', tags: []}, 'B\n')),
      'tm/invalid-spec',
    )
    await expectCode(() => writeDraftPath(ctx, 's-1', '../escape.md', 'x'), 'tm/invalid-request')
    await expectCode(() => deleteDraftPath(ctx, 's-1', 'TEAMMATE.md'), 'tm/invalid-request')
    await store.deleteMember({slug})
    await expectCode(() => writeDraftPath(ctx, 's-1', 'context/a.md', 'x'), 'tm/invalid-request')
  })

  test('draft id fallback when rand has no alphanumeric chars and default title used', async () => {
    const {ctx, slug} = await seedEnv({rand: () => '!!!'})
    await reg(ctx, {sessionId: 's-r', tmSlug: slug, kind: 'training', title: 'Train R'})
    const m = await ensureActiveDraftForSession(ctx, 's-r')
    expect(m.id).toBe('draft-new')
    expect(m.title).toBe('Train R')
  })

  test('computeActiveDraftChangesForSession and readDraftTargetText branch coverage', async () => {
    const {ctx, slug} = await seedEnv()
    await expectCode(() => computeActiveDraftChangesForSession(ctx, 'a/b'), 'tm/invalid-request')
    expect(await computeActiveDraftChangesForSession(ctx, 'no-session')).toBe(null)
    await reg(ctx, {sessionId: 's-chat', tmSlug: slug, kind: 'chat', title: 'Chat'})
    expect(await computeActiveDraftChangesForSession(ctx, 's-chat')).toBe(null)
    await reg(ctx, {sessionId: 's-empty', tmSlug: slug, kind: 'training', title: 'Empty'})
    expect(await computeActiveDraftChangesForSession(ctx, 's-empty')).toBe(null)
    await reg(ctx, {sessionId: 's-ghost', tmSlug: slug, kind: 'training', title: 'Ghost', activeDraftId: 'ghost-draft'})
    expect(await computeActiveDraftChangesForSession(ctx, 's-ghost')).toBe(null)
    await expectCode(() => readDraftTargetText(ctx, 'no-session', 'TEAMMATE.md'), 'tm/not-found')
    await expectCode(() => readDraftTargetText(ctx, 's-empty', 'TEAMMATE.md'), 'tm/not-found')
    await expectCode(() => readDraftTargetText(ctx, 's-ghost', 'TEAMMATE.md'), 'tm/not-found')
    const w = await writeDraftPath(ctx, 's-empty', 'prompts/custom-block.md', '# Custom\nDraft custom body\n')
    const assignedPath = w.paths.at(0) ?? ''
    expect(assignedPath).not.toBe('')
    const exact = await readDraftTargetText(ctx, 's-empty', assignedPath)
    expect(exact.path).toBe(assignedPath)
    expect(exact.content).toContain('Draft custom body')
    expect((await readDraftTargetText(ctx, 's-empty', 'prompts/custom-block.md')).content).toContain('Draft custom body')
    expect((await readDraftTargetText(ctx, 's-empty', 'prompts/99-custom-block.md')).path).toBe(assignedPath)
    expect((await readDraftTargetText(ctx, 's-empty', 'TEAMMATE.md')).content).toContain('name:')
    await expectCode(() => readDraftTargetText(ctx, 's-empty', 'prompts/no-such-prompt.md'), 'tm/not-found')
    await expectCode(() => readDraftTargetText(ctx, 's-empty', 'prompts/notes.txt'), 'tm/invalid-request')
    await expectCode(() => readDraftTargetText(ctx, 's-empty', 'context/absent-file.md'), 'tm/not-found')
    await expectCode(() => readDraftTargetText(ctx, 's-empty', '../outside.md'), 'tm/invalid-request')
    await reg(ctx, {sessionId: 's-create', tmSlug: '', kind: 'training', purpose: 'create', title: 'Guide'})
    await writeDraftPath(ctx, 's-create', 'context/guide-intro.md', 'Create context')
    expect((await readDraftTargetText(ctx, 's-create', 'context/guide-intro.md')).content).toBe('Create context')
  })

  test('create draft slug assignment updates meta.tmSlug and rejects slug conflicts', async () => {
    const {ctx, slug} = await seedEnv()
    expect(await isSlugUsedByOtherCreateDraft(ctx, 'self', '')).toBe(false)
    await reg(ctx, {sessionId: 'c-1', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create 1'})
    await reg(ctx, {sessionId: 'c-2', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create 2'})
    const tmNew = serializeTeammateMd({name: 'brand-new-bot', title: 'Brand New', summary: 'S', version: '0.1.0', hue: 'mist', tags: []}, 'Brand body\n')
    const w1 = await writeDraftPath(ctx, 'c-1', 'TEAMMATE.md', tmNew)
    expect(w1.tmSlug).toBe('brand-new-bot')
    expect(await isSlugUsedByOtherCreateDraft(ctx, 'other', 'brand-new-bot')).toBe(true)
    expect(await isSlugUsedByOtherCreateDraft(ctx, w1.draftId, 'brand-new-bot')).toBe(false)
    await expectCode(
      () => writeDraftPath(ctx, 'c-2', 'TEAMMATE.md', serializeTeammateMd({name: 'brand-new-bot', title: 'Other', summary: 'S', version: '0.1.0', hue: 'mist', tags: []}, 'Other\n')),
      'tm/slug-exists',
    )
    await expectCode(
      () => writeDraftPath(ctx, 'c-2', 'TEAMMATE.md', serializeTeammateMd({name: slug, title: 'Existing', summary: 'S', version: '0.1.0', hue: 'mist', tags: []}, 'X\n')),
      'tm/slug-exists',
    )
    expect(
      (await writeDraftPath(ctx, 'c-1', 'TEAMMATE.md', serializeTeammateMd({name: 'brand-new-bot', title: 'Brand Newer', summary: 'S', version: '0.1.0', hue: 'mist', tags: []}, 'Updated body\n')))
        .tmSlug,
    ).toBe('brand-new-bot')
  })
})

describe('storeDrafts acceptDraft and discardDraft transactions', () => {
  test('partial accept, changeKeys intersection, nothing-selected and version guards', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-a', tmSlug: slug, kind: 'training', title: 'Train A'})
    await writeDraftPath(ctx, 's-a', 'context/one.md', 'One draft body')
    await writeDraftPath(ctx, 's-a', 'context/two.md', 'Two draft body')
    const draftId = (await computeActiveDraftChangesForSession(ctx, 's-a'))?.meta.id ?? ''
    await expectCode(() => acceptDraft(ctx, {draftId: 'missing-d'}), 'tm/not-found')
    await expectCode(() => acceptDraft(ctx, {draftId: '../bad'}), 'tm/invalid-request')
    await expectCode(() => acceptDraft(ctx, {draftId, changeKeys: []}), 'tm/nothing-selected')
    await expectCode(() => acceptDraft(ctx, {draftId, changeKeys: ['context:absent']}), 'tm/nothing-selected')
    await expectCode(() => acceptDraft(ctx, {draftId, newVersion: 'abc'}), 'tm/invalid-request')
    await expectCode(() => acceptDraft(ctx, {draftId, newVersion: '0.1.0'}), 'tm/version-exists')
    await expectCode(() => acceptDraft(ctx, {draftId, newVersion: '0.0.5'}), 'tm/version-exists')
    const p = pathsFor(ctx)
    await writeSnapshotDir(p.versionDir(slug, '0.7.0'), {'TEAMMATE.md': enc('dummy')}, {version: '0.7.0'})
    await expectCode(() => acceptDraft(ctx, {draftId, newVersion: '0.7.0'}), 'tm/version-exists')
    const partial = await acceptDraft(ctx, {draftId, changeKeys: ['context:one', 'context:one', 'context:absent'], newVersion: '0.3.0'})
    expect(partial.version).toBe('0.3.0')
    expect(partial.draftDeleted).toBe(false)
    expect(partial.remainingChangeCount).toBe(1)
    expect(await exists(join(p.teammateDir(slug), 'context', 'one.md'))).toBe(true)
    expect(await exists(join(p.teammateDir(slug), 'context', 'two.md'))).toBe(false)
    expect(ctx.readModel.sessionBindings.get('s-a')?.activeDraftId).toBe(draftId)
    const allRest = await acceptDraft(ctx, {draftId, changeKeys: undefined})
    expect(allRest.draftDeleted).toBe(true)
    expect(allRest.remainingChangeCount).toBe(0)
    expect(ctx.events.at(-1)).toEqual({topics: ['teammates', 'drafts', 'versions', 'sessions'], id: slug})
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'empty-overlay-draft', tmSlug: slug}), overlay: {}})
    await expectCode(() => acceptDraft(ctx, {draftId: 'empty-overlay-draft'}), 'tm/nothing-selected')
    await reg(ctx, {sessionId: 's-del-member', tmSlug: slug, kind: 'training', title: 'Del member draft'})
    await writeDraftPath(ctx, 's-del-member', 'context/dm.md', 'Draft on member to delete')
    const dmDraftId = (await computeActiveDraftChangesForSession(ctx, 's-del-member'))?.meta.id ?? ''
    await rm(pathsFor(ctx).teammateDir(slug), {recursive: true, force: true})
    await expectCode(() => acceptDraft(ctx, {draftId: dmDraftId}), 'tm/not-found')
  })

  test('parallel partial accept never reverts sibling draft and flags per-unit overlap', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-d1', tmSlug: slug, kind: 'training', title: 'D1 session'})
    await reg(ctx, {sessionId: 's-d2', tmSlug: slug, kind: 'training', title: 'D2 session'})
    const d1w = await writeDraftPath(ctx, 's-d1', 'context/d1-accepted.md', 'D1 accepted rule')
    await writeDraftPath(ctx, 's-d1', 'prompts/shared.md', 'D1 shared prompt text')
    await writeDraftPath(ctx, 's-d1', 'context/d1-remaining.md', 'D1 remaining note')
    const d2w = await writeDraftPath(ctx, 's-d2', 'prompts/shared.md', 'D2 shared prompt text')
    await writeDraftPath(ctx, 's-d2', 'context/d2-only.md', 'D2 own context')
    expect(d1w.draftId).not.toBe(d2w.draftId)
    const acc = await acceptDraft(ctx, {draftId: d1w.draftId, changeKeys: ['context:d1-accepted', 'prompt:shared'], note: 'partial D1'})
    expect(acc.version).toBe('0.2.0')
    expect(acc.draftDeleted).toBe(false)
    expect(acc.remainingChangeCount).toBe(1)
    const d2Detail = await getDraftDetail(ctx, d2w.draftId)
    expect(d2Detail.currentVersion).toBe('0.2.0')
    expect(d2Detail.meta.baseVersion).toBe('0.1.0')
    const changeKeys = d2Detail.items.map(i => i.changeKey)
    expect(changeKeys).toContain('prompt:shared')
    expect(changeKeys).toContain('context:d2-only')
    expect(changeKeys).not.toContain('context:d1-accepted')
    const sharedItem = d2Detail.items.find(i => i.changeKey === 'prompt:shared')
    expect(sharedItem?.overlap).toBe(true)
    expect(sharedItem?.currentText).toContain('D1 shared prompt text')
    expect(sharedItem?.targetText).toContain('D2 shared prompt text')
    expect(d2Detail.stats.overlapCount).toBe(1)
    expect((await readDraftTargetText(ctx, 's-d2', 'prompts/shared.md')).content).toContain('D2 shared prompt text')
    expect(await readFile(join(pathsFor(ctx).teammateDir(slug), 'context', 'd1-accepted.md'), 'utf8')).toContain('D1 accepted rule')
    const d1Detail = await getDraftDetail(ctx, d1w.draftId)
    expect(d1Detail.items.map(i => i.changeKey)).toEqual(['context:d1-remaining'])
    expect(ctx.readModel.sessionBindings.get('s-d2')?.activeDraftId).toBe(d2w.draftId)
  })

  test('full accept deletes draft, clears activeDraftId, records acceptedVersions and next round uses new baseVersion', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-m', tmSlug: slug, kind: 'training', title: 'Multi round'})
    await writeDraftPath(ctx, 's-m', 'context/r1.md', 'Round one rule')
    const d1 = (await computeActiveDraftChangesForSession(ctx, 's-m'))?.meta.id ?? ''
    const r1 = await acceptDraft(ctx, {draftId: d1, note: 'first publish'})
    expect(r1).toEqual({version: '0.2.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: slug, slug})
    expect(await exists(pathsFor(ctx).draftMetaFile(d1))).toBe(false)
    const b1 = ctx.readModel.sessionBindings.get('s-m')
    expect(b1?.activeDraftId).toBe(null)
    expect(b1?.acceptedVersions).toEqual(['0.2.0'])
    expect((await readActiveVersionMeta(ctx, slug))?.front.version).toBe('0.2.0')
    expect(await computeActiveDraftChangesForSession(ctx, 's-m')).toBe(null)
    await writeDraftPath(ctx, 's-m', 'context/r2.md', 'Round two rule')
    const d2Meta = (await computeActiveDraftChangesForSession(ctx, 's-m'))?.meta
    expect(d2Meta?.baseVersion).toBe('0.2.0')
    const r2 = await acceptDraft(ctx, {draftId: d2Meta?.id ?? ''})
    expect(r2.version).toBe('0.3.0')
    expect(ctx.readModel.sessionBindings.get('s-m')?.acceptedVersions).toEqual(['0.3.0', '0.2.0'])
    const p = pathsFor(ctx)
    const snapMeta = await readJsonFile<Record<string, unknown>>(p.versionMetaFile(slug, '0.2.0'))
    expect(snapMeta.origin).toBe('publish')
    expect(snapMeta.sourceSessionId).toBe('s-m')
    expect(snapMeta.note).toBe('first publish')
    const snapTree = await readTreeFromDir(p.versionTreeDir(slug, '0.2.0'))
    expect(snapMeta.treeHash).toBe(hashTree(snapTree))
    expect(parseTeammateMd(dec(snapTree['TEAMMATE.md'])).front.version).toBe('0.2.0')
  })

  test('overlay pruning on external identical edit drops satisfied unselected units', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-prune', tmSlug: slug, kind: 'training', title: 'Prune session'})
    await writeDraftPath(ctx, 's-prune', 'context/alpha-u.md', 'Alpha draft target')
    await writeDraftPath(ctx, 's-prune', 'context/beta-u.md', 'Beta draft target')
    const draftId = (await computeActiveDraftChangesForSession(ctx, 's-prune'))?.meta.id ?? ''
    await writeFile(join(pathsFor(ctx).teammateDir(slug), 'context', 'beta-u.md'), 'Beta draft target')
    const res = await acceptDraft(ctx, {draftId, changeKeys: ['context:alpha-u']})
    expect(res.draftDeleted).toBe(true)
    expect(res.remainingChangeCount).toBe(0)
  })

  test('acceptDraft handles sourceSessionId null, disk-only referencing sessions, and missing session on disk', async () => {
    const {ctx, slug} = await seedEnv()
    const p = pathsFor(ctx)
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'd-null-src', tmSlug: slug, sourceSessionId: null}), overlay: {'context:ns': {deleted: false, kind: 'context', text: 'null src'}}})
    await reg(ctx, {sessionId: 's-active-ref', tmSlug: slug, kind: 'training', title: 'Active ref', activeDraftId: 'd-null-src'})
    const r = await acceptDraft(ctx, {draftId: 'd-null-src'})
    expect(r.draftDeleted).toBe(true)
    expect(ctx.readModel.sessionBindings.get('s-active-ref')?.activeDraftId).toBe(null)
    expect(ctx.readModel.sessionBindings.get('s-active-ref')?.acceptedVersions).toEqual([r.version])
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'd-ghost-src', tmSlug: slug, sourceSessionId: 'ghost-session-id'}), overlay: {'context:gs': {deleted: false, kind: 'context', text: 'ghost src'}}})
    await atomicWriteJson(p.sessionFile('ghost-session-id'), {bad: 'invalid binding'})
    const r2 = await acceptDraft(ctx, {draftId: 'd-ghost-src', note: ''})
    expect(r2.draftDeleted).toBe(true)
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'd-empty-lock-1', tmSlug: '', sourceSessionId: null}), overlay: {}})
    await discardDraft(ctx, 'd-empty-lock-1')
    expect(await exists(p.draftDir('d-empty-lock-1'))).toBe(false)
  })

  test('discardDraft removes draft and clears all referencing bindings including disk-only sessions', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-disc', tmSlug: slug, kind: 'training', title: 'Discard me'})
    await reg(ctx, {sessionId: 's-keep', tmSlug: slug, kind: 'training', title: 'Keep me'})
    await writeDraftPath(ctx, 's-disc', 'context/x.md', 'Draft X')
    const draftId = (await computeActiveDraftChangesForSession(ctx, 's-disc'))?.meta.id ?? ''
    await reg(ctx, {sessionId: 's-other-ref', tmSlug: slug, kind: 'training', title: 'Other ref', activeDraftId: draftId})
    const p = pathsFor(ctx)
    await atomicWriteJson(p.sessionFile('disk-only-sess'), {
      sessionId: 'disk-only-sess',
      tmSlug: slug,
      kind: 'training',
      purpose: 'train',
      title: 'Disk',
      activeDraftId: draftId,
      acceptedVersions: [],
      createdAt: 1,
      lastActivityAt: 2,
    })
    await atomicWriteJson(join(p.sessionsRoot, 'bad name.json'), {sessionId: 'bad name', activeDraftId: draftId})
    await atomicWriteJson(p.sessionFile('unrelated-sess'), {
      sessionId: 'unrelated-sess',
      tmSlug: slug,
      kind: 'training',
      purpose: 'train',
      title: 'U',
      activeDraftId: null,
      acceptedVersions: [],
      createdAt: 1,
      lastActivityAt: 2,
    })
    await atomicWriteJson(p.sessionFile('broken-ref-sess'), {broken: true})
    const out = await discardDraft(ctx, draftId)
    expect(out).toEqual({discarded: true, tmSlug: slug})
    expect(ctx.events.at(-1)).toEqual({topics: ['drafts', 'sessions', 'teammates'], id: slug})
    expect(await exists(p.draftDir(draftId))).toBe(false)
    expect(ctx.readModel.sessionBindings.get('s-disc')?.activeDraftId).toBe(null)
    expect(ctx.readModel.sessionBindings.get('s-other-ref')?.activeDraftId).toBe(null)
    expect(ctx.readModel.sessionBindings.get('s-keep')?.activeDraftId).toBe(null)
    const diskBinding = JSON.parse(await readFile(p.sessionFile('disk-only-sess'), 'utf8')) as Record<string, unknown>
    expect(diskBinding.activeDraftId).toBe(null)
    expect(diskBinding.lastActivityAt).not.toBe(2)
    await expectCode(() => discardDraft(ctx, draftId), 'tm/not-found')
    await expectCode(() => discardDraft(ctx, 'a/b'), 'tm/invalid-request')
  })

  test('concurrent accept and discard on same draft serialize cleanly and mutex drains to zero', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 's-conc', tmSlug: slug, kind: 'training', title: 'Concurrent'})
    await writeDraftPath(ctx, 's-conc', 'context/c.md', 'Concurrent context')
    const draftId = (await computeActiveDraftChangesForSession(ctx, 's-conc'))?.meta.id ?? ''
    const settled = await Promise.allSettled([acceptDraft(ctx, {draftId}), discardDraft(ctx, draftId)])
    for (const s of settled) {
      if (s.status === 'rejected') {
        assert.ok(s.reason instanceof StoreError)
        assert.equal(s.reason.code, 'tm/not-found')
      }
    }
    expect(await exists(pathsFor(ctx).draftDir(draftId))).toBe(false)
    expect(ctx.mutex.size()).toBe(0)
  })

  test('create-purpose accept creates v0.1.0 package, converts binding and handles partial or conflict cases', async () => {
    const {ctx, slug} = await seedEnv()
    await reg(ctx, {sessionId: 'cs-1', tmSlug: '', kind: 'training', purpose: 'create', title: 'Guided create'})
    const tmRaw = serializeTeammateMd({name: 'guided-newcomer', title: 'Guided Newcomer', summary: 'Fresh bot', version: '0.1.0', hue: 'celadon', tags: ['new']}, 'Guided resume body\n')
    await writeDraftPath(ctx, 'cs-1', 'TEAMMATE.md', tmRaw)
    await writeDraftPath(ctx, 'cs-1', 'prompts/custom.md', '# Custom prompt\nBody for guided bot\n')
    await writeDraftPath(ctx, 'cs-1', 'context/notes.md', 'Extra note left unselected')
    const draftId = (await computeActiveDraftChangesForSession(ctx, 'cs-1'))?.meta.id ?? ''
    const part = await acceptDraft(ctx, {draftId, changeKeys: ['profile:field:title', 'profile:field:summary', 'profile:field:hue', 'profile:field:tags']})
    expect(part.version).toBe('0.1.0')
    expect(part.slug).toBe('guided-newcomer')
    expect(part.draftDeleted).toBe(false)
    expect(part.remainingChangeCount).toBeGreaterThan(0)
    const bAfterPart = ctx.readModel.sessionBindings.get('cs-1')
    expect(bAfterPart?.tmSlug).toBe('guided-newcomer')
    expect(bAfterPart?.kind).toBe('training')
    expect(bAfterPart?.purpose).toBe('train')
    expect(bAfterPart?.activeDraftId).toBe(draftId)
    const survivingDetail = await getDraftDetail(ctx, draftId)
    expect(survivingDetail.items.length).toBe(part.remainingChangeCount)
    const createdTm = await readFile(join(pathsFor(ctx).teammateDir('guided-newcomer'), 'TEAMMATE.md'), 'utf8')
    expect(parseTeammateMd(createdTm).front.name).toBe('guided-newcomer')
    expect(parseTeammateMd(createdTm).front.version).toBe('0.1.0')
    expect((await computeActiveDraftChangesForSession(ctx, 'cs-1'))?.meta.id).toBe(draftId)
    expect(survivingDetail.currentVersion).toBe('0.1.0')
    const rest = await acceptDraft(ctx, {draftId, note: 'finish create'})
    expect(rest.version).toBe('0.2.0')
    expect(rest.draftDeleted).toBe(true)
    expect(ctx.readModel.sessionBindings.get('cs-1')?.activeDraftId).toBe(null)
    await reg(ctx, {sessionId: 'cs-2', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create default version'})
    await writeDraftPath(ctx, 'cs-2', 'TEAMMATE.md', serializeTeammateMd({name: 'second-bot', title: 'Second Bot', summary: 'S2', version: '0.1.0', hue: 'moss', tags: []}, 'Body\n'))
    const dSecond = (await computeActiveDraftChangesForSession(ctx, 'cs-2'))?.meta.id ?? ''
    const fullSecond = await acceptDraft(ctx, {draftId: dSecond})
    expect(fullSecond.version).toBe('0.1.0')
    expect(fullSecond.draftDeleted).toBe(true)
    await reg(ctx, {sessionId: 'cs-empty-slug', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create empty meta slug'})
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'create-empty-slug-draft', kind: 'create', tmSlug: '', baseVersion: null, sourceSessionId: 'cs-empty-slug'}),
      overlay: {'profile:field:title': {deleted: false, kind: 'profile-field', hasValue: true, value: 'From Starter'}},
    })
    await saveSessionBinding(ctx, {...(ctx.readModel.sessionBindings.get('cs-empty-slug') ?? makeSessionFallback('cs-empty-slug')), activeDraftId: 'create-empty-slug-draft'})
    const emptySlugRes = await acceptDraft(ctx, {draftId: 'create-empty-slug-draft'})
    expect(emptySlugRes.slug).toBe('new-teammate')
    await expectCode(() => acceptDraft(ctx, {draftId: 'non-existent-create-draft'}), 'tm/not-found')
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'bad-slug-create-draft', kind: 'create', tmSlug: 'BAD SLUG', baseVersion: null}),
      overlay: {'profile:field:summary': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Summary override long enough'}},
    })
    await expectCode(() => acceptDraft(ctx, {draftId: 'bad-slug-create-draft'}), 'tm/invalid-request')
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'existing-slug-create-draft', kind: 'create', tmSlug: slug, baseVersion: null}),
      overlay: {'profile:field:title': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Other'}},
    })
    await expectCode(() => acceptDraft(ctx, {draftId: 'existing-slug-create-draft'}), 'tm/slug-exists')
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'other-open-create-draft', kind: 'create', tmSlug: 'third-bot', baseVersion: null}), overlay: {}})
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'accept-conflict-other-draft', kind: 'create', tmSlug: 'third-bot', baseVersion: null}),
      overlay: {'profile:field:title': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Third'}},
    })
    await expectCode(() => acceptDraft(ctx, {draftId: 'accept-conflict-other-draft'}), 'tm/slug-exists')
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'create-bad-ver', kind: 'create', tmSlug: 'ver-bot', baseVersion: null}),
      overlay: {'profile:field:summary': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Valid summary'}},
    })
    await expectCode(() => acceptDraft(ctx, {draftId: 'create-bad-ver', newVersion: 'bad-ver'}), 'tm/invalid-request')
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'create-existing-ver', kind: 'create', tmSlug: 'ver-bot-two', baseVersion: null}),
      overlay: {'profile:field:summary': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Valid summary'}},
    })
    const pv = pathsFor(ctx)
    await mkdir(pv.versionDir('ver-bot-two', '0.1.0'), {recursive: true})
    await expectCode(() => acceptDraft(ctx, {draftId: 'create-existing-ver'}), 'tm/version-exists')
    expect(slug).not.toBe('guided-newcomer')
  })
})

function makeSessionFallback(id: string): SessionBinding {
  return {sessionId: id, tmSlug: '', kind: 'training', purpose: 'create', title: 'Fallback', activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 2}
}

type MilestoneOneApi = Pick<TeamMateApi, Exclude<keyof TeamMateApi, 'importFromHostFolder' | 'exportToHostFolder'>>

describe('TeammateStore Task 8 draft delegates and MilestoneOneApi conformance', () => {
  test('store conforms structurally to TeamMateApi minus import/export host folder methods and delegates draft calls', async () => {
    const {store, ctx, slug} = await seedEnv()
    const api: MilestoneOneApi = store
    expect(api).toBe(store)
    await store.registerSession({sessionId: 'ms-train', tmSlug: slug, kind: 'training', title: 'Milestone train'})
    const w = await store.writeDraftForSession('ms-train', 'context/ms.md', 'Milestone context body', 'why', 'Milestone draft')
    expect(w.title).toBe('Milestone draft')
    const wDel = await store.deleteDraftForSession('ms-train', 'context/other-ms.md', 'cleanup')
    expect(wDel.draftId).toBe(w.draftId)
    await store.writeDraftForSession('ms-train', 'context/ms2.md', 'More context body')
    expect((await store.listActiveDraftForSession('ms-train'))?.meta.id).toBe(w.draftId)
    expect((await store.computeActiveDraftChangesForSession('ms-train'))?.meta.id).toBe(w.draftId)
    expect((await store.readDraftPathForSession('ms-train', 'context/ms.md')).content).toContain('Milestone context body')
    const ensured = await store.ensureActiveDraftForSession('ms-train', 'Ensured title')
    expect(ensured.title).toBe('Ensured title')
    const turnDraft = await store.startDraftForTurn('ms-train', 'Turn title')
    expect(turnDraft.id).toBe(w.draftId)
    const viaApi = await api.acceptDraft({draftId: w.draftId, changeKeys: ['context:ms']})
    expect(viaApi.version).toBe('0.2.0')
    expect(viaApi.draftDeleted).toBe(false)
    const viaStore = await store.acceptDraft({draftId: w.draftId})
    expect(viaStore.draftDeleted).toBe(true)
    const draft2 = await store.ensureActiveDraftForSession('ms-train')
    await store.writeDraftForSession('ms-train', 'context/discard-me.md', 'Discard me body')
    const disc = await store.discardDraft({draftId: draft2.id})
    expect(disc.discarded).toBe(true)
    expect(ctx.readModel.sessionBindings.get('ms-train')?.activeDraftId).toBe(null)
    const draft3 = await store.writeDraftForSession('ms-train', 'context/api-discard.md', 'Api discard body')
    const discApi = await api.discardDraft({draftId: draft3.draftId})
    expect(discApi).toEqual({discarded: true, tmSlug: slug})
    expect(api.getDraft).toBeDefined()
    await expectCode(() => api.getDraft({draftId: 'missing-api-draft'}), 'tm/not-found')
    expect(api.listTasks).toBeDefined()
  })
})
