import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {KeyedMutex} from '../../src/host/mutex'
import {serializeTeammateMd} from '../../src/host/spec'
import {
  acquireDraftLock,
  acquireSessionLock,
  acquireSlugLock,
  assertSafeId,
  assertSemverValue,
  assertSlug,
  clearReadModel,
  createReadModel,
  emitChange,
  existingSlugs,
  hasSnapshotFor,
  isDir,
  isFile,
  isPathPresent,
  isSafeId,
  listDraftMetaFiles,
  listJsonFiles,
  listSubdirectories,
  listVersionKeys,
  loadDraftBundle,
  loadSessionBinding,
  mapPool,
  normalizeDraftMeta,
  normalizeSessionBinding,
  parseJsonSafe,
  pathsFor,
  readActiveVersionMeta,
  readSnapshotMeta,
  readSnapshotTree,
  readWorkingTreeIfExists,
  replaceMap,
  requireWorkingTree,
  saveDraftBundle,
  saveSessionBinding,
  trackInvocationInReadModel,
  treeText,
  updateUnratedReadModel,
  type StoreChangeEvent,
  type StoreContext,
} from '../../src/host/storeCore'
import type {DraftMeta, DraftSummary, SessionBinding, TaskInvocation, TeammateSummary, UnitTarget} from '../../src/shared/types'

const tempDirs: string[] = []

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-core-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await rm(dir, {recursive: true, force: true})
  }
})

function makeCtx(rootDir: string, events: StoreChangeEvent[] = []): StoreContext {
  let seq = 0
  return {
    rootDir,
    mutex: new KeyedMutex(),
    emit: ev => {
      events.push(ev)
    },
    readModel: createReadModel(),
    now: () => {
      seq += 1
      return 1000 + seq
    },
    rand: () => `rand${seq + 1}`,
  }
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

const makeBinding = (over: Partial<SessionBinding> = {}): SessionBinding => ({
  sessionId: 'sess-1',
  tmSlug: 'alpha',
  kind: 'training',
  purpose: 'train',
  title: 'Training Alpha',
  activeDraftId: null,
  acceptedVersions: [],
  createdAt: 100,
  lastActivityAt: 200,
  ...over,
})

const makeDraftMeta = (over: Partial<DraftMeta> = {}): DraftMeta => ({
  id: 'draft-1',
  kind: 'train',
  tmSlug: 'alpha',
  title: 'Draft One',
  sourceSessionId: null,
  sourceSessionTitle: null,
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
  endEventIndex: null,
  taskSummary: 'task',
  startedAt: 100,
  endedAt: null,
  status: 'running',
  metrics: null,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 100,
  ...over,
})

async function expectStoreError(p: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown = null
  try {
    await p
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof StoreError, 'Expected StoreError')
  assert.equal(caught.code, code)
}

describe('storeCore basics', () => {
  test('read model create, clear and replaceMap', () => {
    const rm = createReadModel()
    const summary = {slug: 'alpha'} as unknown as TeammateSummary
    rm.teammates.set('alpha', summary)
    rm.modes.set('s1', 'auto')
    rm.sessionBindings.set('s1', makeBinding())
    rm.draftSummaries.set('d1', {} as unknown as DraftSummary)
    rm.childMap.set('c1', {tmSlug: 'alpha', lastVersion: '0.1.0'})
    rm.validationWarnings.set('alpha', ['w'])
    rm.invocationSlugs.set('i1', 'alpha')
    rm.latestSegmentByChild.set('c1', makeInv())
    rm.unratedSettled.set('r1', [makeInv()])
    replaceMap(rm.modes, new Map([['s2', 'off']]))
    expect([...rm.modes.entries()]).toEqual([['s2', 'off']])
    clearReadModel(rm)
    for (const m of [rm.teammates, rm.draftSummaries, rm.modes, rm.sessionBindings, rm.childMap, rm.validationWarnings, rm.invocationSlugs, rm.latestSegmentByChild, rm.unratedSettled]) {
      expect(m.size).toBe(0)
    }
  })

  test('assert helpers and isSafeId', async () => {
    expect(assertSlug('alpha-1')).toBe('alpha-1')
    assertSafeId('id_1.2-x')
    assertSemverValue('1.2.3')
    for (const bad of ['', 'Bad_Slug', '../x', '-lead', 123, null])
      await expectStoreError(
        Promise.resolve().then(() => assertSlug(bad)),
        'tm/invalid-request',
      )
    for (const bad of ['', '.hidden', 'a..b', 'a/b', 'a:b', 'a b', 'a\nb', 5, 'x'.repeat(161)]) {
      expect(isSafeId(bad)).toBe(false)
      await expectStoreError(
        Promise.resolve().then(() => assertSafeId(bad)),
        'tm/invalid-request',
      )
    }
    expect(isSafeId('ok-1')).toBe(true)
    for (const bad of ['1.2', 'v1.2.3', 7])
      await expectStoreError(
        Promise.resolve().then(() => assertSemverValue(bad)),
        'tm/invalid-request',
      )
  })

  test('pathsFor builds all paths and validates inputs', async () => {
    const root = await makeRoot()
    const p = pathsFor({rootDir: root})
    expect(p.rootDir).toBe(root)
    expect(p.teammatesRoot).toBe(join(root, 'teammates'))
    expect(p.versionsRoot).toBe(join(root, 'versions'))
    expect(p.draftsRoot).toBe(join(root, 'drafts'))
    expect(p.sessionsRoot).toBe(join(root, 'sessions'))
    expect(p.modesRoot).toBe(join(root, 'modes'))
    expect(p.invocationsRoot).toBe(join(root, 'invocations'))
    expect(p.stagingRoot).toBe(join(root, '.staging'))
    expect(p.teammateDir('alpha')).toBe(join(root, 'teammates', 'alpha'))
    expect(p.versionDir('alpha', '1.0.0')).toBe(join(root, 'versions', 'alpha', '1.0.0'))
    expect(p.versionTreeDir('alpha', '1.0.0')).toBe(join(root, 'versions', 'alpha', '1.0.0', 'tree'))
    expect(p.versionMetaFile('alpha', '1.0.0')).toBe(join(root, 'versions', 'alpha', '1.0.0', 'meta.json'))
    expect(p.draftDir('d1')).toBe(join(root, 'drafts', 'd1'))
    expect(p.draftMetaFile('d1')).toBe(join(root, 'drafts', 'd1', 'meta.json'))
    expect(p.draftOverlayFile('d1')).toBe(join(root, 'drafts', 'd1', 'overlay.json'))
    expect(p.sessionFile('s1')).toBe(join(root, 'sessions', 's1.json'))
    expect(p.modeFile('s1')).toBe(join(root, 'modes', 's1.json'))
    expect(p.invocationDir('alpha')).toBe(join(root, 'invocations', 'alpha'))
    expect(p.invocationFile('alpha', 'i1')).toBe(join(root, 'invocations', 'alpha', 'i1.json'))
    expect(p.stagingDir('tag-1')).toBe(join(root, '.staging', 'tag-1'))
    expect(() => p.teammateDir('..')).toThrow(StoreError)
    expect(() => p.versionDir('bad slug', '1.0.0')).toThrow(StoreError)
    expect(() => p.versionTreeDir('alpha', 'x')).toThrow(StoreError)
    expect(() => p.versionMetaFile('alpha', 'x')).toThrow(StoreError)
    expect(() => p.draftDir('..')).toThrow(StoreError)
    expect(() => p.draftMetaFile('../d')).toThrow(StoreError)
    expect(() => p.draftOverlayFile('a/b')).toThrow(StoreError)
    expect(() => p.sessionFile('a/b')).toThrow(StoreError)
    expect(() => p.modeFile('a/b')).toThrow(StoreError)
    expect(() => p.invocationDir('UP')).toThrow(StoreError)
    expect(() => p.invocationFile('alpha', '../i')).toThrow(StoreError)
    expect(() => p.stagingDir('.bad')).toThrow(StoreError)
  })

  test('emitChange passes optional id and sessionId cleanly', () => {
    const events: StoreChangeEvent[] = []
    const ctx = makeCtx('/tmp/unused', events)
    emitChange(ctx, ['teammates'])
    emitChange(ctx, ['drafts'], 'alpha')
    emitChange(ctx, ['modes'], 's1', 's1')
    expect(events).toEqual([{topics: ['teammates']}, {topics: ['drafts'], id: 'alpha'}, {topics: ['modes'], id: 's1', sessionId: 's1'}])
  })
})

describe('storeCore locks', () => {
  test('slug, session and draft locks serialize per key and release after rejection', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const order: string[] = []
    const sessOrder: string[] = []
    let releaseA: () => void = () => {}
    const gateA = new Promise<void>(resolve => {
      releaseA = resolve
    })
    const p1 = acquireSlugLock(ctx, 'alpha', async () => {
      order.push('a:start')
      await gateA
      order.push('a:end')
      throw new Error('boom')
    })
    const p2 = acquireSlugLock(ctx, 'alpha', async () => {
      order.push('b:start')
      return 'b-ok'
    })
    const p3 = acquireSessionLock(ctx, 'sess-1', async () => {
      sessOrder.push('s1')
      return 1
    })
    const p4 = acquireSessionLock(ctx, 'sess-1', async () => {
      sessOrder.push('s2')
      return 2
    })
    const p5 = acquireDraftLock(ctx, 'draft-1', async () => 'd1')
    const p6 = acquireDraftLock(ctx, 'draft-1', async () => 'd2')
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(order).toEqual(['a:start'])
    releaseA()
    await expectStoreError(
      p1.catch((err: unknown) => {
        throw new StoreError('wrapped', String(err))
      }),
      'wrapped',
    )
    expect(await p2).toBe('b-ok')
    expect(await Promise.all([p3, p4])).toEqual([1, 2])
    expect(await Promise.all([p5, p6])).toEqual(['d1', 'd2'])
    expect(order).toEqual(['a:start', 'a:end', 'b:start'])
    expect(sessOrder).toEqual(['s1', 's2'])
    expect(ctx.mutex.size()).toBe(0)
    await expectStoreError(
      Promise.resolve().then(() => acquireSlugLock(ctx, 'bad slug', async () => 'slug-ok')),
      'tm/invalid-request',
    )
    await expectStoreError(
      Promise.resolve().then(() => acquireSessionLock(ctx, '../s', async () => 'sess-ok')),
      'tm/invalid-request',
    )
    await expectStoreError(
      Promise.resolve().then(() => acquireDraftLock(ctx, 'a/b', async () => 'draft-ok')),
      'tm/invalid-request',
    )
  })
})

describe('storeCore fs and json helpers', () => {
  test('isFile, isDir, isPathPresent, listSubdirectories, listJsonFiles, parseJsonSafe, treeText', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const p = pathsFor(ctx)
    await mkdir(join(p.teammatesRoot, 'b-dir'), {recursive: true})
    await mkdir(join(p.teammatesRoot, 'a-dir'), {recursive: true})
    await writeFile(join(p.teammatesRoot, 'file.txt'), 'hi')
    await writeFile(join(p.teammatesRoot, 'x.json'), '{}')
    expect(await isFile(join(p.teammatesRoot, 'file.txt'))).toBe(true)
    expect(await isFile(join(p.teammatesRoot, 'a-dir'))).toBe(false)
    expect(await isFile(join(p.teammatesRoot, 'missing'))).toBe(false)
    expect(await isDir(join(p.teammatesRoot, 'a-dir'))).toBe(true)
    expect(await isDir(join(p.teammatesRoot, 'file.txt'))).toBe(false)
    expect(await isDir(join(p.teammatesRoot, 'missing'))).toBe(false)
    expect(await isPathPresent(join(p.teammatesRoot, 'a-dir'))).toBe(true)
    expect(await isPathPresent(join(p.teammatesRoot, 'nope'))).toBe(false)
    expect(await listSubdirectories(p.teammatesRoot)).toEqual(['a-dir', 'b-dir'])
    expect(await listSubdirectories(join(root, 'absent'))).toEqual([])
    expect(await listJsonFiles(p.teammatesRoot)).toEqual([join(p.teammatesRoot, 'x.json')])
    expect(await listJsonFiles(join(root, 'absent'))).toEqual([])
    expect(parseJsonSafe('{"a":1}')).toEqual({a: 1})
    expect(parseJsonSafe('{bad')).toBe(null)
    const tree: CapabilityTree = {'a.txt': enc('hello')}
    expect(treeText(tree, 'a.txt')).toBe('hello')
    expect(treeText(tree, 'b.txt')).toBe(null)
  })
})

describe('storeCore session bindings', () => {
  test('save and load binding updates read model after atomic write', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    expect(ctx.readModel.sessionBindings.size).toBe(0)
    const b = makeBinding({acceptedVersions: ['0.2.0', 5 as unknown as string], activeDraftId: 'd-1'})
    await saveSessionBinding(ctx, b)
    expect(ctx.readModel.sessionBindings.get('sess-1')).toEqual(b)
    const loaded = await loadSessionBinding(ctx, 'sess-1')
    expect(loaded).toEqual({...b, acceptedVersions: ['0.2.0']})
    expect(await loadSessionBinding(ctx, 'absent')).toBe(null)
  })

  test('loadSessionBinding returns null for corrupt or invalid records', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const file = pathsFor(ctx).sessionFile('sess-1')
    await mkdir(pathsFor(ctx).sessionsRoot, {recursive: true})
    await writeFile(file, '{corrupt', 'utf8')
    expect(await loadSessionBinding(ctx, 'sess-1')).toBe(null)
    await writeFile(file, JSON.stringify([1, 2]), 'utf8')
    expect(await loadSessionBinding(ctx, 'sess-1')).toBe(null)
    const variants: unknown[] = [
      makeBinding({sessionId: '../bad'}),
      makeBinding({tmSlug: 5 as unknown as string}),
      makeBinding({kind: 'weird' as SessionBinding['kind']}),
      makeBinding({title: 9 as unknown as string}),
      makeBinding({activeDraftId: 7 as unknown as string}),
      makeBinding({createdAt: 'x' as unknown as number}),
      makeBinding({lastActivityAt: undefined as unknown as number}),
      makeBinding({purpose: 'other' as SessionBinding['purpose']}),
    ]
    for (const v of variants) {
      expect(normalizeSessionBinding(v)).toBe(null)
      await atomicWriteJson(file, v)
      expect(await loadSessionBinding(ctx, 'sess-1')).toBe(null)
    }
    const noOpt = makeBinding({purpose: undefined as unknown as SessionBinding['purpose'], activeDraftId: undefined as unknown as string, acceptedVersions: 'bad' as unknown as string[]})
    const norm = normalizeSessionBinding(noOpt)
    expect(norm).toEqual(makeBinding({purpose: 'train', activeDraftId: null, acceptedVersions: []}))
  })
})

describe('storeCore drafts and snapshots', () => {
  test('draft bundle save, load, list and malformed variants', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const p = pathsFor(ctx)
    expect(await listDraftMetaFiles(ctx)).toEqual([])
    const bundle = {meta: makeDraftMeta(), overlay: {'context:rule': {deleted: false, kind: 'context', text: 'Rule text'} as UnitTarget}}
    await saveDraftBundle(ctx, bundle)
    expect(await loadDraftBundle(ctx, 'draft-1')).toEqual(bundle)
    await saveDraftBundle(ctx, {...bundle, meta: makeDraftMeta({id: 'draft-2'})})
    expect(await listDraftMetaFiles(ctx)).toEqual(['draft-1', 'draft-2'])
    expect(await loadDraftBundle(ctx, 'missing')).toBe(null)
    await mkdir(p.draftDir('empty-dir'), {recursive: true})
    await mkdir(p.draftDir('bad-meta'), {recursive: true})
    await writeFile(p.draftMetaFile('bad-meta'), 'not json')
    await mkdir(p.draftDir('no-ov'), {recursive: true})
    await atomicWriteJson(p.draftMetaFile('no-ov'), makeDraftMeta({id: 'no-ov'}))
    await mkdir(p.draftDir('bad-ov'), {recursive: true})
    await atomicWriteJson(p.draftMetaFile('bad-ov'), makeDraftMeta({id: 'bad-ov'}))
    await writeFile(p.draftOverlayFile('bad-ov'), '{broken')
    await mkdir(p.draftDir('arr-ov'), {recursive: true})
    await atomicWriteJson(p.draftMetaFile('arr-ov'), makeDraftMeta({id: 'arr-ov'}))
    await atomicWriteJson(p.draftOverlayFile('arr-ov'), {good: {deleted: true}, bad: 123})
    await mkdir(join(p.draftsRoot, '.hidden'), {recursive: true})
    await atomicWriteJson(join(p.draftsRoot, '.hidden', 'meta.json'), makeDraftMeta({id: 'hidden'}))
    await writeFile(join(p.draftsRoot, 'plain.json'), '{}')
    expect(await listDraftMetaFiles(ctx)).toEqual(['arr-ov', 'bad-meta', 'bad-ov', 'draft-1', 'draft-2', 'no-ov'])
    expect(await loadDraftBundle(ctx, 'bad-meta')).toBe(null)
    expect(await loadDraftBundle(ctx, 'no-ov')).toEqual({meta: makeDraftMeta({id: 'no-ov'}), overlay: {}})
    expect(await loadDraftBundle(ctx, 'bad-ov')).toEqual({meta: makeDraftMeta({id: 'bad-ov'}), overlay: {}})
    expect(await loadDraftBundle(ctx, 'arr-ov')).toEqual({meta: makeDraftMeta({id: 'arr-ov'}), overlay: {good: {deleted: true}}})
    expect(normalizeDraftMeta({})).toBe(null)
    expect(normalizeDraftMeta(7)).toBe(null)
    expect(normalizeDraftMeta(makeDraftMeta({id: 'a/b'}))).toBe(null)
    expect(normalizeDraftMeta(makeDraftMeta({kind: 'x' as DraftMeta['kind']}))).toBe(null)
    expect(normalizeDraftMeta(makeDraftMeta({tmSlug: 1 as unknown as string}))).toBe(null)
    expect(normalizeDraftMeta(makeDraftMeta({title: 1 as unknown as string}))).toBe(null)
    expect(normalizeDraftMeta(makeDraftMeta({createdAt: 'a' as unknown as number}))).toBe(null)
    const minimal = makeDraftMeta({sourceSessionId: undefined, sourceSessionTitle: undefined, baseVersion: undefined})
    expect(normalizeDraftMeta(minimal)).toEqual(makeDraftMeta({sourceSessionId: null, sourceSessionTitle: null, baseVersion: null}))
    expect(normalizeDraftMeta(makeDraftMeta({updatedAt: 'x' as unknown as number}))).toBe(null)
  })

  test('active working tree and version helpers', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const p = pathsFor(ctx)
    expect(await readActiveVersionMeta(ctx, 'alpha')).toBe(null)
    expect(await readWorkingTreeIfExists(ctx, 'alpha')).toBe(null)
    await expectStoreError(requireWorkingTree(ctx, 'alpha'), 'tm/not-found')
    await mkdir(p.teammateDir('alpha'), {recursive: true})
    expect(await readActiveVersionMeta(ctx, 'alpha')).toBe(null)
    await expectStoreError(requireWorkingTree(ctx, 'alpha'), 'tm/not-found')
    const raw = serializeTeammateMd({name: 'alpha', title: 'Alpha', summary: 'Sum', version: '1.0.0', hue: 'celadon', tags: []}, 'Body line\n')
    await writeFile(join(p.teammateDir('alpha'), 'TEAMMATE.md'), raw)
    expect((await readActiveVersionMeta(ctx, 'alpha'))?.front.version).toBe('1.0.0')
    const wt = await requireWorkingTree(ctx, 'alpha')
    expect(treeText(wt, 'TEAMMATE.md')).toBe(raw)
    expect(await listVersionKeys(ctx, 'alpha')).toEqual([])
    expect(await hasSnapshotFor(ctx, 'alpha')).toBe(false)
    expect(await hasSnapshotFor(ctx, 'alpha', '1.0.0')).toBe(false)
    await mkdir(join(p.versionsRoot, 'alpha', '10.0.0'), {recursive: true})
    await mkdir(join(p.versionsRoot, 'alpha', '0.10.0', 'tree'), {recursive: true})
    await writeSnapshotDir(p.versionDir('alpha', '0.2.0'), {'TEAMMATE.md': enc(raw)}, {version: '0.2.0', createdAt: 5, note: 'n', origin: 'init', treeHash: 'h'})
    await mkdir(join(p.versionsRoot, 'alpha', 'not-semver'), {recursive: true})
    expect(await listVersionKeys(ctx, 'alpha')).toEqual(['0.2.0', '0.10.0', '10.0.0'])
    expect(await hasSnapshotFor(ctx, 'alpha')).toBe(true)
    expect(await hasSnapshotFor(ctx, 'alpha', '0.10.0')).toBe(true)
    expect(await readSnapshotTree(ctx, 'alpha', '0.10.0')).toEqual({})
    expect(await readSnapshotTree(ctx, 'alpha', '9.9.9')).toBe(null)
    const snapTree = await readSnapshotTree(ctx, 'alpha', '0.2.0')
    expect(treeText(snapTree ?? {}, 'TEAMMATE.md')).toBe(raw)
    expect(await readSnapshotMeta(ctx, 'alpha', '0.2.0')).toEqual({version: '0.2.0', createdAt: 5, note: 'n', origin: 'init', treeHash: 'h'})
    expect(await readSnapshotMeta(ctx, 'alpha', '10.0.0')).toEqual({version: '10.0.0', createdAt: 0, note: '', origin: 'snapshot'})
    await atomicWriteJson(p.versionMetaFile('alpha', '10.0.0'), [1])
    expect(await readSnapshotMeta(ctx, 'alpha', '10.0.0')).toEqual({version: '10.0.0', createdAt: 0, note: '', origin: 'snapshot'})
    await atomicWriteJson(p.versionMetaFile('alpha', '10.0.0'), {version: 5, createdAt: 'x', note: 2, origin: 3, sourceDraftId: 1, sourceDraftTitle: 't', sourceSessionId: 's'})
    expect(await readSnapshotMeta(ctx, 'alpha', '10.0.0')).toEqual({version: '10.0.0', createdAt: 0, note: '', origin: 'snapshot', sourceDraftTitle: 't', sourceSessionId: 's'})
  })

  test('existingSlugs unions teammates, versions and read model', async () => {
    const root = await makeRoot()
    const ctx = makeCtx(root)
    const p = pathsFor(ctx)
    await mkdir(p.teammateDir('live-one'), {recursive: true})
    await mkdir(join(p.versionsRoot, 'archived-one', '0.1.0'), {recursive: true})
    await mkdir(join(p.teammatesRoot, 'Bad Name'), {recursive: true})
    ctx.readModel.teammates.set('cached-one', {} as unknown as TeammateSummary)
    const slugs = await existingSlugs(ctx)
    expect(slugs.has('live-one')).toBe(true)
    expect(slugs.has('archived-one')).toBe(true)
    expect(slugs.has('cached-one')).toBe(true)
    expect(slugs.has('Bad Name')).toBe(false)
  })
})

describe('read model trackers and mapPool', () => {
  test('updateUnratedReadModel tracks only settled unrated segments capped', () => {
    const map = new Map<string, TaskInvocation[]>()
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i1', status: 'completed', startedAt: 100}))
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i2', status: 'completed', startedAt: 200}))
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i3', status: 'completed', startedAt: 150}))
    expect(map.get('r1')?.map(x => x.id)).toEqual(['i2', 'i3', 'i1'])
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i2', status: 'completed', startedAt: 250, userScore: 9}))
    expect(map.get('r1')?.map(x => x.id)).toEqual(['i3', 'i1'])
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i3', status: 'running', startedAt: 150}))
    updateUnratedReadModel(map, 'r1', makeInv({id: 'i1', status: 'completed', startedAt: 100, agentScore: 7}))
    expect(map.has('r1')).toBe(false)
    updateUnratedReadModel(map, 'r2', makeInv({id: 'u1', status: 'completed', startedAt: 10}))
    updateUnratedReadModel(map, 'r2', makeInv({id: 'u1', status: 'completed', startedAt: 20}))
    expect(map.get('r2')?.map(x => x.startedAt)).toEqual([20])
    for (let i = 1; i <= 25; i += 1) {
      updateUnratedReadModel(map, 'r3', makeInv({id: `c-${i}`, status: 'completed', startedAt: i}))
    }
    expect(map.get('r3')?.length).toBe(20)
    expect(map.get('r3')?.at(0)?.id).toBe('c-25')
    updateUnratedReadModel(map, 'r3', makeInv({id: 'c-25', status: 'completed', startedAt: 30}), 3)
    expect(map.get('r3')?.length).toBe(3)
  })

  test('trackInvocationInReadModel maintains slug, child and segment maps', () => {
    const rm = createReadModel()
    trackInvocationInReadModel(rm, makeInv({id: 'i1', segment: 1, childSessionId: null, status: 'completed'}))
    expect(rm.invocationSlugs.get('i1')).toBe('alpha')
    expect(rm.childMap.size).toBe(0)
    trackInvocationInReadModel(rm, makeInv({id: 'i2', segment: 2, childSessionId: 'c-1', tmVersion: '0.2.0', status: 'completed'}))
    trackInvocationInReadModel(rm, makeInv({id: 'i0', segment: 1, childSessionId: 'c-1', tmVersion: '0.1.0', status: 'completed'}))
    expect(rm.childMap.get('c-1')).toEqual({tmSlug: 'alpha', lastVersion: '0.2.0'})
    expect(rm.latestSegmentByChild.get('c-1')?.id).toBe('i2')
    trackInvocationInReadModel(rm, makeInv({id: 'i3', segment: 3, childSessionId: 'c-1', tmVersion: '0.3.0', status: 'completed'}))
    expect(rm.childMap.get('c-1')?.lastVersion).toBe('0.3.0')
  })

  test('mapPool preserves order and respects concurrency limit', async () => {
    expect(await mapPool([], 4, async x => x)).toEqual([])
    expect(await mapPool([1, 2, 3], 0, async x => x * 2)).toEqual([2, 4, 6])
    let active = 0
    let peak = 0
    const out = await mapPool([10, 20, 30, 40, 50], 2, async n => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 10))
      active -= 1
      return n + 1
    })
    expect(out).toEqual([11, 21, 31, 41, 51])
    expect(peak).toBe(2)
    let failed = false
    try {
      await mapPool([1, 2], 1, async n => {
        if (n === 2) throw new Error('pool-fail')
        return n
      })
    } catch (err) {
      failed = err instanceof Error && err.message === 'pool-fail'
    }
    expect(failed).toBe(true)
  })
})

test('trackInvocationInReadModel and updateUnratedReadModel enforce FIFO index caps and newer-wins merge', () => {
  const rm = createReadModel()
  for (const id of ['i1', 'i2', 'i3']) {
    trackInvocationInReadModel(rm, {id, tmSlug: 'alpha', rootSessionId: 'r1', childSessionId: null, segment: 1, tmVersion: '0.1.0'} as unknown as Parameters<typeof trackInvocationInReadModel>[1], 2)
  }
  expect(rm.invocationSlugs.has('i1')).toBe(false)
  expect(rm.invocationSlugs.has('i3')).toBe(true)
  trackInvocationInReadModel(
    rm,
    {id: 'i3', tmSlug: 'beta', rootSessionId: 'r1', childSessionId: null, segment: 1, tmVersion: '0.1.0'} as unknown as Parameters<typeof trackInvocationInReadModel>[1],
    2,
  )
  expect(rm.invocationSlugs.get('i3')).toBe('beta')
  for (const rid of ['r-a', 'r-b', 'r-c']) {
    updateUnratedReadModel(
      rm.unratedSettled,
      rid,
      {id: `u-${rid}`, tmSlug: 'alpha', status: 'completed', startedAt: 10, agentScore: null, userScore: null} as unknown as Parameters<typeof trackInvocationInReadModel>[1],
      20,
      2,
    )
  }
  expect(rm.unratedSettled.has('r-a')).toBe(false)
  expect(rm.unratedSettled.has('r-c')).toBe(true)
})
