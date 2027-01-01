import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {afterEach, describe, expect, test} from 'vitest'
import {
  CHILD_MANAGEMENT_DENY,
  applyChildRegistrationPlan,
  buildChildRegistrationPlan,
  defaultReadExternalFile,
  extractContextFiles,
  extractPromptBlocks,
  extractSkillRegistrations,
  makeCompositeDisposer,
  resolveChildResources,
  type ChildCtxLike,
  type ChildRegistrationPlan,
} from '../../src/host/childInject'
import type {SkillRegistrationLike, SystemPromptSectionInput} from '../../src/host/dshTypes'
import type {CapabilityTree} from '../../src/host/fsTree'
import type {ResourceEntry} from '../../src/shared/types'

const enc = (s: string): Uint8Array => new TextEncoder().encode(s)

const tempDirs: string[] = []

afterEach(async () => {
  for (const d of tempDirs.splice(0)) await rm(d, {recursive: true, force: true})
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'tm-child-inject-'))
  tempDirs.push(dir)
  return dir
}

function tmMd(body: string): string {
  return `---\nname: reviewer\ntitle: Reviewer\nsummary: Reviews code\nversion: 0.1.0\nhue: mist\ntags: []\n---\n${body}`
}

function skillMd(name: string, whenToUse?: string): string {
  const when = whenToUse === undefined ? '' : `whenToUse: ${whenToUse}\n`
  return `---\nname: ${name}\ndescription: ${name} skill\n${when}---\nBody of ${name}\n`
}

interface FakeCtxRecord {
  ctx: ChildCtxLike
  sections: SystemPromptSectionInput[]
  contexts: SystemPromptSectionInput[]
  skills: SkillRegistrationLike[]
  restricts: Array<{deny?: string[]; allow?: string[]}>
  guards: Array<(exec: {name: string}) => string | undefined>
  disposedCount: () => number
}

function makeFakeCtx(withSkills = true): FakeCtxRecord {
  const sections: SystemPromptSectionInput[] = []
  const contexts: SystemPromptSectionInput[] = []
  const skills: SkillRegistrationLike[] = []
  const restricts: Array<{deny?: string[]; allow?: string[]}> = []
  const guards: Array<(exec: {name: string}) => string | undefined> = []
  let disposed = 0
  const track = (): (() => void) => () => {
    disposed += 1
  }
  const ctx: ChildCtxLike = {
    systemPrompt: {
      section: s => {
        sections.push(s)
        return track()
      },
      context: c => {
        contexts.push(c)
        return track()
      },
    },
    tools: {
      register: () => track(),
      restrict: f => {
        restricts.push(f)
        return track()
      },
      guard: g => {
        guards.push(g)
        return track()
      },
    },
    ...(withSkills
      ? {
          skills: {
            register: s => {
              skills.push(s)
              return track()
            },
          },
        }
      : {}),
  }
  return {ctx, sections, contexts, skills, restricts, guards, disposedCount: () => disposed}
}

describe('makeCompositeDisposer', () => {
  test('runs each disposer once, isolates throwing disposers, and is idempotent', () => {
    const calls: string[] = []
    const dispose = makeCompositeDisposer([
      () => {
        calls.push('a')
      },
      () => {
        throw new Error('boom')
      },
      () => {
        calls.push('b')
      },
    ])
    dispose()
    dispose()
    expect(calls).toEqual(['a', 'b'])
  })
})

describe('snapshot text extractors', () => {
  test('extractPromptBlocks filters prompt files and sorts by numeric order then slug', () => {
    const blocks = extractPromptBlocks({
      'TEAMMATE.md': 'x',
      'prompts/10-beta.md': 'ten b',
      'prompts/05-alpha.md': 'five',
      'prompts/10-alpha.md': 'ten a',
      'prompts/README.txt': 'not md',
      'context/10-fake.md': 'not prompt dir',
    })
    expect(blocks.map(b => b.slug)).toEqual(['alpha', 'alpha', 'beta'])
    expect(blocks.map(b => b.order)).toEqual([5, 10, 10])
    expect(blocks.map(b => b.text)).toEqual(['five', 'ten a', 'ten b'])
  })

  test('extractContextFiles extracts context slugs sorted and skips non-context or invalid names', () => {
    const files = extractContextFiles({
      'context/zeta.md': 'z text',
      'context/alpha.md': 'a text',
      'context/UPPER.md': 'bad',
      'context/sub/nested.md': 'nested allowed by regex',
      'prompts/10-a.md': 'p',
    })
    expect(files.map(f => f.slug)).toEqual(['alpha', 'nested', 'zeta'])
  })

  test('extractSkillRegistrations parses skills with and without whenToUse and snapshot paths', () => {
    const dir = '/snap/tree'
    const skills = extractSkillRegistrations(
      {
        'skills/zeta/SKILL.md': skillMd('zeta'),
        'skills/alpha/SKILL.md': skillMd('alpha', 'when auditing'),
        'skills/alpha/helper.ts': 'export {}',
        'skills/SKILL.md': 'bad layout',
        'skills/a/b/SKILL.md': 'too deep',
        'other/x/SKILL.md': 'outside skills',
      },
      dir,
    )
    expect(skills.map(s => s.name)).toEqual(['alpha', 'zeta'])
    expect(skills[0].whenToUse).toBe('when auditing')
    expect(skills[0].path).toBe(join(dir, 'skills', 'alpha', 'SKILL.md'))
    expect(skills[0].resourceBase).toEqual({kind: 'directory', path: join(dir, 'skills', 'alpha')})
    expect(skills[0].source).toBe('custom')
    expect(skills[0].invocation).toEqual({modelInvocable: true, userInvocable: true})
    expect(skills[0].content).toContain('Body of alpha')
    expect(Object.hasOwn(skills[1], 'whenToUse')).toBe(false)
  })
})

describe('defaultReadExternalFile and resolveChildResources', () => {
  test('defaultReadExternalFile reads real files from disk and returns null for missing paths', async () => {
    const dir = await makeTempDir()
    const file = join(dir, 'note.md')
    await writeFile(file, 'hello external')
    const bytes = await defaultReadExternalFile(file)
    expect(bytes).not.toBeNull()
    if (bytes === null) throw new Error('expected bytes')
    expect(new TextDecoder().decode(bytes)).toBe('hello external')
    expect(await defaultReadExternalFile(join(dir, 'missing.md'))).toBeNull()
  })

  test('resolveChildResources resolves bundled, absolute, relative, url, dir and preload/external reads', async () => {
    const extDir = await makeTempDir()
    const absFile = join(extDir, 'abs.md')
    await writeFile(absFile, 'abs content')
    const readPaths: string[] = []
    const entries: ResourceEntry[] = [
      {name: 'bundled-ok', kind: 'file', target: 'resources/ok.md', usage: 'u', mode: 'preload', bundled: true},
      {name: 'bundled-missing', kind: 'file', target: 'resources/no.md', usage: 'u', mode: 'preload', bundled: true},
      {name: 'bundled-on-demand', kind: 'file', target: 'resources/b.md', usage: 'u', mode: 'on-demand', bundled: true},
      {name: 'abs-preload', kind: 'file', target: absFile, usage: 'u', mode: 'preload', bundled: false},
      {name: 'rel-preload', kind: 'file', target: 'rel.md', usage: 'u', mode: 'preload', bundled: false},
      {name: 'rel-on-demand', kind: 'file', target: 'ondemand.md', usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'my-dir', kind: 'dir', target: 'docs', usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'my-url', kind: 'url', target: 'https://example.com/doc', usage: 'u', mode: 'on-demand', bundled: false},
    ]
    const res = await resolveChildResources(entries, {
      versionTreeDir: '/snap/tree',
      cwd: '/work/cwd',
      tree: {'resources/ok.md': enc('bundled body'), 'resources/b.md': enc('b body')},
      readExternalFile: async p => {
        readPaths.push(p)
        return defaultReadExternalFile(p)
      },
    })
    expect(resolvedTargets(res.resolved)).toEqual({
      'bundled-ok': resolve('/snap/tree', 'resources/ok.md'),
      'bundled-missing': resolve('/snap/tree', 'resources/no.md'),
      'bundled-on-demand': resolve('/snap/tree', 'resources/b.md'),
      'abs-preload': absFile,
      'rel-preload': resolve('/work/cwd', 'rel.md'),
      'rel-on-demand': resolve('/work/cwd', 'ondemand.md'),
      'my-dir': resolve('/work/cwd', 'docs'),
      'my-url': 'https://example.com/doc',
    })
    expect(readPaths).toEqual([absFile, resolve('/work/cwd', 'rel.md')])
    expect(res.bytesByName.get('bundled-missing')).toBeNull()
    expect(res.bytesByName.get('bundled-on-demand')).not.toBeNull()
    expect(res.bytesByName.has('rel-on-demand')).toBe(true)
    expect(res.bytesByName.has('my-dir')).toBe(true)
    expect(res.bytesByName.has('my-url')).toBe(false)
  })

  test('resolveChildResources tolerates throwing custom readExternalFile and handles url preload entries', async () => {
    const entries: ResourceEntry[] = [
      {name: 'broken-ext', kind: 'file', target: '/nonexistent/x.md', usage: 'u', mode: 'preload', bundled: false},
      {name: 'url-preload', kind: 'url', target: 'https://example.com', usage: 'u', mode: 'preload', bundled: false},
    ]
    const res = await resolveChildResources(entries, {
      versionTreeDir: '/snap/tree',
      cwd: '/cwd',
      tree: {},
      readExternalFile: async () => {
        throw new Error('io fail')
      },
    })
    expect(res.bytesByName.get('broken-ext')).toBeNull()
    expect(res.resolved).toHaveLength(2)
  })
})

function resolvedTargets(list: Array<{name: string; target: string}>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const item of list) out[item.name] = item.target
  return out
}

describe('buildChildRegistrationPlan', () => {
  test('builds full plan from immutable tree with permissions, skills, resources and sorted prompt orders', async () => {
    const tree: CapabilityTree = {
      'TEAMMATE.md': enc(tmMd('\nYou are a careful reviewer.\n')),
      'prompts/20-style.md': enc('# Style\nBe concise.'),
      'prompts/10-role.md': enc('# Role\nReview code.'),
      'context/tone.md': enc('Warm and direct.'),
      'skills/audit/SKILL.md': enc(skillMd('audit', 'security checks')),
      'permissions.yaml': enc('version: 1\ntools:\n  allow: [read]\n  deny: [write]\n'),
      'resources.yaml': enc(
        [
          'version: 1',
          'resources:',
          '  - name: guide',
          '    kind: file',
          '    target: resources/guide.md',
          '    usage: style guide',
          '    mode: preload',
          '    bundled: true',
          '  - name: web',
          '    kind: url',
          '    target: https://example.com',
          '    usage: reference',
          '    mode: on-demand',
          '    bundled: false',
          '',
        ].join('\n'),
      ),
      'resources/guide.md': enc('guide preload text'),
    }
    const plan = await buildChildRegistrationPlan({slug: 'reviewer', version: '0.1.0', versionTreeDir: '/snap/0.1.0/tree', tree})
    expect(plan.sections.map(s => s.name)).toEqual(['teammate:reviewer:resume', 'teammate:reviewer:block:role', 'teammate:reviewer:block:style', 'teammate:reviewer:permissions'])
    expect(plan.sections.map(s => s.order)).toEqual([20, 30, 31, 210])
    for (const s of plan.sections) expect(s.interpolate).toBe(false)
    expect(plan.sections[0].text).toBe('You are a careful reviewer.')
    expect(plan.contexts).toHaveLength(1)
    expect(plan.contexts[0].name).toBe('teammate-context:reviewer')
    expect(plan.contexts[0].order).toBe(200)
    expect(plan.contexts[0].text).toContain('guide preload text')
    expect(plan.contexts[0].text).toContain('Warm and direct.')
    expect(plan.contexts[0].text).toContain('web')
    expect(plan.skills).toHaveLength(1)
    expect(plan.restrictDeny).toContain('write')
    expect(plan.restrictDeny).toContain('teammate_run')
    expect(plan.restrictDeny).toContain('subagent_fork')
    expect(plan.restrictDeny).not.toContain('run_code')
    expect(plan.restrictDeny).not.toContain('send_message')
  })

  test('minimal snapshot omits resume and permission sections and defaults cwd and external reader', async () => {
    const minimal = await buildChildRegistrationPlan({slug: 'reviewer', version: '0.1.0', versionTreeDir: '/snap/tree', tree: {'TEAMMATE.md': enc(tmMd('   \n  '))}})
    expect(minimal.sections).toEqual([])
    expect(minimal.skills).toEqual([])
    expect(minimal.contexts).toHaveLength(1)
    expect(minimal.permissionSpec).toEqual({allow: [], deny: []})
  })

  test('reads external preload with default fs reader using absolute path', async () => {
    const dir = await makeTempDir()
    const extAbs = join(dir, 'preload-real.md')
    await writeFile(extAbs, 'real-preload-content-123')
    const tree: CapabilityTree = {
      'TEAMMATE.md': enc(tmMd('body')),
      'resources.yaml': enc(
        ['version: 1', 'resources:', '  - name: ext', '    kind: file', `    target: ${extAbs.replaceAll('\\', '/')}`, '    usage: external ref', '    mode: preload', '    bundled: false', ''].join(
          '\n',
        ),
      ),
    }
    const plan = await buildChildRegistrationPlan({slug: 'reviewer', version: '0.1.0', versionTreeDir: '/snap/tree', tree})
    expect(plan.contexts[0].text).toContain('real-preload-content-123')
  })

  test('throws on missing or invalid TEAMMATE.md and handles empty yaml strings', async () => {
    await expect(buildChildRegistrationPlan({slug: 'x', version: '0.1.0', versionTreeDir: '/snap', tree: {}})).rejects.toThrow()
    const plan = await buildChildRegistrationPlan({
      slug: 'x',
      version: '0.1.0',
      versionTreeDir: '/snap',
      tree: {'TEAMMATE.md': enc(tmMd('ok')), 'permissions.yaml': enc(''), 'resources.yaml': enc('   ')},
    })
    expect(plan.sections.map(s => s.name)).toEqual(['teammate:x:resume'])
  })
})

describe('applyChildRegistrationPlan', () => {
  test('registers all capabilities on child ctx and cleans up idempotently with working guard', async () => {
    const rec = makeFakeCtx(true)
    const plan = await buildChildRegistrationPlan({
      slug: 'reviewer',
      version: '0.1.0',
      versionTreeDir: '/snap/tree',
      tree: {
        'TEAMMATE.md': enc(tmMd('resume body')),
        'prompts/10-role.md': enc('role block'),
        'skills/audit/SKILL.md': enc(skillMd('audit')),
        'permissions.yaml': enc('version: 1\ntools:\n  deny: [write]\n'),
      },
    })
    const dispose = applyChildRegistrationPlan(rec.ctx, plan)
    expect(rec.sections.length).toBe(plan.sections.length)
    expect(rec.contexts).toEqual(plan.contexts)
    expect(rec.skills).toEqual(plan.skills)
    expect(rec.restricts).toEqual([{deny: plan.restrictDeny}])
    expect(rec.guards).toHaveLength(1)
    expect(rec.guards[0]({name: 'write'})).toBeDefined()
    expect(rec.guards[0]({name: 'read'})).toBeUndefined()
    expect(rec.guards[0]({name: 'teammate_run'})).toBeDefined()
    dispose()
    const afterFirst = rec.disposedCount()
    expect(afterFirst).toBe(rec.sections.length + rec.contexts.length + rec.skills.length + 2)
    dispose()
    expect(rec.disposedCount()).toBe(afterFirst)
  })

  test('handles child ctx without skills face and plan with empty restrictDeny', () => {
    const rec = makeFakeCtx(false)
    const plan: ChildRegistrationPlan = {
      sections: [{name: 's1', order: 20, text: 'a', interpolate: false}],
      contexts: [],
      skills: [{name: 'sk', description: 'd', content: 'c', source: 'runtime'}],
      restrictDeny: [],
      permissionSpec: {allow: [], deny: []},
      managementDeny: [],
    }
    const dispose = applyChildRegistrationPlan(rec.ctx, plan)
    expect(rec.sections).toHaveLength(1)
    expect(rec.skills).toHaveLength(0)
    expect(rec.restricts).toHaveLength(0)
    expect(rec.guards).toHaveLength(1)
    dispose()
  })
})

describe('child policy and skill invocation extras', () => {
  test('CHILD_MANAGEMENT_DENY blocks plugin_manager and skill invocation flags map from front matter', () => {
    expect(CHILD_MANAGEMENT_DENY).toContain('plugin_manager')
    const skills = extractSkillRegistrations({'skills/s-one/SKILL.md': skillMd('s-one').replace('---\n', '---\ndisable-model-invocation: yes\nuser-invocable: off\n')}, '/snap')
    expect(skills[0].invocation).toEqual({modelInvocable: false, userInvocable: false})
  })

  test('resolveChildResources on-demand existence checks use existsExternal override and default stat without reading bytes', async () => {
    const realDir = await makeTempDir()
    const realFile = join(realDir, 'present.md')
    await writeFile(realFile, 'x')
    const entries: ResourceEntry[] = [
      {name: 'od-present', kind: 'file', target: realFile, usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'od-missing', kind: 'file', target: join(realDir, 'missing.md'), usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'dir-present', kind: 'dir', target: realDir, usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'file-as-dir', kind: 'dir', target: realFile, usage: 'u', mode: 'on-demand', bundled: false},
      {name: 'bdir-ok', kind: 'dir', target: 'resources/docs', usage: 'u', mode: 'on-demand', bundled: true},
      {name: 'bdir-missing', kind: 'dir', target: 'resources/none', usage: 'u', mode: 'on-demand', bundled: true},
    ]
    const readPaths: string[] = []
    const r1 = await resolveChildResources(entries, {
      versionTreeDir: '/snap/tree',
      cwd: realDir,
      tree: {'resources/docs/a.txt': enc('a')},
      readExternalFile: async p => {
        readPaths.push(p)
        return null
      },
    })
    expect(readPaths).toEqual([])
    expect(r1.bytesByName.get('od-present')).not.toBeNull()
    expect(r1.bytesByName.get('od-missing')).toBeNull()
    expect(r1.bytesByName.get('dir-present')).not.toBeNull()
    expect(r1.bytesByName.get('file-as-dir')).toBeNull()
    expect(r1.bytesByName.get('bdir-ok')).not.toBeNull()
    expect(r1.bytesByName.get('bdir-missing')).toBeNull()

    const kindsSeen: string[] = []
    const r2 = await resolveChildResources(entries.slice(0, 2), {
      versionTreeDir: '/snap/tree',
      cwd: realDir,
      tree: {},
      readExternalFile: async () => null,
      existsExternal: async (_p, kind) => {
        kindsSeen.push(kind)
        return true
      },
    })
    expect(kindsSeen).toEqual(['file', 'file'])
    expect(r2.bytesByName.get('od-missing')).not.toBeNull()
  })
})
