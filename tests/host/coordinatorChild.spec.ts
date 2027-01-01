import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {type AgentCtxLike, Coordinator, type CoordinatorDeps, type CoordinatorHostLike, type CoordinatorStoreFace} from '../../src/host/coordinator'
import type {SkillRegistrationLike, SystemPromptSectionInput, ToolGuardExecutionLike, ToolRestrictionLike} from '../../src/host/dshTypes'
import type {CapabilityTree} from '../../src/host/fsTree'
import {TeammateStore} from '../../src/host/store'
import {buildSettledInvocation} from '../../src/host/storeInvocations'
import {ALL_TM_TOOLS, NATIVE_SUBAGENT_TOOLS, PERMISSION_EXEMPT_TOOLS} from '../../src/shared/constants'
import type {SessionBinding, TaskInvocation} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

const tempDirs: string[] = []

afterEach(async () => {
  for (const d of tempDirs.splice(0)) await rm(d, {recursive: true, force: true})
})

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function tmMd(body: string): string {
  return `---\nname: reviewer\ntitle: Reviewer\nsummary: Reviews code\nversion: 0.1.0\nhue: iris\ntags: [code]\n---\n${body}`
}

function skillMd(name: string, desc: string, whenToUse?: string): string {
  const extra = whenToUse === undefined ? '' : `whenToUse: ${whenToUse}\n`
  return `---\nname: ${name}\ndescription: ${desc}\n${extra}---\n\n# ${name}\nSkill body for ${name}.\n`
}

interface ChildCtxRec {
  ctx: AgentCtxLike
  sections: SystemPromptSectionInput[]
  contexts: SystemPromptSectionInput[]
  skills: SkillRegistrationLike[]
  restricts: ToolRestrictionLike[]
  guards: Array<(exec: ToolGuardExecutionLike) => string | undefined>
  disposersRun: number[]
  setThrowOnDispose: (v: boolean) => void
  disposedTotal: () => number
}

function childCtxRec(withSkills = true): ChildCtxRec {
  const sections: SystemPromptSectionInput[] = []
  const contexts: SystemPromptSectionInput[] = []
  const skills: SkillRegistrationLike[] = []
  const restricts: ToolRestrictionLike[] = []
  const guards: Array<(exec: ToolGuardExecutionLike) => string | undefined> = []
  const disposersRun: number[] = []
  let total = 0
  let shouldThrow = false
  const reg =
    (idx: number): (() => void) =>
    () => {
      total += 1
      disposersRun.push(idx)
      if (shouldThrow) throw new Error('child disposer boom')
    }
  const ctx: AgentCtxLike = {
    systemPrompt: {
      section: s => {
        sections.push(s)
        return reg(sections.length)
      },
      context: c => {
        contexts.push(c)
        return reg(100 + contexts.length)
      },
    },
    tools: {
      register: () => reg(900),
      restrict: r => {
        restricts.push(r)
        return reg(200)
      },
      guard: g => {
        guards.push(g)
        return reg(300)
      },
    },
    ...(withSkills
      ? {
          skills: {
            register: sk => {
              skills.push(sk)
              return reg(400 + skills.length)
            },
          },
        }
      : {}),
  }
  return {
    ctx,
    sections,
    contexts,
    skills,
    restricts,
    guards,
    disposersRun,
    setThrowOnDispose: v => {
      shouldThrow = v
    },
    disposedTotal: () => total,
  }
}

function makeChildStore(rootDir: string) {
  const childMap = new Map<string, {tmSlug: string; lastVersion: string}>()
  const latestMap = new Map<string, TaskInvocation>()
  const invStore = new Map<string, TaskInvocation>()
  const modes = new Map<string, string>()
  const bindings = new Map<string, SessionBinding>()
  let nextId = 1

  const save = (inv: TaskInvocation): void => {
    invStore.set(inv.id, inv)
    if (inv.childSessionId !== null) {
      childMap.set(inv.childSessionId, {tmSlug: inv.tmSlug, lastVersion: inv.tmVersion})
      latestMap.set(inv.childSessionId, inv)
    }
  }

  const store: CoordinatorStoreFace = {
    hasActiveTeammate: () => true,
    getSessionBindingCached: id => bindings.get(id) ?? null,
    getSessionModeCached: id => modes.get(id) ?? 'auto',
    getTeammateSummaryCached: () => null,
    getUnratedSettledForRoot: () => [],
    getActiveVersion: () => Promise.resolve('0.1.0'),
    saveInvocation: inv => {
      save(inv)
      return Promise.resolve()
    },
    getInvocation: id => Promise.resolve(invStore.get(id) ?? null),
    rateByAgent: id => Promise.resolve({invocation: invStore.get(id) ?? seedInv('fallback-child'), userScoreKept: false}),
    findInvocationsByRoot: () => Promise.resolve([]),
    writeDraftForSession: () => Promise.reject(new Error('unused draft write')),
    deleteDraftForSession: () => Promise.reject(new Error('unused draft delete')),
    listActiveDraftForSession: () => Promise.resolve(null),
    readDraftPathForSession: (_s, p) => Promise.resolve({path: p, content: ''}),
    getChildBindingCached: id => childMap.get(id) ?? null,
    getLatestSegmentByChildCached: id => latestMap.get(id),
    appendChildSegment: input => {
      const inv = seedInv(input.childSessionId, {id: `app-${nextId++}`, segment: input.segment ?? 2, tmSlug: input.tmSlug, tmVersion: input.tmVersion, startEventIndex: input.startEventIndex ?? 0})
      save(inv)
      return Promise.resolve(inv)
    },
    settleInvocationSegment: req => {
      const inv = invStore.get(req.invocationId) ?? seedInv('fallback')
      const next = buildSettledInvocation(inv, req, Date.now())
      save(next)
      return Promise.resolve(next)
    },
    finishInvocationSegment: req => {
      const inv = invStore.get(req.invocationId) ?? seedInv('fallback')
      const next = buildSettledInvocation(inv, {...req, status: req.reasonKind === 'aborted' ? 'aborted' : 'completed'}, Date.now())
      save(next)
      return Promise.resolve(next)
    },
    listTeammateSummariesCached: () => [],
    getActiveDraftSummaryCached: () => null,
    getVersionTreeDir: (slug, version) => join(rootDir, 'versions', slug, version, 'tree'),
  }
  return {store, childMap, latestMap, invStore}
}

function seedInv(childSessionId: string, overrides: Partial<TaskInvocation> = {}): TaskInvocation {
  const t = Date.now()
  return {
    id: `seed-${childSessionId}`,
    tmSlug: 'reviewer',
    tmVersion: '0.1.0',
    rootSessionId: 'root-parent',
    childSessionId,
    childAgentName: null,
    segment: 1,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: 'task',
    startedAt: t,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: t,
    ...overrides,
  }
}

function rootBus() {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const rootPrompts = childCtxRec(false)
  const ctx: CoordinatorHostLike = {
    get: () => void 0,
    on: (event, cb) => {
      const arr = handlers.get(event) ?? []
      arr.push(cb)
      handlers.set(event, arr)
      return () => {
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter(x => x !== cb),
        )
      }
    },
  }
  const emit = async (event: string, payload: unknown): Promise<void> => {
    for (const h of handlers.get(event) ?? []) await h(payload)
  }
  return {ctx, rootPrompts, emit}
}

function baseDeps(_rootDir: string, store: CoordinatorStoreFace): {deps: CoordinatorDeps; rb: ReturnType<typeof rootBus>} {
  const rb = rootBus()
  return {rb, deps: {ctx: rb.ctx, store, systemPrompt: rb.rootPrompts.ctx.systemPrompt, tools: rb.rootPrompts.ctx.tools}}
}

describe('Coordinator child injection from immutable snapshot', () => {
  test('fresh pending TM child receives resume, sorted prompt blocks, context/preloads, skills, single restrict and guard', async () => {
    const rootDir = await tempDir('tm-coord-child-')
    const cs = makeChildStore(rootDir)
    const versionTreeDir = cs.store.getVersionTreeDir('reviewer', '0.1.0')
    cs.childMap.set('child-fresh-1', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const tree: CapabilityTree = {
      'TEAMMATE.md': enc(tmMd('\nYou are the immutable reviewer persona.\n')),
      'prompts/20-second.md': enc('Second prompt block.'),
      'prompts/05-first.md': enc('First prompt block.'),
      'context/voice.md': enc('Speak calmly and precisely.'),
      'skills/audit/SKILL.md': enc(skillMd('audit', 'Audit code', 'when auditing')),
      'skills/format/SKILL.md': enc(skillMd('format', 'Format code')),
      'permissions.yaml': enc('version: 1\ntools:\n  allow: [read, web_fetch]\n  deny: [bash]\n'),
      'resources.yaml': enc(
        [
          'version: 1',
          'resources:',
          '  - name: bundled-guide',
          '    kind: file',
          '    target: resources/guide.md',
          '    usage: bundled reference',
          '    mode: preload',
          '    bundled: true',
          '  - name: ext-preload',
          '    kind: file',
          '    target: notes/ext.md',
          '    usage: external notes',
          '    mode: preload',
          '    bundled: false',
          '  - name: ext-ondemand',
          '    kind: file',
          '    target: notes/later.md',
          '    usage: later reading',
          '    mode: on-demand',
          '    bundled: false',
          '',
        ].join('\n'),
      ),
      'resources/guide.md': enc('BUNDLED_PRELOAD_CONTENT'),
    }
    const extCwd = await tempDir('tm-child-ext-cwd-')
    const externalReads: string[] = []
    const {deps} = baseDeps(rootDir, cs.store)
    const coord = new Coordinator({
      ...deps,
      readSnapshotTree: async (slug, version) => {
        expect(slug).toBe('reviewer')
        expect(version).toBe('0.1.0')
        return tree
      },
      readExternalFile: async p => {
        externalReads.push(p)
        return enc('EXTERNAL_PRELOAD_CONTENT')
      },
    })
    await coord.init()
    const child = childCtxRec(true)
    const payload = {agent: {id: 'child-fresh-1', session: {id: 'child-fresh-1', header: {origin: 'subagent', cwd: extCwd}}, ctx: child.ctx, status: 'running'}}
    await coord.handleAgentCreated(payload)

    const names = child.sections.map(s => s.name)
    expect(names).toContain('teammate:reviewer:resume')
    const resume = child.sections.find(s => s.name === 'teammate:reviewer:resume')
    expect(resume?.order).toBe(20)
    expect(resume?.interpolate).toBe(false)
    expect(resume?.text).toBe('You are the immutable reviewer persona.')

    const blockSections = child.sections.filter(s => s.name.includes(':block:'))
    expect(blockSections.map(s => s.name)).toEqual(['teammate:reviewer:block:first', 'teammate:reviewer:block:second'])
    expect(blockSections.map(s => s.order)).toEqual([30, 31])
    for (const b of blockSections) expect(b.interpolate).toBe(false)

    expect(child.contexts).toHaveLength(1)
    expect(child.contexts[0].name).toBe('teammate-context:reviewer')
    expect(child.contexts[0].order).toBe(200)
    expect(child.contexts[0].interpolate).toBe(false)
    const ctxText = typeof child.contexts[0].text === 'string' ? child.contexts[0].text : ''
    expect(ctxText).toContain('Speak calmly and precisely.')
    expect(ctxText).toContain('BUNDLED_PRELOAD_CONTENT')
    expect(ctxText).toContain('EXTERNAL_PRELOAD_CONTENT')
    expect(ctxText).toContain('ext-ondemand')

    expect(externalReads).toHaveLength(1)
    expect(externalReads[0]).toBe(join(extCwd, 'notes/ext.md'))

    expect(child.skills.map(s => s.name)).toEqual(['audit', 'format'])
    const audit = child.skills[0]
    expect(audit.source).toBe('custom')
    expect(audit.resourceBase).toEqual({kind: 'directory', path: join(versionTreeDir, 'skills', 'audit')})
    expect(audit.path).toBe(join(versionTreeDir, 'skills', 'audit', 'SKILL.md'))
    expect(audit.whenToUse).toBe('when auditing')
    expect(child.skills[1].whenToUse).toBeUndefined()

    expect(child.restricts).toHaveLength(1)
    expect(child.restricts[0].allow).toBeUndefined()
    const deny = child.restricts[0].deny ?? []
    expect(deny).toContain('bash')
    for (const t of ALL_TM_TOOLS) expect(deny).toContain(t)
    for (const t of NATIVE_SUBAGENT_TOOLS) expect(deny).toContain(t)
    for (const t of PERMISSION_EXEMPT_TOOLS) expect(deny).not.toContain(t)

    expect(child.guards).toHaveLength(1)
    const guard = child.guards[0]
    for (const t of PERMISSION_EXEMPT_TOOLS) expect(guard({name: t})).toBeUndefined()
    expect(guard({name: 'read'})).toBeUndefined()
    expect(guard({name: 'web_fetch'})).toBeUndefined()
    expect(guard({name: 'bash'})).toBeDefined()
    expect(guard({name: 'edit'})).toBeDefined()
    expect(guard({name: 'subagent'})).toBeDefined()
    expect(guard({name: 'subagent_fork'})).toBeDefined()
    for (const t of ALL_TM_TOOLS) expect(guard({name: t})).toBeDefined()

    expect(child.sections.some(s => s.name === 'teammate:reviewer:permissions')).toBe(true)
    await coord.dispose()
  })

  test('child without skills facade or permissions still gets management restrict and uniform guard; top-level id omitted uses session.id', async () => {
    const rootDir = await tempDir('tm-coord-child-noskills-')
    const cs = makeChildStore(rootDir)
    cs.childMap.set('child-nosk', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const {deps} = baseDeps(rootDir, cs.store)
    const coord = new Coordinator({...deps, readSnapshotTree: async () => ({'TEAMMATE.md': enc(tmMd('body'))})})
    const child = childCtxRec(false)
    await coord.handleAgentCreated({agent: {session: {id: 'child-nosk'}, ctx: child.ctx}})
    expect(child.restricts).toHaveLength(1)
    expect(child.guards).toHaveLength(1)
    expect(child.guards[0]({name: 'teammate_draft_write'})).toBeDefined()
    expect(child.guards[0]({name: 'bash'})).toBeUndefined()
    expect(child.sections.map(s => s.name)).toEqual(['teammate:reviewer:resume'])
    await coord.dispose()
  })

  test('cold resume after restart: store2 and coordinator2 on same rootDir load persisted childMap and default fs snapshot', async () => {
    const rootDir = await tempDir('tm-coord-restart-')
    const store1 = new TeammateStore(rootDir)
    await store1.init()
    const quick = await store1.createQuick({title: 'Persisted Reviewer', summary: 'Review persistently'})
    await store1.saveInvocation({...seedInv('child-persist-9', {tmSlug: quick.slug, tmVersion: quick.version, id: 'inv-persist-9'}), status: 'completed', endedAt: Date.now()})
    expect(store1.getChildBindingCached('child-persist-9')).not.toBeNull()
    store1.dispose()

    const store2 = new TeammateStore(rootDir)
    await store2.init()
    const persistedBinding = store2.getChildBindingCached('child-persist-9')
    expect(persistedBinding).toEqual({tmSlug: quick.slug, lastVersion: quick.version})
    const realTreeDir = store2.getVersionTreeDir(quick.slug, quick.version)
    const diskFiles = await import('node:fs/promises').then(m => m.readdir(realTreeDir))
    expect(diskFiles).toContain('TEAMMATE.md')

    const rb = rootBus()
    const coord2 = new Coordinator({ctx: rb.ctx, store: store2, systemPrompt: rb.rootPrompts.ctx.systemPrompt, tools: rb.rootPrompts.ctx.tools})
    await coord2.init()
    const child = childCtxRec(true)
    await coord2.handleAgentCreated({agent: {id: 'child-persist-9', session: {id: 'child-persist-9', header: {origin: 'subagent'}}, ctx: child.ctx}})
    expect(child.sections.map(s => s.name)).toContain(`teammate:${quick.slug}:block:identity`)
    expect(child.restricts).toHaveLength(1)
    expect(child.contexts).toHaveLength(1)

    await rb.emit('agent/disposed', {agent: {id: 'child-persist-9', session: {id: 'child-persist-9'}}})
    const disposedAfterEvent = child.disposedTotal()
    expect(disposedAfterEvent).toBeGreaterThan(0)
    await rb.emit('agent/disposed', {agent: {session: {id: 'child-persist-9'}}})
    expect(child.disposedTotal()).toBe(disposedAfterEvent)
    await coord2.dispose()
    expect(child.disposedTotal()).toBe(disposedAfterEvent)
    store2.dispose()
  })

  test('defensive re-entry on same child session disposes prior registrations once and dispose handles remaining', async () => {
    const rootDir = await tempDir('tm-coord-reentry-')
    const cs = makeChildStore(rootDir)
    cs.childMap.set('child-re', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const {deps, rb} = baseDeps(rootDir, cs.store)
    const coord = new Coordinator({...deps, readSnapshotTree: async () => ({'TEAMMATE.md': enc(tmMd('persona'))})})
    const c1 = childCtxRec(true)
    const c2 = childCtxRec(true)
    await coord.handleAgentCreated({agent: {id: 'child-re', session: {id: 'child-re'}, ctx: c1.ctx}})
    const c1Expected = c1.sections.length + c1.contexts.length + c1.skills.length + 2
    await coord.handleAgentCreated({agent: {id: 'child-re', session: {id: 'child-re'}, ctx: c2.ctx}})
    expect(c1.disposedTotal()).toBe(c1Expected)
    expect(c2.disposedTotal()).toBe(0)
    await rb.emit('agent/disposed', null)
    expect(c2.disposedTotal()).toBe(0)
    await coord.dispose()
    expect(c2.disposedTotal()).toBeGreaterThan(0)
    const afterFirstDispose = c2.disposedTotal()
    await coord.dispose()
    expect(c2.disposedTotal()).toBe(afterFirstDispose)
    await coord.handleAgentCreated({agent: {id: 'child-re', session: {id: 'child-re'}, ctx: c2.ctx}})
    expect(c2.disposedTotal()).toBe(afterFirstDispose)
  })

  test('child injection errors route to onError when provided and are swallowed safely when omitted', async () => {
    const rootDir = await tempDir('tm-coord-err-')
    const cs = makeChildStore(rootDir)
    cs.childMap.set('child-err', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const errors: unknown[] = []
    const {deps} = baseDeps(rootDir, cs.store)
    const cErr = new Coordinator({
      ...deps,
      readSnapshotTree: async () => {
        throw new Error('snapshot missing')
      },
      onError: e => {
        errors.push(e)
      },
    })
    const ch1 = childCtxRec(true)
    await cErr.handleAgentCreated({agent: {id: 'child-err', session: {id: 'child-err'}, ctx: ch1.ctx}})
    expect(errors).toHaveLength(1)
    expect(ch1.restricts).toHaveLength(1)
    await cErr.dispose()

    const noHandler = new Coordinator({
      ...deps,
      readSnapshotTree: async () => {
        throw new Error('boom silent')
      },
    })
    const ch2 = childCtxRec(true)
    await noHandler.handleAgentCreated({agent: {id: 'child-err', session: {id: 'child-err'}, ctx: ch2.ctx}})
    expect(ch2.restricts).toHaveLength(1)
    await noHandler.dispose()

    const emptyTreeDir = join(rootDir, 'versions', 'reviewer', '9.9.9', 'tree')
    await mkdir(emptyTreeDir, {recursive: true})
    cs.childMap.set('child-bad-snap', {tmSlug: 'reviewer', lastVersion: '9.9.9'})
    const realFsErr: unknown[] = []
    const realFsCoord = new Coordinator({
      ...deps,
      onError: e => {
        realFsErr.push(e)
      },
    })
    const ch3 = childCtxRec(true)
    await realFsCoord.handleAgentCreated({agent: {id: 'child-bad-snap', session: {id: 'child-bad-snap'}, ctx: ch3.ctx}})
    expect(realFsErr).toHaveLength(1)
    expect(ch3.restricts).toHaveLength(1)
    await realFsCoord.dispose()
  })

  test('dispose during snapshot read or during external preload read aborts child registration cleanly', async () => {
    const rootDir = await tempDir('tm-coord-midload-')
    const cs = makeChildStore(rootDir)
    cs.childMap.set('child-slow', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    cs.childMap.set('child-slow2', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    let releaseTree: ((t: CapabilityTree) => void) | undefined
    const {deps} = baseDeps(rootDir, cs.store)
    const coordA = new Coordinator({
      ...deps,
      readSnapshotTree: () =>
        new Promise<CapabilityTree>(resolve => {
          releaseTree = resolve
        }),
    })
    const chA = childCtxRec(true)
    const pA = coordA.handleAgentCreated({agent: {id: 'child-slow', session: {id: 'child-slow'}, ctx: chA.ctx}})
    await coordA.dispose()
    if (releaseTree !== undefined) releaseTree({'TEAMMATE.md': enc(tmMd('late'))})
    await pA
    expect(chA.restricts).toHaveLength(0)
    expect(chA.sections).toHaveLength(0)

    const coordB = new Coordinator({
      ...deps,
      readSnapshotTree: async () => ({
        'TEAMMATE.md': enc(tmMd('body')),
        'resources.yaml': enc('version: 1\nresources:\n  - name: e\n    kind: file\n    target: /abs/e.md\n    usage: u\n    mode: preload\n    bundled: false\n'),
      }),
      readExternalFile: async () => {
        await coordB.dispose()
        return enc('late bytes')
      },
    })
    const chB = childCtxRec(true)
    await coordB.handleAgentCreated({agent: {id: 'child-slow2', session: {id: 'child-slow2'}, ctx: chB.ctx}})
    expect(chB.restricts).toHaveLength(0)
    expect(chB.contexts).toHaveLength(0)
  })

  test('child external preload default fs reader reads from real temp external path when cwd header present', async () => {
    const rootDir = await tempDir('tm-coord-real-ext-')
    const extDir = await tempDir('tm-ext-res-')
    const extFile = join(extDir, 'external-real.txt')
    await writeFile(extFile, 'EXTERNAL_REAL_DISK_TEXT')
    const cs = makeChildStore(rootDir)
    cs.childMap.set('child-ext-fs', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const {deps} = baseDeps(rootDir, cs.store)
    const coord = new Coordinator({
      ...deps,
      readSnapshotTree: async () => ({
        'TEAMMATE.md': enc(tmMd('body')),
        'resources.yaml': enc('version: 1\nresources:\n  - name: ext\n    kind: file\n    target: external-real.txt\n    usage: u\n    mode: preload\n    bundled: false\n'),
      }),
    })
    const child = childCtxRec(true)
    await coord.handleAgentCreated({agent: {id: 'child-ext-fs', session: {id: 'child-ext-fs', header: {cwd: extDir}}, ctx: child.ctx}})
    const cText: unknown = child.contexts.at(0)?.text
    const text = typeof cText === 'string' ? cText : ''
    expect(text).toContain('EXTERNAL_REAL_DISK_TEXT')
    await coord.dispose()
  })
})

test('child snapshot missing falls back to working tree with warning and epoch version update, and cold-resume pins active version', async () => {
  const rootDir = await tempDir('tm-coord-fallback-')
  const cs = makeChildStore(rootDir)
  cs.childMap.set('child-fb', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
  const workTree: CapabilityTree = {'TEAMMATE.md': enc(tmMd('working body')), 'skills/audit/SKILL.md': enc(skillMd('audit', 'desc'))}
  const fakeStore = {
    ...cs.store,
    getActiveTree: async () => workTree,
    getWorkingTreeDir: (slug: string) => join(rootDir, 'teammates', slug),
    getActiveVersion: async () => '0.3.0',
    getLatestSegmentByChildCached: () => void 0,
    recordDraftWarning: (slug: string, msg: string) => {
      warningsSeen.push(`${slug}:${msg}`)
    },
    recordChildEpochVersion: (cid: string, slug: string, ver: string) => {
      epochVersions.push(`${cid}:${slug}@${ver}`)
    },
  }
  const warningsSeen: string[] = []
  const epochVersions: string[] = []
  const errors: unknown[] = []
  const {deps} = baseDeps(rootDir, fakeStore)
  const c = new Coordinator({
    ...deps,
    onError: e => {
      errors.push(e)
    },
  })
  const ch = childCtxRec(true)
  await c.handleAgentCreated({agent: {id: 'child-fb', session: {id: 'child-fb', header: {origin: 'subagent'}}, ctx: ch.ctx}})
  expect(ch.sections.length).toBeGreaterThan(0)
  expect(epochVersions).toEqual(['child-fb:reviewer@0.3.0'])
  expect(warningsSeen.some(w => w.includes('injected working tree'))).toBe(true)
  expect(errors).toHaveLength(1)
  await c.dispose()
})

test('child epoch cold-resume getActiveVersion failure falls back to lastVersion and working-tree failure branches are fail-closed', async () => {
  const rootDir = await tempDir('tm-coord-ep-ver-')
  const cs = makeChildStore(rootDir)
  cs.childMap.set('child-cv', {tmSlug: 'reviewer', lastVersion: '0.1.0'})
  const epochs: string[] = []
  const fakeStore = {
    ...cs.store,
    getLatestSegmentByChildCached: () => void 0,
    getActiveVersion: async () => {
      throw new Error('active version read failed')
    },
    recordChildEpochVersion: (cid: string, _slug: string, ver: string) => {
      epochs.push(`${cid}@${ver}`)
    },
  }
  const {deps} = baseDeps(rootDir, fakeStore)
  const c = new Coordinator({...deps, readSnapshotTree: async () => ({'TEAMMATE.md': enc(tmMd('persona'))})})
  const ch = childCtxRec(true)
  await c.handleAgentCreated({agent: {id: 'child-cv', session: {id: 'child-cv'}, ctx: ch.ctx}})
  expect(epochs).toEqual(['child-cv@0.1.0'])
  expect(ch.sections.length).toBeGreaterThan(0)
  await c.dispose()

  for (const treeResult of ['throw', 'empty'] as const) {
    const cid = `child-fail-${treeResult}`
    cs.childMap.set(cid, {tmSlug: 'reviewer', lastVersion: '0.1.0'})
    const errs: unknown[] = []
    const st = {
      ...cs.store,
      getActiveTree: async () => {
        if (treeResult === 'throw') throw new Error('working read failed')
        return {}
      },
    }
    const cc = new Coordinator({
      ...baseDeps(rootDir, st).deps,
      readSnapshotTree: async () => null as unknown as CapabilityTree,
      onError: e => {
        errs.push(e)
      },
    })
    const chx = childCtxRec(true)
    await cc.handleAgentCreated({agent: {id: cid, session: {id: cid}, ctx: chx.ctx}})
    expect(chx.restricts).toHaveLength(1)
    expect(errs.length).toBe(1)
    await cc.dispose()
  }
})
