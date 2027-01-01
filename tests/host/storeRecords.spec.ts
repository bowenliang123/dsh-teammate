import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {KeyedMutex} from '../../src/host/mutex'
import {serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {createReadModel, pathsFor, saveDraftBundle, saveSessionBinding, type DraftBundle, type StoreChangeEvent, type StoreContext} from '../../src/host/storeCore'
import {
  buildWorkbenchDto,
  computeDraftSummaries,
  computeDraftSummary,
  computeSessionModeDto,
  getDraftDetail,
  getMemberDetail,
  getOverviewData,
  getSessionModeRecord,
  groupByKey,
  listDraftsData,
  listSessionBindingsDto,
  normalizeTaskInvocation,
  prevRatedAverageFor,
  readAllInvocations,
  readInvocationsForSlug,
  rebuildReadModelData,
  registerSessionRecord,
  sessionBindingDto,
  setSessionModeRecord,
  validateSessionModeValue,
} from '../../src/host/storeRecords'
import {starterTree} from '../../src/host/units'
import type {DraftDetailDto, DraftMeta, ResourceEntry, SessionBinding, TaskInvocation} from '../../src/shared/types'

const tempDirs: string[] = []
const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await rm(dir, {recursive: true, force: true})
  }
})

function makeCtx(rootDir: string): StoreContext & {events: StoreChangeEvent[]} {
  let seq = 0
  const events: StoreChangeEvent[] = []
  return {
    rootDir,
    mutex: new KeyedMutex(),
    emit: ev => {
      events.push(ev)
    },
    readModel: createReadModel(),
    now: () => {
      seq += 1
      return 5000 + seq * 10
    },
    rand: () => `r${seq}`,
    events,
  }
}

async function makeCtxTemp(): Promise<ReturnType<typeof makeCtx>> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-rec-'))
  tempDirs.push(dir)
  return makeCtx(dir)
}

async function expectCode(p: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown = null
  try {
    await p
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof StoreError, 'Expected StoreError')
  assert.equal(caught.code, code)
}

const hasActiveFrom =
  (slugs: string[]) =>
  (slug: string): boolean =>
    slugs.includes(slug)

const makeBinding = (over: Partial<SessionBinding> = {}): SessionBinding => ({
  sessionId: 's-1',
  tmSlug: 'alpha',
  kind: 'training',
  purpose: 'train',
  title: 'Session One',
  activeDraftId: null,
  acceptedVersions: [],
  createdAt: 100,
  lastActivityAt: 200,
  ...over,
})

const makeMeta = (over: Partial<DraftMeta> = {}): DraftMeta => ({
  id: 'd-1',
  kind: 'train',
  tmSlug: 'alpha',
  title: 'Draft Title',
  sourceSessionId: 's-1',
  sourceSessionTitle: 'Session One',
  baseVersion: '0.1.0',
  createdAt: 100,
  updatedAt: 200,
  ...over,
})

const makeInv = (over: Partial<TaskInvocation> = {}): TaskInvocation => ({
  id: 'inv-1',
  tmSlug: 'alpha',
  tmVersion: '0.1.0',
  rootSessionId: 'root-1',
  childSessionId: 'child-1',
  childAgentName: 'agent-a',
  segment: 1,
  startEventIndex: 0,
  endEventIndex: 10,
  taskSummary: 'Do work',
  startedAt: 1000,
  endedAt: 2000,
  status: 'completed',
  metrics: {durationMs: 1000, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, turns: 1, toolCalls: 1, llmCalls: 1},
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 2000,
  ...over,
})

async function seedMember(ctx: StoreContext, slug: string, extra: Record<string, string> = {}, version = '0.1.0'): Promise<CapabilityTree> {
  const p = pathsFor(ctx)
  const tree: CapabilityTree = {
    'TEAMMATE.md': enc(
      serializeTeammateMd({name: slug, title: `Title ${slug}`, summary: `Summary ${slug}`, version, hue: 'iris', tags: ['t1'], model: 'prov/mod', reasoningEffort: 'high'}, `Body of ${slug}\n`),
    ),
    'prompts/10-identity.md': enc('# Identity\nBase identity text\n'),
    ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, enc(v)])),
  }
  const files: CapabilityTree = {}
  for (const [k, v] of Object.entries(tree)) files[k] = v
  await syncWorkingDir(p.teammateDir(slug), files)
  await writeSnapshotDir(p.versionDir(slug, version), files, {version, createdAt: 777, note: 'snap note', origin: 'publish'})
  return files
}

async function writeInvFile(ctx: StoreContext, inv: TaskInvocation): Promise<void> {
  const p = pathsFor(ctx)
  const dir = p.invocationDir(inv.tmSlug)
  await mkdir(dir, {recursive: true})
  await atomicWriteJson(join(dir, `${inv.id}.json`), inv)
}

describe('storeRecords session modes and binding DTOs', () => {
  test('sessionBindingDto computes live and memberDeleted flags', () => {
    const has = hasActiveFrom(['alpha'])
    expect(sessionBindingDto(makeBinding(), has, () => true)).toEqual({...makeBinding(), live: true, memberDeleted: false})
    expect(sessionBindingDto(makeBinding(), has, () => false)).toEqual({...makeBinding(), live: false, memberDeleted: false})
    expect(sessionBindingDto(makeBinding({tmSlug: 'gone'}), has, () => true).memberDeleted).toBe(true)
    expect(sessionBindingDto(makeBinding({tmSlug: ''}), has, () => true).memberDeleted).toBe(false)
  })

  test('computeSessionModeDto covers all roles and effective modes', () => {
    const has = hasActiveFrom(['alpha'])
    expect(computeSessionModeDto(null, undefined, has)).toEqual({mode: 'auto', locked: false, roleKind: 'normal'})
    expect(computeSessionModeDto(null, 'off', has)).toEqual({mode: 'off', locked: false, roleKind: 'normal'})
    expect(computeSessionModeDto(null, 'alpha', has)).toEqual({mode: 'alpha', locked: false, roleKind: 'normal'})
    expect(computeSessionModeDto(null, 'ghost-slug', has).mode).toBe('off')
    const train = computeSessionModeDto(makeBinding(), 'off', has)
    expect(train).toEqual({mode: 'off', locked: true, roleKind: 'training', trainingSlug: 'alpha'})
    const createRole = computeSessionModeDto(makeBinding({purpose: 'create', tmSlug: ''}), 'auto', has)
    expect(createRole).toEqual({mode: 'auto', locked: true, roleKind: 'training', trainingSlug: ''})
    const archived = computeSessionModeDto(makeBinding({tmSlug: 'deleted-tm'}), 'auto', has)
    expect(archived).toEqual({mode: 'auto', locked: false, roleKind: 'archived-training', trainingSlug: 'deleted-tm'})
  })

  test('validateSessionModeValue accepts auto/off/active slugs and rejects invalid or missing', () => {
    const has = hasActiveFrom(['alpha'])
    validateSessionModeValue('auto', has)
    validateSessionModeValue('off', has)
    validateSessionModeValue('alpha', has)
    expect(() => {
      validateSessionModeValue('Bad Mode', has)
    }).toThrow(StoreError)
    expect(() => {
      validateSessionModeValue('x'.repeat(49), has)
    }).toThrow(StoreError)
    expect(() => {
      validateSessionModeValue('missing-tm', has)
    }).toThrow(StoreError)
    try {
      validateSessionModeValue('missing-tm', has)
      assert.fail('should throw')
    } catch (err) {
      assert.equal((err as StoreError).code, 'tm/not-found')
    }
    try {
      validateSessionModeValue('Bad Mode', has)
      assert.fail('should throw')
    } catch (err) {
      assert.equal((err as StoreError).code, 'tm/invalid-request')
    }
  })

  test('listSessionBindingsDto sorts by lastActivityAt desc and sessionId tie-break', () => {
    const ctx = makeCtx('/tmp/x')
    ctx.readModel.sessionBindings.set('b', makeBinding({sessionId: 'b', lastActivityAt: 50}))
    ctx.readModel.sessionBindings.set('a', makeBinding({sessionId: 'a', lastActivityAt: 50}))
    ctx.readModel.sessionBindings.set('c', makeBinding({sessionId: 'c', lastActivityAt: 90}))
    const list = listSessionBindingsDto(
      ctx,
      () => true,
      () => false,
    )
    expect(list.map(x => x.sessionId)).toEqual(['c', 'a', 'b'])
  })

  test('registerSessionRecord creates, upserts preserving fields, and validates inputs', async () => {
    const ctx = await makeCtxTemp()
    const deps = {now: ctx.now, hasActive: hasActiveFrom(['alpha']), isLive: (id: string) => id === 'live-s'}
    const created = await registerSessionRecord(ctx, {sessionId: 's-1', tmSlug: 'alpha', kind: 'training', title: '  Hello  '}, deps)
    expect(created.binding.title).toBe('Hello')
    expect(created.binding.purpose).toBe('train')
    expect(created.binding.activeDraftId).toBe(null)
    expect(created.binding.live).toBe(false)
    const createdAt = created.binding.createdAt
    await saveSessionBinding(ctx, {...created.binding, activeDraftId: 'draft-9', acceptedVersions: ['0.2.0'], createdAt})
    const upsert = await registerSessionRecord(ctx, {sessionId: 's-1', tmSlug: 'alpha', kind: 'training', title: 'Updated', activeDraftId: 'draft-10'}, deps)
    expect(upsert.binding.createdAt).toBe(createdAt)
    expect(upsert.binding.acceptedVersions).toEqual(['0.2.0'])
    expect(upsert.binding.activeDraftId).toBe('draft-10')
    expect(upsert.binding.lastActivityAt).toBeGreaterThan(createdAt)
    const preserve = await registerSessionRecord(ctx, {sessionId: 's-1', tmSlug: 'alpha', kind: 'training', title: 'Preserved'}, deps)
    expect(preserve.binding.activeDraftId).toBe('draft-10')
    expect(preserve.binding.acceptedVersions).toEqual(['0.2.0'])
    const diskOnly = makeBinding({sessionId: 's-disk', createdAt: 42, activeDraftId: 'disk-draft', acceptedVersions: ['0.5.0']})
    await atomicWriteJson(pathsFor(ctx).sessionFile('s-disk'), diskOnly)
    const fromDisk = await registerSessionRecord(ctx, {sessionId: 's-disk', tmSlug: 'alpha', kind: 'training', title: 'Disk'}, deps)
    expect(fromDisk.binding.createdAt).toBe(42)
    expect(fromDisk.binding.activeDraftId).toBe('disk-draft')
    expect(fromDisk.binding.acceptedVersions).toEqual(['0.5.0'])
    const createEmpty = await registerSessionRecord(ctx, {sessionId: 's-create', tmSlug: '', kind: 'training', purpose: 'create', title: 'Guide'}, deps)
    expect(createEmpty.binding.tmSlug).toBe('')
    expect(createEmpty.binding.purpose).toBe('create')
    const createNamed = await registerSessionRecord(ctx, {sessionId: 's-create2', tmSlug: 'alpha', kind: 'training', purpose: 'create', title: 'Guide2'}, deps)
    expect(createNamed.binding.purpose).toBe('create')
    const chat = await registerSessionRecord(ctx, {sessionId: 's-chat', tmSlug: 'alpha', kind: 'chat', purpose: 'create', title: 'Chat'}, deps)
    expect(chat.binding.purpose).toBe('train')
    expect(chat.binding.kind).toBe('chat')
    await expectCode(registerSessionRecord(ctx, {sessionId: 's-x', tmSlug: 'alpha', kind: 'chat', title: '   '}, deps), 'tm/invalid-request')
    await expectCode(registerSessionRecord(ctx, {sessionId: 's-x', tmSlug: 'BAD SLUG', kind: 'training', purpose: 'create', title: 't'}, deps), 'tm/invalid-request')
    await expectCode(registerSessionRecord(ctx, {sessionId: 's-x', tmSlug: '', kind: 'training', purpose: 'train', title: 't'}, deps), 'tm/invalid-request')
    expect(ctx.events.some(e => e.topics.includes('sessions'))).toBe(true)
  })

  test('getSessionModeRecord and setSessionModeRecord persist, lock training, notify callbacks and emit', async () => {
    const ctx = await makeCtxTemp()
    const p = pathsFor(ctx)
    await mkdir(p.modesRoot, {recursive: true})
    await atomicWriteJson(p.modeFile('seeded'), {sessionId: 'seeded', mode: 'off', updatedAt: 1})
    await rebuildReadModelData(ctx)
    expect(await getSessionModeRecord(ctx, 'seeded', hasActiveFrom([]))).toEqual({mode: 'off', locked: false, roleKind: 'normal'})
    expect(await getSessionModeRecord(ctx, 'fresh', hasActiveFrom(['alpha']))).toEqual({mode: 'auto', locked: false, roleKind: 'normal'})
    await expectCode(getSessionModeRecord(ctx, '../bad', hasActiveFrom([])), 'tm/invalid-request')
    const notified: string[] = []
    const deps = {
      now: ctx.now,
      hasActive: hasActiveFrom(['alpha']),
      onModeChange: (id: string) => {
        notified.push(id)
      },
    }
    const off = await setSessionModeRecord(ctx, {sessionId: 'fresh', mode: 'off'}, deps)
    expect(off.mode).toBe('off')
    expect(ctx.readModel.modes.get('fresh')).toBe('off')
    expect(notified).toEqual(['fresh'])
    expect(ctx.events.at(-1)).toEqual({topics: ['modes'], id: 'fresh', sessionId: 'fresh'})
    const slugMode = await setSessionModeRecord(ctx, {sessionId: 'fresh', mode: 'alpha'}, deps)
    expect(slugMode.mode).toBe('alpha')
    const autoMode = await setSessionModeRecord(ctx, {sessionId: 'fresh', mode: 'auto'}, {now: ctx.now, hasActive: hasActiveFrom(['alpha'])})
    expect(autoMode.mode).toBe('auto')
    const throwingMode = await setSessionModeRecord(
      ctx,
      {sessionId: 'fresh', mode: 'off'},
      {
        now: ctx.now,
        hasActive: hasActiveFrom(['alpha']),
        onModeChange: () => {
          throw new Error('cb-fail')
        },
      },
    )
    expect(throwingMode.mode).toBe('off')
    await registerSessionRecord(ctx, {sessionId: 'train-s', tmSlug: 'alpha', kind: 'training', title: 'Train'}, {now: ctx.now, hasActive: hasActiveFrom(['alpha']), isLive: () => false})
    const before = ctx.readModel.modes.get('train-s')
    await expectCode(setSessionModeRecord(ctx, {sessionId: 'train-s', mode: 'off'}, deps), 'tm/mode-locked')
    expect(ctx.readModel.modes.get('train-s')).toBe(before)
    expect(notified).not.toContain('train-s')
    await expectCode(setSessionModeRecord(ctx, {sessionId: 'fresh', mode: 'missing-slug'}, deps), 'tm/not-found')
    await expectCode(setSessionModeRecord(ctx, {sessionId: 'fresh', mode: 'Invalid Mode'}, deps), 'tm/invalid-request')
    await expectCode(setSessionModeRecord(ctx, {sessionId: 'a/b', mode: 'auto'}, deps), 'tm/invalid-request')
  })
})

describe('storeRecords workbench and drafts', () => {
  test('buildWorkbenchDto returns nulls, active draft detail, archived flag and handles missing/error drafts', async () => {
    const ctx = await makeCtxTemp()
    await seedMember(ctx, 'alpha')
    const bundle: DraftBundle = {meta: makeMeta({id: 'd-wb'}), overlay: {'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: '# New Identity\nChanged text\n'}}}
    await saveDraftBundle(ctx, bundle)
    await rebuildReadModelData(ctx)
    const baseDeps = {hasActive: hasActiveFrom(['alpha']), isLive: () => true, getDraft: (id: string) => getDraftDetail(ctx, id)}
    const unbound = await buildWorkbenchDto(ctx, 'no-such-session', baseDeps)
    expect(unbound).toEqual({binding: null, activeDraft: null, archived: false})
    await saveSessionBinding(ctx, makeBinding({sessionId: 's-null', activeDraftId: null}))
    const nullDraft = await buildWorkbenchDto(ctx, 's-null', baseDeps)
    expect(nullDraft.activeDraft).toBe(null)
    expect(nullDraft.archived).toBe(false)
    expect(nullDraft.binding?.live).toBe(true)
    await saveSessionBinding(ctx, makeBinding({sessionId: 's-act', activeDraftId: 'd-wb'}))
    ctx.readModel.sessionBindings.delete('s-act')
    const active = await buildWorkbenchDto(ctx, 's-act', baseDeps)
    expect(active.activeDraft?.meta.id).toBe('d-wb')
    expect(active.activeDraft?.items.length).toBe(1)
    await saveSessionBinding(ctx, makeBinding({sessionId: 's-missing', activeDraftId: 'd-missing'}))
    const missing = await buildWorkbenchDto(ctx, 's-missing', baseDeps)
    expect(missing.activeDraft).toBe(null)
    expect(missing.binding).not.toBe(null)
    let rethrown = false
    try {
      await buildWorkbenchDto(ctx, 's-missing', {
        ...baseDeps,
        getDraft: async () => {
          throw new Error('fatal-draft')
        },
      })
    } catch (err) {
      rethrown = err instanceof Error && err.message === 'fatal-draft'
    }
    expect(rethrown).toBe(true)
    await saveSessionBinding(ctx, makeBinding({sessionId: 's-arch', tmSlug: 'gone-tm', activeDraftId: 'd-wb'}))
    const arch = await buildWorkbenchDto(ctx, 's-arch', baseDeps)
    expect(arch.archived).toBe(true)
    expect(arch.activeDraft).toBe(null)
  })

  test('draft summary, detail, listDrafts stats full scope, overlap and skip branches', async () => {
    const ctx = await makeCtxTemp()
    await seedMember(ctx, 'alpha')
    await writeFile(join(pathsFor(ctx).teammateDir('alpha'), 'prompts/10-identity.md'), '# Alpha Changed\nNew active text\n')
    await seedMember(ctx, 'beta')
    const b1: DraftBundle = {meta: makeMeta({id: 'd1', updatedAt: 100}), overlay: {'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: '# Drafted\nDraft text\n'}}}
    const b2: DraftBundle = {meta: makeMeta({id: 'd2', tmSlug: 'beta', updatedAt: 300, baseVersion: null}), overlay: {'context:guide': {deleted: false, kind: 'context', text: 'Guide'}}}
    const bCreate: DraftBundle = {
      meta: makeMeta({id: 'd-create', kind: 'create', tmSlug: '', baseVersion: null, updatedAt: 200}),
      overlay: {
        'profile:field:title': {deleted: false, kind: 'profile-field', hasValue: true, value: 'Custom New'},
        'profile:field:hue': {deleted: false, kind: 'profile-field', hasValue: true, value: 'ochre'},
      },
    }
    const bCreateDefault: DraftBundle = {meta: makeMeta({id: 'd-create-plain', kind: 'create', tmSlug: '', baseVersion: null, updatedAt: 150}), overlay: {}}
    for (const b of [b1, b2, bCreate, bCreateDefault]) await saveDraftBundle(ctx, b)
    const s1 = await computeDraftSummary(ctx, b1)
    expect(s1.overlapCount).toBe(1)
    expect(s1.currentVersion).toBe('0.1.0')
    expect(s1.memberTitle).toBe('Title alpha')
    expect(s1.itemCount).toBe(1)
    const createSum = await computeDraftSummary(ctx, bCreate)
    expect(createSum.memberTitle).toBe('Custom New')
    expect(createSum.memberHue).toBe('ochre')
    expect(createSum.currentVersion).toBe(null)
    const detail = await getDraftDetail(ctx, 'd1')
    expect(detail.meta.id).toBe('d1')
    expect(detail.suggestedVersion).toBe('0.2.0')
    expect(detail.items.length).toBe(1)
    expect(detail.fileDiffs.length).toBeGreaterThan(0)
    const createDetail = await getDraftDetail(ctx, 'd-create-plain')
    expect(createDetail.suggestedVersion).toBe('0.1.0')
    expect(createDetail.memberTitle).toBe('New Teammate')
    await expectCode(getDraftDetail(ctx, 'missing-draft'), 'tm/not-found')
    await expectCode(getDraftDetail(ctx, '../bad'), 'tm/invalid-request')
    const badMetaDir = pathsFor(ctx).draftDir('bad-meta-draft')
    await mkdir(badMetaDir, {recursive: true})
    await atomicWriteJson(join(badMetaDir, 'meta.json'), {broken: true})
    const badKeyBundle: DraftBundle = {meta: makeMeta({id: 'bad-key'}), overlay: {'invalid:unit:key': {deleted: true}}}
    await saveDraftBundle(ctx, badKeyBundle)
    await expectCode(getDraftDetail(ctx, 'bad-key'), 'tm/invalid-request')
    const all = await listDraftsData(ctx, {})
    expect(all.items.length).toBe(4)
    expect(all.items.map(d => d.id)).toEqual(['d2', 'd-create', 'd-create-plain', 'd1'])
    expect(all.stats.draftCount).toBe(4)
    expect(all.stats.teammateCount).toBe(2)
    expect(all.stats.itemCount).toBe(all.items.reduce((acc, d) => acc + d.itemCount, 0))
    const filtered = await listDraftsData(ctx, {tmSlug: 'beta'})
    expect(filtered.items.map(d => d.id)).toEqual(['d2'])
    expect(filtered.stats).toEqual({draftCount: 1, teammateCount: 1, itemCount: 1})
    const emptyFilter = await listDraftsData(ctx, {tmSlug: 'none-here'})
    expect(emptyFilter.items).toEqual([])
    expect(emptyFilter.stats).toEqual({draftCount: 0, teammateCount: 0, itemCount: 0})
    const sumsOnly = await computeDraftSummaries(ctx, 'alpha')
    expect(sumsOnly.map(d => d.id)).toEqual(['d1'])
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'tie-a', tmSlug: 'beta', updatedAt: 400}), overlay: {}})
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'tie-b', tmSlug: 'beta', updatedAt: 400}), overlay: {}})
    const tied = await computeDraftSummaries(ctx, 'beta')
    expect(tied.map(d => d.id)).toEqual(['tie-a', 'tie-b', 'd2'])
  })

  test('train draft fallback baselines when member deleted or slug empty', async () => {
    const ctx = await makeCtxTemp()
    await seedMember(ctx, 'alpha')
    const withBase: DraftBundle = {meta: makeMeta({id: 'fb-1', baseVersion: '0.1.0'}), overlay: {'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: 'Draft prompt\n'}}}
    await rm(pathsFor(ctx).teammateDir('alpha'), {recursive: true, force: true})
    const sWithSnap = await computeDraftSummary(ctx, withBase)
    expect(sWithSnap.currentVersion).toBe(null)
    expect(sWithSnap.memberTitle).toBe('Title alpha')
    const missingBase: DraftBundle = {meta: makeMeta({id: 'fb-2', baseVersion: '9.9.9'}), overlay: {}}
    const sMissingSnap = await computeDraftSummary(ctx, missingBase)
    expect(sMissingSnap.itemCount).toBe(0)
    const noBase: DraftBundle = {meta: makeMeta({id: 'fb-3', baseVersion: null}), overlay: {}}
    expect((await computeDraftSummary(ctx, noBase)).currentVersion).toBe(null)
    const emptySlugMeta = makeMeta({id: 'fb-4', tmSlug: ''})
    expect((await computeDraftSummary(ctx, {meta: emptySlugMeta, overlay: {}})).currentVersion).toBe(null)
    const invalidSlugMeta = makeMeta({id: 'fb-5', tmSlug: 'Bad Slug'})
    expect((await computeDraftSummary(ctx, {meta: invalidSlugMeta, overlay: {}})).memberTitle).toBe('New Teammate')
    await saveSessionBinding(ctx, makeBinding({sessionId: 's-act2', activeDraftId: 'fb-1'}))
    await saveDraftBundle(ctx, withBase)
    const wb = await buildWorkbenchDto(ctx, 's-act2', {hasActive: hasActiveFrom(['alpha']), isLive: () => false, getDraft: async () => starterDraftDetail()})
    expect(wb.activeDraft).not.toBe(null)
  })
})

function starterDraftDetail(): Promise<DraftDetailDto> {
  const meta = makeMeta()
  return Promise.resolve({
    meta,
    currentVersion: null,
    memberTitle: meta.title,
    memberHue: 'mist',
    items: [],
    fileDiffs: [],
    stats: {itemCount: 0, added: 0, removed: 0, overlapCount: 0},
    suggestedVersion: '0.2.0',
  })
}

describe('storeRecords invocations and normalization', () => {
  test('normalizeTaskInvocation accepts valid and rejects malformed shapes', () => {
    expect(normalizeTaskInvocation(makeInv())).toEqual(makeInv())
    const withOpt = normalizeTaskInvocation({
      ...makeInv({metrics: null, childSessionId: null, childAgentName: null, endEventIndex: null, endedAt: null}),
      startSeq: 4,
      parentSessionId: 'p1',
      title: 'T',
      segmentIndex: 2,
      effectiveScore: 7,
    })
    expect(withOpt?.startSeq).toBe(4)
    expect(withOpt?.effectiveScore).toBe(7)
    const withNullEff = normalizeTaskInvocation({...makeInv(), effectiveScore: null, startSeq: 'no'})
    expect(withNullEff?.effectiveScore).toBe(null)
    expect(withNullEff && Object.hasOwn(withNullEff, 'startSeq')).toBe(false)
    const badList: unknown[] = [
      null,
      [],
      {},
      makeInv({id: 'a/b'}),
      makeInv({tmSlug: 1 as unknown as string}),
      makeInv({tmVersion: 1 as unknown as string}),
      makeInv({rootSessionId: 2 as unknown as string}),
      makeInv({childSessionId: 3 as unknown as string}),
      makeInv({childAgentName: 4 as unknown as string}),
      makeInv({segment: 's' as unknown as number}),
      makeInv({startEventIndex: 's' as unknown as number}),
      makeInv({endEventIndex: 's' as unknown as number}),
      makeInv({taskSummary: 5 as unknown as string}),
      makeInv({startedAt: 's' as unknown as number}),
      makeInv({endedAt: 's' as unknown as number}),
      makeInv({updatedAt: 's' as unknown as number}),
      makeInv({status: 'weird' as TaskInvocation['status']}),
      makeInv({metrics: 'bad' as unknown as TaskInvocation['metrics']}),
      makeInv({agentScore: 's' as unknown as number}),
      makeInv({agentComment: 1 as unknown as string}),
      makeInv({userScore: 's' as unknown as number}),
      makeInv({userComment: 2 as unknown as string}),
    ]
    for (const b of badList) expect(normalizeTaskInvocation(b)).toBe(null)
  })

  test('readAllInvocations and readInvocationsForSlug read files and skip invalid ones', async () => {
    const ctx = await makeCtxTemp()
    expect(await readAllInvocations(ctx)).toEqual([])
    expect(await readInvocationsForSlug(ctx, 'alpha')).toEqual([])
    await writeInvFile(ctx, makeInv({id: 'i1', tmSlug: 'alpha'}))
    await writeInvFile(ctx, makeInv({id: 'i2', tmSlug: 'alpha', childSessionId: 'c2'}))
    await writeInvFile(ctx, makeInv({id: 'i3', tmSlug: 'beta', childSessionId: null}))
    const p = pathsFor(ctx)
    await writeFile(join(p.invocationDir('alpha'), 'broken.json'), '{bad json')
    await atomicWriteJson(join(p.invocationDir('alpha'), 'notinv.json'), {hello: 1})
    await writeFile(join(p.invocationDir('alpha'), 'ignore.txt'), 'text')
    await mkdir(join(p.invocationDir('alpha'), 'sub.json'), {recursive: true})
    const all = await readAllInvocations(ctx)
    expect(all.length).toBe(3)
    const alphaOnly = await readInvocationsForSlug(ctx, 'alpha')
    expect(alphaOnly.map(i => i.id).sort()).toEqual(['i1', 'i2'])
  })

  test('groupByKey and prevRatedAverageFor pure helpers', () => {
    expect(groupByKey([], (x: {k: string}) => x.k).size).toBe(0)
    const g = groupByKey(
      [
        {k: 'a', v: 1},
        {k: 'a', v: 2},
        {k: 'b', v: 3},
      ],
      x => x.k,
    )
    expect(g.get('a')?.length).toBe(2)
    expect(g.get('b')?.length).toBe(1)
    const stats = new Map<string, {avg: number | null; ratedCount: number; taskCount: number}>([
      ['0.1.0', {avg: 5, ratedCount: 2, taskCount: 2}],
      ['0.2.0', {avg: null, ratedCount: 0, taskCount: 1}],
      ['0.3.0', {avg: 8, ratedCount: 3, taskCount: 3}],
      ['0.5.0', {avg: 9, ratedCount: 1, taskCount: 1}],
    ])
    const versions = ['0.1.0', '0.1.5', '0.2.0', '0.3.0', '0.5.0']
    expect(prevRatedAverageFor(versions, stats, '0.3.0')).toBe(5)
    expect(prevRatedAverageFor(versions, stats, '0.5.0')).toBe(8)
    expect(prevRatedAverageFor(versions, stats, '0.1.0')).toBe(null)
    expect(prevRatedAverageFor(versions, stats, '9.0.0')).toBe(9)
  })
})

describe('storeRecords read model, overview and member detail', () => {
  test('rebuildReadModelData rebuilds all maps from disk and records warnings', async () => {
    const ctx = await makeCtxTemp()
    const p = pathsFor(ctx)
    await seedMember(ctx, 'alpha', {
      'avatar.svg': '<svg/>',
      'resources.yaml': serializeResourcesYaml([
        {name: 'local-f', kind: 'file', target: 'C:\\exists-check-nonexistent.txt', usage: 'u', mode: 'on-demand', bundled: false},
        {name: 'url-r', kind: 'url', target: 'https://example.com', usage: 'u2', mode: 'on-demand', bundled: false},
      ]),
    })
    await seedMember(ctx, 'beta')
    await mkdir(p.teammateDir('broken-yaml'), {recursive: true})
    await writeFile(join(p.teammateDir('broken-yaml'), 'TEAMMATE.md'), '---\n:bad: [')
    await mkdir(p.teammateDir('no-tm'), {recursive: true})
    await mkdir(join(p.teammatesRoot, 'Bad Name'), {recursive: true})
    await seedMember(ctx, 'gamma')
    await writeFile(join(p.teammateDir('gamma'), 'resources.yaml'), 'resources: "not-a-list"')
    await mkdir(p.modesRoot, {recursive: true})
    await atomicWriteJson(p.modeFile('m1'), {sessionId: 'm1', mode: 'alpha', updatedAt: 1})
    await atomicWriteJson(p.modeFile('m-fallback'), {mode: 'off'})
    await atomicWriteJson(p.modeFile('m-empty'), {mode: ''})
    await atomicWriteJson(p.modeFile('m-nomode'), {})
    await atomicWriteJson(p.modeFile('m-arr'), [1])
    await atomicWriteJson(p.modeFile('m-badid'), {sessionId: '../x', mode: 'off'})
    await atomicWriteJson(join(p.modesRoot, 'bad name.json'), {mode: 'auto'})
    await mkdir(p.sessionsRoot, {recursive: true})
    await atomicWriteJson(p.sessionFile('s-ok'), makeBinding({sessionId: 's-ok'}))
    await writeFile(p.sessionFile('s-bad'), '{broken')
    await atomicWriteJson(p.sessionFile('s-notb'), {bad: 1})
    await atomicWriteJson(join(p.sessionsRoot, 'bad name.json'), makeBinding())
    await writeInvFile(ctx, makeInv({id: 'inv-a', status: 'completed', segment: 1, childSessionId: 'c-child', startedAt: 50}))
    await writeInvFile(ctx, makeInv({id: 'inv-b', status: 'completed', segment: 2, childSessionId: 'c-child', startedAt: 60, userScore: 8}))
    await writeInvFile(ctx, makeInv({id: 'inv-c', status: 'running', segment: 1, childSessionId: 'c-run', startedAt: 70}))
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'draft-a', tmSlug: 'alpha'}), overlay: {'context:c1': {deleted: false, kind: 'context', text: 'x'}}})
    await rebuildReadModelData(ctx)
    expect(ctx.readModel.teammates.has('alpha')).toBe(true)
    expect(ctx.readModel.teammates.has('beta')).toBe(true)
    expect(ctx.readModel.teammates.has('broken-yaml')).toBe(false)
    expect(ctx.readModel.teammates.has('gamma')).toBe(false)
    expect(ctx.readModel.validationWarnings.get('broken-yaml')?.length).toBe(1)
    expect(ctx.readModel.validationWarnings.get('gamma')?.length).toBe(1)
    expect(ctx.readModel.validationWarnings.has('alpha')).toBe(false)
    expect(ctx.readModel.modes.get('m1')).toBe('alpha')
    expect(ctx.readModel.modes.get('m-fallback')).toBe('off')
    expect(ctx.readModel.modes.has('m-empty')).toBe(false)
    expect(ctx.readModel.modes.has('m-nomode')).toBe(false)
    expect(ctx.readModel.modes.has('m-arr')).toBe(false)
    expect(ctx.readModel.sessionBindings.has('s-ok')).toBe(true)
    expect(ctx.readModel.sessionBindings.has('s-bad')).toBe(false)
    expect(ctx.readModel.draftSummaries.has('draft-a')).toBe(true)
    expect(ctx.readModel.childMap.get('c-child')).toEqual({tmSlug: 'alpha', lastVersion: '0.1.0'})
    expect(ctx.readModel.latestSegmentByChild.get('c-child')?.id).toBe('inv-b')
    expect(ctx.readModel.invocationSlugs.get('inv-c')).toBe('alpha')
    expect(ctx.readModel.unratedSettled.get('root-1')?.map(i => i.id)).toEqual(['inv-a'])
    expect(ctx.readModel.teammates.get('alpha')?.hasCustomAvatar).toBe(true)
    expect(ctx.readModel.teammates.get('alpha')?.hasLocalResources).toBe(true)
    expect(ctx.readModel.teammates.get('beta')?.hasLocalResources).toBe(false)
  })

  test('getOverviewData computes full-scope stats, weighted avg, topTasks and boardRows deltas', async () => {
    const ctx = await makeCtxTemp()
    await seedMember(ctx, 'alpha')
    await seedMember(ctx, 'beta')
    await writeSnapshotDir(pathsFor(ctx).versionDir('alpha', '0.2.0'), starterTree(), {version: '0.2.0', createdAt: 900, note: 'v2', origin: 'publish'})
    for (let i = 1; i <= 12; i += 1) {
      await writeInvFile(ctx, makeInv({id: `a-v1-${i}`, tmVersion: '0.1.0', userScore: i <= 10 ? i : null, startedAt: i * 100, updatedAt: i * 100}))
    }
    await writeInvFile(ctx, makeInv({id: 'a-v2-1', tmVersion: '0.2.0', userScore: 10, startedAt: 5000}))
    await writeInvFile(ctx, makeInv({id: 'a-v2-2', tmVersion: '0.2.0', userScore: 8, startedAt: 5100}))
    await writeInvFile(ctx, makeInv({id: 'a-tie', tmVersion: '0.2.0', userScore: 10, startedAt: 5200}))
    for (let i = 1; i <= 3; i += 1) {
      await writeInvFile(ctx, makeInv({id: `b-${i}`, tmSlug: 'beta', tmVersion: '0.1.0', userScore: 10, startedAt: 6000 + i}))
    }
    await saveDraftBundle(ctx, {
      meta: makeMeta({id: 'od1', tmSlug: 'alpha', updatedAt: 10}),
      overlay: {'context:a': {deleted: false, kind: 'context', text: '1'}, 'context:b': {deleted: false, kind: 'context', text: '2'}},
    })
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'od2', tmSlug: 'beta', updatedAt: 20}), overlay: {'context:a': {deleted: false, kind: 'context', text: '1'}}})
    const home = await getOverviewData(ctx)
    expect(home.teammates.map(t => t.slug)).toEqual(['alpha', 'beta'])
    expect(home.stats.teammateCount).toBe(2)
    expect(home.stats.draftBatchCount).toBe(2)
    expect(home.stats.draftItemCount).toBe(3)
    expect(home.stats.totalTaskCount).toBe(18)
    expect(home.stats.weightedAvg).toBe(7.1)
    expect(home.recentDrafts.map(d => d.id)).toEqual(['od2', 'od1'])
    expect(home.topTasks.length).toBe(4)
    const topScores = home.topTasks.map(t => t.userScore)
    expect(topScores[0]).toBe(10)
    expect(topScores).toEqual([...topScores].sort((a, b) => (b ?? 0) - (a ?? 0)))
    const rowA = home.boardRows.find(r => r.slug === 'alpha')
    expect(rowA).toBeDefined()
    expect(rowA?.version).toBe('0.1.0')
    expect(rowA?.prevRatedAvg).toBe(null)
    const alphaSum = home.teammates.find(t => t.slug === 'alpha')
    expect(alphaSum?.openDraftCount).toBe(1)
    expect(alphaSum?.openDraftItemCount).toBe(2)
  })

  test('getMemberDetail returns rich detail, resource resolution, versions stats and error codes', async () => {
    const ctx = await makeCtxTemp()
    const tmpFile = join(ctx.rootDir, 'local-doc.txt')
    await writeFile(tmpFile, 'local content')
    const res: ResourceEntry[] = [
      {name: 'site', kind: 'url', target: 'https://example.com/x', usage: 'web', mode: 'on-demand', bundled: false},
      {name: 'bundled-ok', kind: 'file', target: 'resources/docs/a.txt', usage: 'doc', mode: 'on-demand', bundled: true},
      {name: 'bundled-miss', kind: 'file', target: 'resources/docs/missing.txt', usage: 'doc', mode: 'on-demand', bundled: true},
      {name: 'abs-ok', kind: 'file', target: tmpFile, usage: 'local', mode: 'preload', bundled: false},
      {name: 'abs-miss', kind: 'dir', target: join(ctx.rootDir, 'no-dir'), usage: 'local', mode: 'on-demand', bundled: false},
      {name: 'rel-dir', kind: 'dir', target: '.', usage: 'cwd dir', mode: 'on-demand', bundled: false},
    ]
    await seedMember(ctx, 'rich', {
      'resources.yaml': serializeResourcesYaml(res),
      'permissions.yaml': serializePermissionsYaml({allow: ['read'], deny: ['bash']}),
      'resources/docs/a.txt': 'bundled file content',
      'context/guide.md': '# Guide\nHello context',
      'context/skip.txt': 'ignored',
      'prompts/20-second.md': '# Second\nSecond body',
      'prompts/extra.md': 'Unprefixed prompt text',
      'prompts/notes.txt': 'ignored txt',
      'skills/alpha-skill/SKILL.md': '---\nname: alpha-skill\ndescription: First skill\nwhenToUse: when needed\n---\nSkill body',
      'skills/zeta-skill/SKILL.md': '---\nname: zeta-skill\ndescription: Second skill\n---\nZeta body',
      'skills/deep/nest/SKILL.md': '---\nname: nest\ndescription: Nested\n---\nNo',
    })
    await writeFile(pathsFor(ctx).versionMetaFile('rich', '0.1.0'), JSON.stringify({version: '0.1.0', createdAt: 777, note: 'first', origin: 'initial'}))
    await writeSnapshotDir(
      pathsFor(ctx).versionDir('rich', '0.2.0'),
      {'TEAMMATE.md': enc(serializeTeammateMd({name: 'rich', title: 'Rich Title', summary: 'S', version: '0.2.0', hue: 'rosewood', tags: []}, 'B2'))},
      {version: '0.2.0', createdAt: 888, note: 'v2 note', origin: 'rollback'},
    )
    await writeFile(
      join(pathsFor(ctx).teammateDir('rich'), 'TEAMMATE.md'),
      serializeTeammateMd({name: 'rich', title: 'Title rich', summary: 'Summary rich', version: '0.2.0', hue: 'iris', tags: ['t1'], model: 'prov/mod', reasoningEffort: 'high'}, 'Body of rich\n'),
    )
    await writeInvFile(ctx, makeInv({id: 'r1', tmSlug: 'rich', tmVersion: '0.1.0', userScore: 6, agentScore: 9, startedAt: 100}))
    await writeInvFile(ctx, makeInv({id: 'r2', tmSlug: 'rich', tmVersion: '0.1.0', agentScore: 8, startedAt: 200}))
    await writeInvFile(ctx, makeInv({id: 'r3', tmSlug: 'rich', tmVersion: '0.2.0', userScore: 10, startedAt: 300}))
    await writeInvFile(ctx, makeInv({id: 'r4', tmSlug: 'rich', tmVersion: '0.2.0', status: 'running', startedAt: 400}))
    await saveDraftBundle(ctx, {meta: makeMeta({id: 'rd1', tmSlug: 'rich'}), overlay: {'context:new-c': {deleted: false, kind: 'context', text: 'draft ctx'}}})
    ctx.readModel.validationWarnings.set('rich', ['Custom warning'])
    const m = await getMemberDetail(ctx, {slug: 'rich'})
    expect(m.summary.slug).toBe('rich')
    expect(m.summary.model).toBe('prov/mod')
    expect(m.summary.reasoningEffort).toBe('high')
    expect(m.summary.hasCustomAvatar).toBe(false)
    expect(m.summary.hasLocalResources).toBe(true)
    expect(m.summary.openDraftCount).toBe(1)
    expect(m.frontMatter.name).toBe('rich')
    expect(m.resumeBody).toContain('Body of rich')
    expect(m.prompts.map(p => p.slug)).toEqual(['identity', 'second', 'extra'])
    expect(m.contextFiles.map(c => c.slug)).toEqual(['guide'])
    expect(m.skills.map(s => s.name)).toEqual(['alpha-skill', 'zeta-skill'])
    expect(m.skills[0]?.whenToUse).toBe('when needed')
    expect(m.skills[1]?.whenToUse).toBe(null)
    expect(m.permissions).toEqual({allow: ['read'], deny: ['bash']})
    expect(m.resources.length).toBe(6)
    const byName = new Map(m.resources.map(r => [r.name, r]))
    expect(byName.get('site')).toMatchObject({exists: true, resolvedPath: null})
    expect(byName.get('bundled-ok')?.exists).toBe(true)
    expect(byName.get('bundled-miss')?.exists).toBe(false)
    expect(byName.get('abs-ok')?.exists).toBe(true)
    expect(byName.get('abs-miss')?.exists).toBe(false)
    expect(byName.get('rel-dir')?.exists).toBe(true)
    expect(byName.get('rel-dir')?.resolvedPath).toBe(resolve('.'))
    expect(m.versions.map(v => v.version)).toEqual(['0.2.0', '0.1.0'])
    expect(m.versions[0]).toMatchObject({version: '0.2.0', current: true, avg: 10, ratedCount: 1, taskCount: 2, prevRatedAvg: 7, delta: 3, note: 'v2 note', origin: 'rollback'})
    expect(m.versions[1]).toMatchObject({version: '0.1.0', current: false, prevRatedAvg: null, delta: null, note: 'first'})
    expect(m.openDrafts.map(d => d.id)).toEqual(['rd1'])
    expect(m.validationWarnings).toEqual(['Custom warning'])
    expect(m.packagePath).toBe(pathsFor(ctx).teammateDir('rich'))
    expect(ctx.readModel.teammates.get('rich')?.title).toBe(m.summary.title)
    await expectCode(getMemberDetail(ctx, {slug: 'missing-one'}), 'tm/not-found')
    await expectCode(getMemberDetail(ctx, {slug: 'BAD SLUG'}), 'tm/invalid-request')
    await seedMember(ctx, 'badres', {'resources.yaml': 'resources: 42'})
    await expectCode(getMemberDetail(ctx, {slug: 'badres'}), 'tm/invalid-spec')
    await seedMember(ctx, 'badperm', {'permissions.yaml': 'tools: bad'})
    await expectCode(getMemberDetail(ctx, {slug: 'badperm'}), 'tm/invalid-spec')
    await seedMember(ctx, 'badtm', {})
    await writeFile(join(pathsFor(ctx).teammateDir('badtm'), 'TEAMMATE.md'), 'no front matter')
    await expectCode(getMemberDetail(ctx, {slug: 'badtm'}), 'tm/invalid-spec')
  })

  test('boardRows use current version delta against previous rated version', async () => {
    const ctx = await makeCtxTemp()
    await seedMember(ctx, 'alpha', {}, '0.2.0')
    await writeInvFile(ctx, makeInv({id: 'b-old', tmVersion: '0.1.0', userScore: 4, startedAt: 10}))
    await writeInvFile(ctx, makeInv({id: 'b-cur', tmVersion: '0.2.0', userScore: 9, startedAt: 20}))
    const home = await getOverviewData(ctx)
    expect(home.boardRows[0]).toEqual({slug: 'alpha', title: 'Title alpha', hue: 'iris', version: '0.2.0', avg: 9, ratedCount: 1, taskCount: 1, prevRatedAvg: 4, delta: 5})
    expect(home.teammates[0]?.model).toBe('prov/mod')
  })
})
