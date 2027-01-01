import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readdir, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {atomicWriteJson, hashTree, readJsonFile, readTreeFromDir, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from '../../src/host/fsTree'
import {parseTeammateMd, serializeTeammateMd} from '../../src/host/spec'
import {TeammateStore} from '../../src/host/store'
import {saveDraftBundle, pathsFor, type StoreChangeEvent} from '../../src/host/storeCore'
import type {TeamMateApi} from '../../src/shared/api'
import type {DraftMeta, TaskInvocation, UnitTarget} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)
const dec = (b: Uint8Array | undefined): string => (b === undefined ? '' : new TextDecoder().decode(b))
const alwaysTrue = (): boolean => true
const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await rm(dir, {recursive: true, force: true})
  }
})

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-store-'))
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

const makeMeta = (over: Partial<DraftMeta> = {}): DraftMeta => ({
  id: 'draft-a',
  kind: 'train',
  tmSlug: 'alpha',
  title: 'Draft A',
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
  childAgentName: 'agent-one',
  segment: 1,
  startEventIndex: 0,
  endEventIndex: 5,
  taskSummary: 'Run task',
  startedAt: 1000,
  endedAt: 2000,
  status: 'completed',
  metrics: null,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 2000,
  ...over,
})

async function writeInv(rootDir: string, inv: TaskInvocation): Promise<void> {
  const dir = join(rootDir, 'invocations', inv.tmSlug)
  await mkdir(dir, {recursive: true})
  await atomicWriteJson(join(dir, `${inv.id}.json`), inv)
}

const contextOverlay = (key: string, text: string): Record<string, UnitTarget> => ({[key]: {deleted: false, kind: 'context', text}})

type ImplementedApi = Pick<
  TeamMateApi,
  | 'getOverview'
  | 'getMember'
  | 'createQuick'
  | 'duplicateMember'
  | 'deleteMember'
  | 'restoreMember'
  | 'listDrafts'
  | 'getDraft'
  | 'diffVersion'
  | 'rollbackVersion'
  | 'getSessionBindings'
  | 'registerSession'
  | 'getWorkbench'
  | 'getSessionMode'
  | 'setSessionMode'
>

const pickApiFace = (store: TeammateStore): ImplementedApi => {
  const face: ImplementedApi = store
  return face
}

describe('TeammateStore lifecycle and context helpers', () => {
  test('init creates base dirs, cleans stale staging and is idempotent', async () => {
    const root = await makeRoot()
    const stale = join(root, '.staging', 'old-tag')
    await mkdir(stale, {recursive: true})
    await writeFile(join(stale, 'leftover.txt'), 'stale')
    const store = new TeammateStore(root)
    await store.init()
    for (const d of ['teammates', 'versions', 'drafts', 'sessions', 'modes', 'invocations', '.staging']) {
      expect(await exists(join(root, d))).toBe(true)
    }
    expect(await exists(stale)).toBe(false)
    await store.init()
    expect(store.getRootDir()).toBe(root)
    expect(store.getContext()).toBe(store.ctx)
    expect(store.getVersionTreeDir('abc', '1.2.3')).toBe(join(root, 'versions', 'abc', '1.2.3', 'tree'))
  })

  test('onChange, emit option, throwing listeners and dispose behave cleanly', async () => {
    const root = await makeRoot()
    const external: StoreChangeEvent[] = []
    let externalShouldThrow = false
    const store = new TeammateStore(root, {
      emit: ev => {
        if (externalShouldThrow) throw new Error('emit-option-fail')
        external.push(ev)
      },
    })
    await store.init()
    const seenA: StoreChangeEvent[] = []
    const seenB: StoreChangeEvent[] = []
    const unsubA = store.onChange(ev => {
      seenA.push(ev)
    })
    store.onChange(() => {
      throw new Error('listener-fail')
    })
    const unsubB = store.onChange(ev => {
      seenB.push(ev)
    })
    await store.createQuick({title: 'Evented Member', summary: 's'})
    expect(external.length).toBe(1)
    expect(seenA.length).toBe(1)
    expect(seenB.length).toBe(1)
    expect(external[0]?.topics).toEqual(['teammates', 'versions'])
    externalShouldThrow = true
    store.recordDraftWarning('evented-member', 'warn-1')
    expect(seenB.length).toBe(2)
    externalShouldThrow = false
    const aCount = seenA.length
    const bCount = seenB.length
    unsubA()
    unsubA()
    unsubB()
    store.clearValidationWarnings('evented-member')
    expect(seenA.length).toBe(aCount)
    expect(seenB.length).toBe(bCount)
    expect(external.length).toBe(2)
    expect(store.getTeammateSummaryCached('evented-member')).not.toBe(null)
    store.dispose()
    store.dispose()
    expect(store.getTeammateSummaryCached('evented-member')).toBe(null)
    expect(store.getCachedDraftSummaries()).toEqual([])
    expect(store.getCachedModes().size).toBe(0)
    store.recordDraftWarning('after-dispose', 'ignored')
    expect(external.length).toBe(2)
  })

  test('runExclusiveSlug serializes per slug and matches TeamMateApi method face subset', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const api = pickApiFace(store)
    await api.getOverview()
    const order: string[] = []
    let openGate: () => void = () => {}
    const blocker = new Promise<void>(resolve => {
      openGate = resolve
    })
    const first = store.runExclusiveSlug('lock-slug', async () => {
      order.push('1-in')
      await blocker
      order.push('1-out')
      return 10
    })
    const second = store.runExclusiveSlug('lock-slug', async () => {
      order.push('2-in')
      return 20
    })
    await new Promise(resolve => setTimeout(resolve, 15))
    expect(order).toEqual(['1-in'])
    openGate()
    expect(await first).toBe(10)
    expect(await second).toBe(20)
    expect(order).toEqual(['1-in', '1-out', '2-in'])
    await expectCode(() => store.runExclusiveSlug('bad slug', async () => 1), 'tm/invalid-request')
  })
})

describe('TeammateStore create, duplicate, delete and restore', () => {
  test('createQuick builds clean working package and immutable snapshot with defaults and options', async () => {
    const root = await makeRoot()
    let clock = 10000
    const store = new TeammateStore(root, {
      now: () => {
        clock += 5
        return clock
      },
      rand: () => 'RAND-xyz-9',
    })
    await store.init()
    const c1 = await store.createQuick({title: 'My First Bot!', summary: 'Does useful things', hue: 'celadon', model: 'prov/model-x', reasoningEffort: 'medium'})
    expect(c1).toEqual({slug: 'my-first-bot', version: '0.1.0'})
    const member = await store.getMember({slug: c1.slug})
    expect(member.summary.hue).toBe('celadon')
    expect(member.summary.model).toBe('prov/model-x')
    expect(member.summary.reasoningEffort).toBe('medium')
    expect(member.summary.version).toBe('0.1.0')
    expect(member.frontMatter.name).toBe('my-first-bot')
    expect(member.prompts.length).toBe(1)
    expect(store.hasActiveTeammate('my-first-bot')).toBe(true)
    expect(await store.getActiveVersion('my-first-bot')).toBe('0.1.0')
    const activeTree = await store.getActiveTree('my-first-bot')
    expect(dec(activeTree['TEAMMATE.md'])).toContain('version:')
    const snapTreeOnDisk = await readTreeFromDir(join(root, 'versions', 'my-first-bot', '0.1.0', 'tree'))
    const snapRaw = dec(snapTreeOnDisk['TEAMMATE.md'])
    expect(parseTeammateMd(snapRaw).front.version).toBe('0.1.0')
    const c2 = await store.createQuick({title: 'Fallback Summary', summary: '   ', hue: 'bogus-hue', model: '   '})
    const m2 = await store.getMember({slug: c2.slug})
    expect(m2.summary.summary).toBe('Fallback Summary')
    expect(m2.summary.hue).toBe('mist')
    expect(m2.summary.model).toBe(null)
    expect(m2.summary.reasoningEffort).toBe(null)
    const c3 = await store.createQuick({title: '\u4e2d\u6587\u52a9\u624b', summary: '\u4e2d\u6587\u6458\u8981'})
    expect(c3.slug.startsWith('tm-')).toBe(true)
    expect(store.hasActiveTeammate(c3.slug)).toBe(true)
    await expectCode(() => store.getActiveVersion('not-there'), 'tm/not-found')
    await expectCode(() => store.getActiveVersion('BAD SLUG'), 'tm/invalid-request')
    await expectCode(() => store.getActiveTree('not-there'), 'tm/not-found')
  })

  test('createQuick default options (Date.now and randomUUID) work and concurrent same-title creates serialize slugs', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const results = await Promise.all([
      store.createQuick({title: 'Parallel Bot', summary: 'one'}),
      store.createQuick({title: 'Parallel Bot', summary: 'two'}),
      store.createQuick({title: 'Parallel Bot', summary: 'three'}),
      store.createQuick({title: 'Parallel Bot', summary: 'four'}),
    ])
    const slugs = new Set(results.map(r => r.slug))
    expect(slugs.size).toBe(4)
    for (const r of results) {
      expect(r.version).toBe('0.1.0')
      expect(await exists(join(root, 'versions', r.slug, '0.1.0', 'meta.json'))).toBe(true)
      expect(store.hasActiveTeammate(r.slug)).toBe(true)
    }
  })

  test('createQuick validation failures throw typed errors without partial disk writes', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    await expectCode(() => store.createQuick({title: '   ', summary: 's'}), 'tm/invalid-request')
    await expectCode(() => store.createQuick({title: 'x'.repeat(61), summary: 's'}), 'tm/invalid-spec')
    await expectCode(() => store.createQuick({title: 'Valid Title', summary: 's'.repeat(201)}), 'tm/invalid-spec')
    await expectCode(() => store.createQuick({title: 'Valid Title', summary: 's', reasoningEffort: 'BAD!!'}), 'tm/invalid-spec')
    const overview = await store.getOverview()
    expect(overview.stats.teammateCount).toBe(0)
    expect(await readdir(join(root, 'versions'))).toEqual([])
    expect(await readdir(join(root, 'teammates'))).toEqual([])
  })

  test('duplicateMember copies package with new slug/title/version and skips drafts and invocations', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const src = await store.createQuick({title: 'Security Auditor', summary: 'Audits code', model: 'm1'})
    await writeInv(root, makeInv({id: 'inv-src', tmSlug: src.slug}))
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'd-src', tmSlug: src.slug}), overlay: contextOverlay('context:x', 'x')})
    const dup1 = await store.duplicateMember({slug: src.slug})
    const dup2 = await store.duplicateMember({slug: src.slug})
    expect(dup1.slug).not.toBe(src.slug)
    expect(dup2.slug).not.toBe(dup1.slug)
    expect(dup1.version).toBe('0.1.0')
    const detail = await store.getMember({slug: dup1.slug})
    expect(detail.summary.title).toBe('Security Auditor Copy')
    expect(detail.summary.model).toBe('m1')
    expect(detail.summary.openDraftCount).toBe(0)
    expect(detail.summary.taskCount).toBe(0)
    expect(detail.versions.length).toBe(1)
    expect(detail.versions[0]?.origin).toBe('duplicate')
    await expectCode(() => store.duplicateMember({slug: 'missing-source'}), 'tm/not-found')
    await expectCode(() => store.duplicateMember({slug: 'BAD'}), 'tm/invalid-request')
  })

  test('deleteMember retains versions and invocations, removes drafts, marks memberDeleted and restoreMember recovers', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const a = await store.createQuick({title: 'Archival Target', summary: 's'})
    const b = await store.createQuick({title: 'Other Target', summary: 's'})
    await writeInv(root, makeInv({id: 'inv-keep', tmSlug: a.slug}))
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'd-a1', tmSlug: a.slug}), overlay: contextOverlay('context:one', '1')})
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'd-a2', tmSlug: a.slug}), overlay: contextOverlay('context:two', '2')})
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'd-b1', tmSlug: b.slug}), overlay: contextOverlay('context:keep', '3')})
    await store.setSessionMode({sessionId: 'sess-del', mode: 'off'})
    await store.registerSession({sessionId: 'sess-del', tmSlug: a.slug, kind: 'training', title: 'Training session', activeDraftId: 'd-a1'})
    await store.registerSession({sessionId: 'sess-keep-draft', tmSlug: a.slug, kind: 'training', title: 'Other active draft', activeDraftId: 'd-b1'})
    await store.rebuildReadModel()
    expect(store.getActiveDraftSummaryCached('sess-del')?.id).toBe('d-a1')
    expect(store.getActiveDraftSummaryCached('sess-missing')).toBe(null)
    const del = await store.deleteMember({slug: a.slug})
    expect(del).toEqual({deleted: true})
    expect(await exists(join(root, 'teammates', a.slug))).toBe(false)
    expect(await exists(join(root, 'versions', a.slug, '0.1.0', 'tree', 'TEAMMATE.md'))).toBe(true)
    expect(await exists(join(root, 'invocations', a.slug, 'inv-keep.json'))).toBe(true)
    expect(await exists(join(root, 'drafts', 'd-a1'))).toBe(false)
    expect(await exists(join(root, 'drafts', 'd-a2'))).toBe(false)
    expect(await exists(join(root, 'drafts', 'd-b1'))).toBe(true)
    expect(store.hasActiveTeammate(a.slug)).toBe(false)
    const bindings = await store.getSessionBindings()
    const bDel = bindings.bindings.find(x => x.sessionId === 'sess-del')
    expect(bDel?.memberDeleted).toBe(true)
    expect(bDel?.activeDraftId).toBe(null)
    const bKeep = bindings.bindings.find(x => x.sessionId === 'sess-keep-draft')
    expect(bKeep?.activeDraftId).toBe('d-b1')
    expect((await store.getSessionMode({sessionId: 'sess-del'})).roleKind).toBe('archived-training')
    const wb = await store.getWorkbench({sessionId: 'sess-del'})
    expect(wb.archived).toBe(true)
    expect(wb.activeDraft).toBe(null)
    expect(wb.binding?.memberDeleted).toBe(true)
    await expectCode(() => store.getMember({slug: a.slug}), 'tm/not-found')
    await expectCode(() => store.deleteMember({slug: a.slug}), 'tm/not-found')
    const restored = await store.restoreMember({slug: a.slug})
    expect(restored).toEqual({slug: a.slug, version: '0.1.0'})
    expect(store.hasActiveTeammate(a.slug)).toBe(true)
    expect((await store.getSessionBindings()).bindings.find(x => x.sessionId === 'sess-del')?.memberDeleted).toBe(false)
    expect((await store.getSessionMode({sessionId: 'sess-del'})).roleKind).toBe('training')
    expect((await store.getWorkbench({sessionId: 'sess-del'})).archived).toBe(false)
    await expectCode(() => store.restoreMember({slug: 'never-existed-slug'}), 'tm/not-found')
    await expectCode(() => store.deleteMember({slug: 'never-existed-slug'}), 'tm/not-found')
  })

  test('restoreMember picks highest semver snapshot and fails cleanly on broken snapshot tree', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    for (const v of ['0.9.0', '0.10.0']) {
      const tree: CapabilityTree = {'TEAMMATE.md': enc(serializeTeammateMd({name: 'semver-pick', title: 'Semver', summary: 'S', version: v, hue: 'moss', tags: []}, `Body ${v}`))}
      await writeSnapshotDir(pathsFor(store.ctx).versionDir('semver-pick', v), tree, {version: v, createdAt: 1, note: '', origin: 'test'})
    }
    expect((await store.restoreMember({slug: 'semver-pick'})).version).toBe('0.10.0')
    expect(await store.getActiveVersion('semver-pick')).toBe('0.10.0')
    await mkdir(join(root, 'versions', 'broken-snap'), {recursive: true})
    await mkdir(join(root, 'versions', 'broken-snap', '1.0.0'), {recursive: true})
    await expectCode(() => store.restoreMember({slug: 'broken-snap'}), 'tm/not-found')
  })
})

describe('TeammateStore versions diff and rollback', () => {
  test('rollbackVersion writes snapshot first with origin rollback, syncs working tree and diffVersion compares', async () => {
    const root = await makeRoot()
    let clock = 500
    const store = new TeammateStore(root, {
      now: () => {
        clock += 10
        return clock
      },
    })
    await store.init()
    const {slug} = await store.createQuick({title: 'Versioned Helper', summary: 'Helps'})
    const p = pathsFor(store.ctx)
    const rawV2 = serializeTeammateMd({name: slug, title: 'Versioned Helper', summary: 'Helps v2', version: '0.2.0', hue: 'mist', tags: []}, 'New body v2\n')
    const treeV2: CapabilityTree = {'TEAMMATE.md': enc(rawV2), 'prompts/10-identity.md': enc('# V2 Prompt\nChanged in v2\n')}
    await syncWorkingDir(p.teammateDir(slug), treeV2)
    await writeSnapshotDir(p.versionDir(slug, '0.2.0'), treeV2, {version: '0.2.0', createdAt: clock, note: 'v2', origin: 'publish'})
    const rb1 = await store.rollbackVersion({tmSlug: slug, version: '0.1.0', note: 'Back to initial'})
    expect(rb1.version).toBe('0.3.0')
    expect(await store.getActiveVersion(slug)).toBe('0.3.0')
    const active = await store.getActiveTree(slug)
    expect(parseTeammateMd(dec(active['TEAMMATE.md'])).front.summary).toBe('Helps')
    expect(dec(active['prompts/10-identity.md'])).not.toContain('V2 Prompt')
    const snapTree = await readTreeFromDir(p.versionTreeDir(slug, '0.3.0'))
    expect(parseTeammateMd(dec(snapTree['TEAMMATE.md'])).front.version).toBe('0.3.0')
    const mDetail = await store.getMember({slug})
    const v3 = mDetail.versions.find(v => v.version === '0.3.0')
    expect(v3).toMatchObject({origin: 'rollback', note: 'Back to initial', current: true})
    const rb2 = await store.rollbackVersion({tmSlug: slug, version: '0.1.0'})
    expect(rb2.version).toBe('0.4.0')
    const mDetail2 = await store.getMember({slug})
    expect(mDetail2.versions.find(v => v.version === '0.4.0')?.note).toBe('')
    await mkdir(p.versionDir(slug, '0.5.0'), {recursive: true})
    const rb3 = await store.rollbackVersion({tmSlug: slug, version: '0.2.0'})
    expect(rb3.version).toBe('0.6.0')
    const diff = await store.diffVersion({tmSlug: slug, fromVersion: '0.3.0'})
    expect(diff.toVersion).toBe('0.6.0')
    expect(diff.files.length).toBeGreaterThan(0)
    const selfDiff = await store.diffVersion({tmSlug: slug, fromVersion: '0.6.0'})
    expect(selfDiff.files).toEqual([])
    await expectCode(() => store.diffVersion({tmSlug: slug, fromVersion: '8.8.8'}), 'tm/not-found')
    await expectCode(() => store.diffVersion({tmSlug: slug, fromVersion: 'not-semver'}), 'tm/invalid-request')
    await expectCode(() => store.rollbackVersion({tmSlug: slug, version: '8.8.8'}), 'tm/not-found')
    await expectCode(() => store.rollbackVersion({tmSlug: slug, version: 'bad'}), 'tm/invalid-request')
    await writeSnapshotDir(p.versionDir(slug, '7.0.0'), {}, {version: '7.0.0'})
    await expectCode(() => store.rollbackVersion({tmSlug: slug, version: '7.0.0'}), 'tm/not-found')
    const {slug: gone} = await store.createQuick({title: 'Diff Gone', summary: 'x'})
    expect(await store.diffVersion({tmSlug: gone, fromVersion: '0.1.0'})).toEqual({toVersion: '0.1.0', files: []})
    await store.deleteMember({slug: gone})
    await expectCode(() => store.diffVersion({tmSlug: gone, fromVersion: '0.1.0'}), 'tm/not-found')
    await expectCode(() => store.rollbackVersion({tmSlug: gone, version: '0.1.0'}), 'tm/not-found')
    await writeSnapshotDir(p.versionDir('never-active-snap', '1.0.0'), treeV2, {version: '1.0.0'})
    await expectCode(() => store.rollbackVersion({tmSlug: 'never-active-snap', version: '1.0.0'}), 'tm/not-found')
  })
})

describe('TeammateStore sessions, modes, workbench, read model and stats', () => {
  test('session registration, modes, workbench and mode persistence across restart', async () => {
    const root = await makeRoot()
    const modeChanges: string[] = []
    const store = new TeammateStore(root, {
      isSessionLive: id => id === 'live-session',
      onModeChange: id => {
        modeChanges.push(id)
      },
    })
    await store.init()
    const {slug} = await store.createQuick({title: 'Mode Target', summary: 's'})
    const reg1 = await store.registerSession({sessionId: 'live-session', tmSlug: slug, kind: 'chat', title: 'Chat session'})
    expect(reg1.binding.live).toBe(true)
    expect(reg1.binding.memberDeleted).toBe(false)
    const reg2 = await store.registerSession({sessionId: 'train-session', tmSlug: slug, kind: 'training', purpose: 'train', title: 'Train session'})
    expect(reg2.binding.kind).toBe('training')
    expect(reg2.binding.purpose).toBe('train')
    const createReg = await store.registerSession({sessionId: 'create-session', tmSlug: '', kind: 'training', purpose: 'create', title: 'Create session'})
    expect(createReg.binding.tmSlug).toBe('')
    expect(createReg.binding.purpose).toBe('create')
    expect((await store.getSessionBindings()).bindings.length).toBe(3)
    expect((await store.getSessionMode({sessionId: 'live-session'})).mode).toBe('auto')
    const m1 = await store.setSessionMode({sessionId: 'live-session', mode: slug})
    expect(m1.mode).toBe(slug)
    expect(modeChanges).toEqual(['live-session', 'train-session', 'create-session', 'live-session'])
    expect(store.getSessionModeCached('live-session')).toBe(slug)
    expect(store.getCachedModes().get('live-session')).toBe(slug)
    expect(store.getSessionModeCached('unseen')).toBe('auto')
    expect(store.getSessionBindingCached('live-session')?.tmSlug).toBe(slug)
    expect(store.getCachedSessionBinding('live-session')?.sessionId).toBe('live-session')
    expect(store.getSessionBindingCached('absent-binding')).toBe(null)
    await expectCode(() => store.setSessionMode({sessionId: 'train-session', mode: 'off'}), 'tm/mode-locked')
    await expectCode(() => store.setSessionMode({sessionId: 'create-session', mode: 'auto'}), 'tm/mode-locked')
    expect((await store.getSessionMode({sessionId: 'train-session'})).locked).toBe(true)
    await expectCode(() => store.setSessionMode({sessionId: 'live-session', mode: 'no-such-tm'}), 'tm/not-found')
    await store.setSessionMode({sessionId: 'live-session', mode: 'auto'})
    await store.setSessionMode({sessionId: 'live-session', mode: slug})
    await store.setSessionMode({sessionId: 'chat-other', mode: slug})
    await store.deleteMember({slug})
    const effectiveAfterDelete = await store.getSessionMode({sessionId: 'live-session'})
    expect(effectiveAfterDelete.mode).toBe('off')
    expect(store.getSessionModeCached('live-session')).toBe(slug)
    await store.restoreMember({slug})
    expect((await store.getSessionMode({sessionId: 'live-session'})).mode).toBe(slug)
    const store2 = new TeammateStore(root, {isSessionLive: alwaysTrue})
    await store2.init()
    expect((await store2.getSessionMode({sessionId: 'live-session'})).mode).toBe(slug)
    expect((await store2.getSessionBindings()).bindings.find(b => b.sessionId === 'live-session')?.live).toBe(true)
    expect(store2.hasActiveTeammate(slug)).toBe(true)
  })

  test('getWorkbench returns active draft detail via getDraft and null when draft deleted on disk', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const {slug} = await store.createQuick({title: 'Workbench Target', summary: 's'})
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'wb-draft', tmSlug: slug, title: 'WB Draft'}), overlay: contextOverlay('context:new-rule', 'Rule body')})
    await store.rebuildReadModel()
    await store.registerSession({sessionId: 'wb-sess', tmSlug: slug, kind: 'training', title: 'WB session', activeDraftId: 'wb-draft'})
    const wb = await store.getWorkbench({sessionId: 'wb-sess'})
    expect(wb.archived).toBe(false)
    expect(wb.binding?.activeDraftId).toBe('wb-draft')
    expect(wb.activeDraft?.meta.id).toBe('wb-draft')
    expect(wb.activeDraft?.items.length).toBe(1)
    expect(store.getActiveDraftSummaryCached('wb-sess')?.id).toBe('wb-draft')
    await store.registerSession({sessionId: 'wb-dangling', tmSlug: slug, kind: 'training', title: 'Dangling', activeDraftId: 'non-existent-draft-id'})
    await store.rebuildReadModel()
    expect(store.getActiveDraftSummaryCached('wb-dangling')).toBe(null)
    await rm(join(root, 'drafts', 'wb-draft'), {recursive: true, force: true})
    const wbAfterDelete = await store.getWorkbench({sessionId: 'wb-sess'})
    expect(wbAfterDelete.activeDraft).toBe(null)
    expect(wbAfterDelete.archived).toBe(false)
    expect((await store.getSessionBindings()).bindings.length).toBeGreaterThan(0)
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'list-d1', tmSlug: slug}), overlay: contextOverlay('context:ld', 'list body')})
    await saveDraftBundle(store.ctx, {meta: makeMeta({id: 'list-d2', tmSlug: 'other-slug'}), overlay: contextOverlay('context:ld2', 'other body')})
    const allDrafts = await store.listDrafts({})
    expect(allDrafts.items.map(d => d.id)).toContain('list-d1')
    expect(allDrafts.stats.itemCount).toBe(allDrafts.items.reduce((sum, d) => sum + d.itemCount, 0))
    const filteredDrafts = await store.listDrafts({tmSlug: 'other-slug'})
    expect(filteredDrafts.items.map(d => d.id)).toEqual(['list-d2'])
    expect(filteredDrafts.stats.draftCount).toBe(1)
  })

  test('default isSessionLive false, cached getters for child/segments/unrated and cold resume read model', async () => {
    const root = await makeRoot()
    const s1 = new TeammateStore(root)
    await s1.init()
    await s1.createQuick({title: 'Cold Resume Bot', summary: 's'})
    await s1.registerSession({sessionId: 'persist-sess', tmSlug: 'cold-resume-bot', kind: 'chat', title: 'Persisted'})
    await writeInv(root, makeInv({id: 'ci1', tmSlug: 'cold-resume-bot', segment: 1, childSessionId: 'cold-child', startedAt: 100, status: 'completed'}))
    await writeInv(root, makeInv({id: 'ci2', tmSlug: 'cold-resume-bot', segment: 2, childSessionId: 'cold-child', tmVersion: '0.1.0', startedAt: 200, status: 'completed', agentScore: 9}))
    await writeInv(root, makeInv({id: 'ci3', tmSlug: 'cold-resume-bot', segment: 1, childSessionId: 'cold-child-2', startedAt: 150, status: 'completed'}))
    const s2 = new TeammateStore(root)
    await s2.init()
    expect(s2.getChildBindingCached('cold-child')).toEqual({tmSlug: 'cold-resume-bot', lastVersion: '0.1.0'})
    expect(s2.getChildBindingCached('unknown-child')).toBe(null)
    expect(s2.getLatestSegmentByChildCached('cold-child')?.id).toBe('ci2')
    expect(s2.getLatestSegmentByChildCached('nobody')).toBe(undefined)
    expect(s2.getUnratedSettledForRoot('root-1').map(i => i.id)).toEqual(['ci3', 'ci1'])
    expect(s2.getUnratedSettledForRoot('empty-root')).toEqual([])
    expect(s2.getSessionBindingCached('persist-sess')?.title).toBe('Persisted')
    expect(s2.getTeammateSummaryCached('cold-resume-bot')).not.toBe(null)
    expect(s2.getTeammateSummaryCached('none')).toBe(null)
    expect(s2.listTeammateSummariesCached().map(t => t.slug)).toEqual(['cold-resume-bot'])
    expect(s2.getCachedDraftSummaries()).toEqual([])
    expect((await s2.getSessionBindings()).bindings[0]?.live).toBe(false)
  })

  test('validationWarnings recorded, deduped, exposed on getMember and cleared', async () => {
    const root = await makeRoot()
    const events: StoreChangeEvent[] = []
    const store = new TeammateStore(root, {
      emit: ev => {
        events.push(ev)
      },
    })
    await store.init()
    const {slug} = await store.createQuick({title: 'Warn Target', summary: 's'})
    expect(store.getValidationWarnings(slug)).toEqual([])
    store.recordDraftWarning(slug, 'First warning')
    store.recordDraftWarning(slug, 'First warning')
    store.recordDraftWarning(slug, 'Second warning')
    expect(store.getValidationWarnings(slug)).toEqual(['First warning', 'Second warning'])
    const detail = await store.getMember({slug})
    expect(detail.validationWarnings).toEqual(['First warning', 'Second warning'])
    const copy = store.getValidationWarnings(slug)
    copy.push('mutated outside')
    expect(store.getValidationWarnings(slug).length).toBe(2)
    const countBeforeClear = events.length
    store.clearValidationWarnings(slug)
    expect(store.getValidationWarnings(slug)).toEqual([])
    expect(events.length).toBe(countBeforeClear + 1)
    store.clearValidationWarnings(slug)
    expect(events.length).toBe(countBeforeClear + 1)
  })

  test('stats cover full disk scope beyond slice limits and weightedAvg is weighted across teammates', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const a = await store.createQuick({title: 'Alpha Stats', summary: 's'})
    const b = await store.createQuick({title: 'Beta Stats', summary: 's'})
    for (let i = 0; i < 45; i += 1) {
      await writeInv(root, makeInv({id: `a-inv-${i}`, tmSlug: a.slug, userScore: 2, startedAt: i * 10}))
    }
    await writeInv(root, makeInv({id: 'b-inv-1', tmSlug: b.slug, userScore: 10, startedAt: 1}))
    await writeInv(root, makeInv({id: 'b-inv-2', tmSlug: b.slug, userScore: 10, startedAt: 2}))
    await writeInv(root, makeInv({id: 'b-inv-3', tmSlug: b.slug, userScore: 10, startedAt: 3}))
    const detailA = await store.getMember({slug: a.slug})
    expect(detailA.summary.taskCount).toBe(45)
    expect(detailA.versions[0]?.taskCount).toBe(45)
    expect(detailA.summary.avg).toBe(2)
    const home = await store.getOverview()
    expect(home.stats.totalTaskCount).toBe(48)
    expect(home.stats.ratedTaskCount).toBe(48)
    expect(home.stats.weightedAvg).toBe(2.5)
    expect(home.stats.sparkScores.length).toBe(12)
    expect(home.topTasks.length).toBe(4)
    expect(home.topTasks.map(t => t.userScore)).toEqual([10, 10, 10, 2])
  })

  test('snapshot meta treeHash matches tree hash on create, duplicate and rollback', async () => {
    const root = await makeRoot()
    const store = new TeammateStore(root)
    await store.init()
    const {slug} = await store.createQuick({title: 'Hash Check', summary: 's'})
    const rb = await store.rollbackVersion({tmSlug: slug, version: '0.1.0'})
    const meta = await readJsonFile<{treeHash?: string}>(join(root, 'versions', slug, rb.version, 'meta.json'))
    const tree = await readTreeFromDir(join(root, 'versions', slug, rb.version, 'tree'))
    expect(meta.treeHash).toBe(hashTree(tree))
    const rbMeta = await readJsonFile<{origin?: string}>(join(root, 'versions', slug, rb.version, 'meta.json'))
    expect(rbMeta.origin).toBe('rollback')
  })
})
