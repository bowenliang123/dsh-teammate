import assert from 'node:assert/strict'
import {describe, expect, test} from 'vitest'
import {stringify} from 'yaml'
import {StoreError} from '../../src/host/errors'
import {
  formatPromptFile,
  groupOfChange,
  isAllowedPackagePath,
  normalizeHue,
  parseContextFileName,
  parsePermissionsYaml,
  parsePromptContent,
  parseResourcesYaml,
  parseSkillMd,
  parseTeammateMd,
  promptFileInfo,
  promptTitle,
  serializePermissionsYaml,
  serializeResourcesYaml,
  serializeTeammateMd,
  assertAllowedTreePaths,
  validateAvatar,
} from '../../src/host/spec'
import {HUE_KEYS, LIMITS} from '../../src/shared/constants'
import type {ChangeItemDto, ResourceEntry, TeammateFrontMatter} from '../../src/shared/types'

const expectSpecError = (fn: () => unknown): void => {
  assert.throws(fn, (err: unknown) => {
    if (!(err instanceof StoreError)) return false
    assert.equal(err.code, 'tm/invalid-spec')
    return true
  })
}

const validFront: TeammateFrontMatter = {
  name: 'sec-reviewer',
  title: 'Security Reviewer',
  summary: 'Reviews code for vulnerabilities',
  version: '1.2.3',
  hue: 'iris',
  tags: ['security', 'audit'],
  model: 'deepseek-chat',
  reasoningEffort: 'high',
}

describe('normalizeHue', () => {
  test('returns all known hue keys and falls back to mist for unknown values', () => {
    for (const hue of HUE_KEYS) {
      assert.equal(normalizeHue(hue), hue)
    }
    assert.equal(normalizeHue('neon'), 'mist')
    assert.equal(normalizeHue(undefined), 'mist')
    assert.equal(normalizeHue(null), 'mist')
    assert.equal(normalizeHue(123), 'mist')
  })
})

describe('parseTeammateMd and serializeTeammateMd', () => {
  test('parses full front matter and roundtrips via serializeTeammateMd with exact body', () => {
    const raw = serializeTeammateMd(validFront, '\n# Identity\nDo reviews.\n')
    const parsed = parseTeammateMd(raw)
    assert.deepEqual(parsed.front, validFront)
    assert.equal(parsed.body, '\n# Identity\nDo reviews.\n')
    assert.deepEqual(parseTeammateMd(serializeTeammateMd(parsed.front, parsed.body)), parsed)
  })

  test('applies defaults for optional fields and omits absent optional keys', () => {
    const raw = '---\nname: mini\ntitle: Mini\nsummary: Short intro\nversion: 0.1.0\n---\nResume text\n'
    const parsed = parseTeammateMd(raw)
    assert.deepEqual(parsed.front, {name: 'mini', title: 'Mini', summary: 'Short intro', version: '0.1.0', hue: 'mist', tags: []})
    assert.equal(Object.hasOwn(parsed.front, 'model'), false)
    assert.equal(Object.hasOwn(parsed.front, 'reasoningEffort'), false)
    assert.equal(parsed.body, 'Resume text\n')
  })

  test('parses CRLF markdown and normalizes unknown hue to mist', () => {
    const raw = '---\r\nname: crlf-tm\r\ntitle: CRLF\r\nsummary: Summary\r\nversion: 2.0.1\r\nhue: neon\r\n---\r\nBody\r\n'
    const parsed = parseTeammateMd(raw)
    assert.equal(parsed.front.hue, 'mist')
    assert.equal(parsed.body, 'Body\r\n')
    const round = parseTeammateMd(serializeTeammateMd(parsed.front, ''))
    assert.equal(round.body, '')
  })

  test('rejects missing or invalid required fields and invalid optional field types', () => {
    expectSpecError(() => parseTeammateMd('no front matter'))
    expectSpecError(() => parseTeammateMd('---\nname: [bad\n---\n'))
    const base = {name: 'ok-name', title: 'Title', summary: 'Summary', version: '1.0.0'}
    const badMaps: Record<string, unknown>[] = [
      {...base, name: undefined},
      {...base, name: 42},
      {...base, name: 'Bad_Name'},
      {...base, title: ''},
      {...base, title: 12},
      {...base, title: 'x'.repeat(61)},
      {...base, summary: ''},
      {...base, summary: 12},
      {...base, summary: 's'.repeat(201)},
      {...base, version: '1.2'},
      {...base, version: undefined},
      {...base, tags: 'not-array'},
      {...base, tags: null},
      {...base, tags: Array.from({length: 13}, (_v, i) => `t${i}`)},
      {...base, tags: ['']},
      {...base, tags: ['x'.repeat(25)]},
      {...base, tags: [7]},
      {...base, model: 123},
      {...base, reasoningEffort: 123},
      {...base, reasoningEffort: 'BAD_EFFORT'},
      {...base, reasoningEffort: 'x'.repeat(25)},
    ]
    for (const m of badMaps) {
      const clean: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(m)) {
        if (v !== undefined) clean[k] = v
      }
      expectSpecError(() => parseTeammateMd(`---\n${stringify(clean)}---\nbody\n`))
    }
  })

  test('accepts boundary lengths for tags and string model and empty tags', () => {
    const base = {name: 'ok-name', title: 't'.repeat(60), summary: 's'.repeat(200), version: '1.0.0', tags: ['t'.repeat(24)], model: ''}
    const parsed = parseTeammateMd(`---\n${stringify(base)}---\nbody`)
    assert.equal(parsed.front.title.length, 60)
    assert.equal(parsed.front.tags[0]?.length, 24)
    assert.equal(parsed.front.model, '')
    const emptyTags = parseTeammateMd(`---\n${stringify({...base, tags: []})}---\nbody`)
    assert.deepEqual(emptyTags.front.tags, [])
  })
})

describe('prompt file helpers', () => {
  test('promptFileInfo parses numeric prefix and slug from bare or prefixed names', () => {
    assert.deepEqual(promptFileInfo('10-foo-bar.md'), {order: 10, slug: 'foo-bar'})
    assert.deepEqual(promptFileInfo('5-foo.md'), {order: 5, slug: 'foo'})
    assert.deepEqual(promptFileInfo('prompts/120-bar.md'), {order: 120, slug: 'bar'})
    assert.deepEqual(promptFileInfo('prompts\\07-win.md'), {order: 7, slug: 'win'})
    assert.deepEqual(promptFileInfo('10-a--b.md'), {order: 10, slug: 'a--b'})
    for (const bad of ['foo.md', '10-.md', '1234-a.md', '10-Foo.md', '10-a.txt', 'a10-b.md', '-a.md']) {
      assert.equal(promptFileInfo(bad), null)
    }
  })

  test('formatPromptFile pads order to at least 2 digits and roundtrips', () => {
    assert.equal(formatPromptFile(5, 'foo'), '05-foo.md')
    assert.equal(formatPromptFile(10, 'foo-bar'), '10-foo-bar.md')
    assert.equal(formatPromptFile(105, 'foo'), '105-foo.md')
    assert.equal(formatPromptFile(0, 'a'), '00-a.md')
    assert.deepEqual(promptFileInfo(formatPromptFile(7, 'x')), {order: 7, slug: 'x'})
  })

  test('promptTitle uses leading heading or humanized slug', () => {
    assert.equal(promptTitle('# My Heading\n\ntext', 'fallback-slug'), 'My Heading')
    assert.equal(promptTitle('# CRLF heading\r\nline', 'slug'), 'CRLF heading')
    assert.equal(promptTitle('#   \nbody', 'code-style'), 'Code style')
    assert.equal(promptTitle('Body first\n# Not leading', 'code-style'), 'Code style')
    assert.equal(promptTitle('', 'my-cool-slug'), 'My cool slug')
    assert.equal(promptTitle('', ''), '')
  })

  test('parsePromptContent accepts prefixed and unprefixed prompt file names', () => {
    assert.deepEqual(parsePromptContent('10-style.md', 'raw text', 50), {slug: 'style', order: 10, text: 'raw text'})
    assert.deepEqual(parsePromptContent('prompts/07-style.md', 'text', 50), {slug: 'style', order: 7, text: 'text'})
    assert.deepEqual(parsePromptContent('style.md', 'text', 30), {slug: 'style', order: 30, text: 'text'})
    assert.deepEqual(parsePromptContent('prompts/style.md', 'text', 40), {slug: 'style', order: 40, text: 'text'})
    expectSpecError(() => parsePromptContent('BAD!.md', 'text', 10))
    expectSpecError(() => parsePromptContent('foo.txt', 'text', 10))
    expectSpecError(() => parsePromptContent('1234-bad.md', 'text', 10))
  })

  test('parseContextFileName extracts slug or returns null', () => {
    assert.equal(parseContextFileName('security.md'), 'security')
    assert.equal(parseContextFileName('context/security-v2.md'), 'security-v2')
    assert.equal(parseContextFileName('context\\win.md'), 'win')
    for (const bad of ['1bad.md', 'BAD.md', 'a-b.txt', '', '1234-a.md']) {
      assert.equal(parseContextFileName(bad), null)
    }
  })
})

describe('parseSkillMd', () => {
  test('parses skill front matter, optional whenToUse and body and frontData', () => {
    const raw = '---\nname: my-skill\ndescription: Does things\nwhenToUse: When X\n---\n\nSkill body\n'
    const skill = parseSkillMd(raw, 'my-skill')
    assert.equal(skill.name, 'my-skill')
    assert.equal(skill.description, 'Does things')
    assert.equal(skill.whenToUse, 'When X')
    assert.equal(skill.body, '\nSkill body\n')
    assert.deepEqual(skill.frontData, {name: 'my-skill', description: 'Does things', whenToUse: 'When X'})
  })

  test('accepts kebab-case invocation keys and omits whenToUse when absent', () => {
    const raw = '---\nname: 1skill\ndescription: Works\ndisable-model-invocation: true\nuser-invocable: false\n---\nBody'
    const skill = parseSkillMd(raw, '1skill')
    assert.equal(Object.hasOwn(skill, 'whenToUse'), false)
    assert.equal(skill.frontData['disable-model-invocation'], true)
    assert.equal(skill.frontData['user-invocable'], false)
  })

  test('rejects legacy camelCase invocation keys', () => {
    for (const key of ['disableModelInvocation', 'modelInvocable', 'userInvocable']) {
      const raw = `---\nname: my-skill\ndescription: Works\n${key}: true\n---\nBody`
      expectSpecError(() => parseSkillMd(raw, 'my-skill'))
    }
  })

  test('rejects missing front matter, bad name, dir mismatch, bad description or whenToUse', () => {
    expectSpecError(() => parseSkillMd('no front matter', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: [broken\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\ndescription: Works\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: My Skill\ndescription: Works\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: other-skill\ndescription: Works\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: my-skill\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: my-skill\ndescription: ""\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: my-skill\ndescription: "   "\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: my-skill\ndescription: 42\n---\nbody', 'my-skill'))
    expectSpecError(() => parseSkillMd('---\nname: my-skill\ndescription: ok\nwhenToUse: 5\n---\nbody', 'my-skill'))
  })
})

const sampleResources: ResourceEntry[] = [
  {name: 'web-ref', kind: 'url', target: 'https://owasp.org/www-project-top-10/', usage: 'Consult for injection rules', mode: 'on-demand', bundled: false},
  {name: 'local-doc', kind: 'file', target: 'resources/ref/a.md', usage: 'Local reference doc', mode: 'preload', bundled: true},
  {name: 'http-ref', kind: 'url', target: 'http://example.com/spec', usage: 'HTTP spec mirror', mode: 'on-demand', bundled: false},
  {name: 'ext-dir', kind: 'dir', target: 'C:\\docs', usage: 'External docs folder', mode: 'on-demand', bundled: false},
]

describe('parseResourcesYaml and serializeResourcesYaml', () => {
  test('null, empty and whitespace YAML or missing resources list returns []', () => {
    assert.deepEqual(parseResourcesYaml(null), [])
    assert.deepEqual(parseResourcesYaml(''), [])
    assert.deepEqual(parseResourcesYaml('  \n  '), [])
    assert.deepEqual(parseResourcesYaml('version: 1\n'), [])
    assert.deepEqual(parseResourcesYaml(stringify({version: 1, resources: []})), [])
  })

  test('parses valid resources, defaults mode to on-demand, roundtrips deterministically via serializer', () => {
    const noMode = stringify({version: 1, resources: [{name: 'plain', kind: 'file', target: './rel/a.txt', usage: 'Read me', bundled: false}]})
    const parsedDefaultMode = parseResourcesYaml(noMode)
    assert.equal(parsedDefaultMode[0]?.mode, 'on-demand')

    const noVersion = stringify({resources: sampleResources})
    assert.deepEqual(parseResourcesYaml(noVersion), sampleResources)

    const text = serializeResourcesYaml(sampleResources)
    assert.equal(serializeResourcesYaml(parseResourcesYaml(text)), text)
    assert.deepEqual(
      parseResourcesYaml(text).map(e => e.name),
      ['ext-dir', 'http-ref', 'local-doc', 'web-ref'],
    )
    const shuffled = [sampleResources[2], sampleResources[0], sampleResources[3], sampleResources[1]].filter((e): e is ResourceEntry => e !== undefined)
    assert.equal(serializeResourcesYaml(shuffled), text)
    assert.equal(sampleResources[0]?.name, 'web-ref')
    assert.equal(serializeResourcesYaml([]), serializeResourcesYaml([]))
    assert.deepEqual(parseResourcesYaml(serializeResourcesYaml([])), [])
    const firstRes = sampleResources[0]
    const sameName = [
      {...firstRes, target: 'https://a.example.com'},
      {...firstRes, target: 'https://b.example.com'},
    ]
    assert.ok(serializeResourcesYaml(sameName).includes('target: https://a.example.com'))
  })

  test('rejects invalid version, count overflow, non-list resources and non-record entries', () => {
    expectSpecError(() => parseResourcesYaml('[1, 2]'))
    expectSpecError(() => parseResourcesYaml(stringify({version: 2, resources: []})))
    expectSpecError(() => parseResourcesYaml(stringify({version: '1', resources: []})))
    expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: 'nope'})))
    expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: [123]})))
    const tooMany = Array.from({length: LIMITS.maxResources + 1}, (_v, i) => ({name: `r${i}`, kind: 'file', target: `resources/f${i}.txt`, usage: 'Use it', mode: 'on-demand', bundled: true}))
    expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: tooMany})))
  })

  test('rejects bad names, duplicate names, bad kind, target and mode and usage lengths', () => {
    const good = sampleResources[0]
    assert.ok(good !== undefined)
    const badItems: unknown[] = [
      {...good, name: 'Bad_Name'},
      {...good, name: ''},
      {...good, name: 'a'.repeat(49)},
      {...good, kind: 'link'},
      {...good, target: 42},
      {...good, target: ''},
      {...good, target: 'not-a-url'},
      {...good, target: 'ftp://example.com/x'},
      {...good, target: 'file:///etc/passwd'},
      {...good, mode: 'lazy'},
      {...good, usage: ''},
      {...good, usage: 7},
      {...good, usage: 'u'.repeat(301)},
      {kind: 'file', target: 'a.md', usage: 'ok', bundled: false},
    ]
    for (const item of badItems) {
      expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: [item]})))
    }
    expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: [good, good]})))
  })

  test('rejects invalid bundled flag and bundled target rules', () => {
    const base = {name: 'bundled-one', kind: 'file', target: 'resources/a.txt', usage: 'Use it', mode: 'on-demand'}
    const badBundled = [
      {...base, bundled: 'yes'},
      {...base, kind: 'url', target: 'https://example.com/a', bundled: true},
      {...base, target: 'docs/a.txt', bundled: true},
      {...base, target: 'resources/', bundled: true},
      {...base, target: 'resources/../evil.txt', bundled: true},
      {...base, target: 'resources\\a.txt', bundled: true},
      {...base, target: 'resources/sub\\a.txt', bundled: true},
    ]
    for (const item of badBundled) {
      expectSpecError(() => parseResourcesYaml(stringify({version: 1, resources: [item]})))
    }
  })
})

describe('parsePermissionsYaml and serializePermissionsYaml', () => {
  test('null, empty, missing tools or missing allow/deny lists yield deduped sorted defaults', () => {
    assert.deepEqual(parsePermissionsYaml(null), {allow: [], deny: []})
    assert.deepEqual(parsePermissionsYaml(''), {allow: [], deny: []})
    assert.deepEqual(parsePermissionsYaml('  \n'), {allow: [], deny: []})
    assert.deepEqual(parsePermissionsYaml('version: 1\n'), {allow: [], deny: []})
    assert.deepEqual(parsePermissionsYaml('version: 1\ntools:\n  allow: [web_fetch, bash, web_fetch]\n  deny: [write]\n'), {allow: ['bash', 'web_fetch'], deny: ['write']})
    assert.deepEqual(parsePermissionsYaml(stringify({tools: {allow: ['bash']}})), {allow: ['bash'], deny: []})
    assert.deepEqual(parsePermissionsYaml(stringify({tools: {deny: ['bash']}})), {allow: [], deny: ['bash']})
  })

  test('rejects bad version, bad tools shape, bad token strings, non-string tokens and run_code', () => {
    expectSpecError(() => parsePermissionsYaml(stringify({version: 2})))
    expectSpecError(() => parsePermissionsYaml(stringify({version: 1, tools: []})))
    expectSpecError(() => parsePermissionsYaml(stringify({version: 1, tools: {allow: 'bash'}})))
    expectSpecError(() => parsePermissionsYaml(stringify({version: 1, tools: {deny: 'bash'}})))
    for (const token of ['bad token', '', 'x'.repeat(65), 123]) {
      expectSpecError(() => parsePermissionsYaml(stringify({version: 1, tools: {allow: [token]}})))
      expectSpecError(() => parsePermissionsYaml(stringify({version: 1, tools: {deny: [token]}})))
    }
    expectSpecError(() => parsePermissionsYaml('version: 1\ntools:\n  allow: [run_code]\n'))
    expectSpecError(() => parsePermissionsYaml('version: 1\ntools:\n  deny: [run_code]\n'))
  })

  test('serializePermissionsYaml returns empty string when both lists empty and stable yaml otherwise', () => {
    assert.equal(serializePermissionsYaml({allow: [], deny: []}), '')
    const a = serializePermissionsYaml({allow: ['write', 'bash', 'write'], deny: []})
    assert.notEqual(a, '')
    assert.deepEqual(parsePermissionsYaml(a), {allow: ['bash', 'write'], deny: []})
    assert.equal(serializePermissionsYaml(parsePermissionsYaml(a)), a)
    const d = serializePermissionsYaml({allow: [], deny: ['bash']})
    assert.deepEqual(parsePermissionsYaml(d), {allow: [], deny: ['bash']})
    expectSpecError(() => serializePermissionsYaml({allow: ['run_code'], deny: []}))
  })
})

describe('isAllowedPackagePath', () => {
  test('allows clean capability package paths and bundled resource files', () => {
    const allowed = [
      'TEAMMATE.md',
      'avatar.svg',
      'resources.yaml',
      'permissions.yaml',
      'prompts/10-style.md',
      'prompts/style.md',
      'context/security.md',
      'skills/my-skill/SKILL.md',
      'skills/my-skill/references/a.txt',
      'skills/my-skill',
      'resources/bundled/a.txt',
    ]
    for (const p of allowed) {
      assert.equal(isAllowedPackagePath(p), true, `expected allowed: ${p}`)
    }
  })

  test('rejects dot segments, hidden dotfiles, unknown top-level, traversal, absolute and malformed names', () => {
    const disallowed = [
      '',
      'other.txt',
      'package.json',
      'resources',
      '.DS_Store',
      '.git/config',
      'prompts/.hidden.md',
      'prompts/sub/a.md',
      'prompts/BAD.md',
      'prompts/1234-a.md',
      'context/BAD.md',
      'context/sub/a.md',
      '../TEAMMATE.md',
      'a/../b',
      'a/./b',
      '/abs/path',
      'C:/win/path',
      'skills/',
      'skills/BadName/SKILL.md',
      'skills/my-skill/.hidden',
      'skills/my-skill//a.txt',
      'prompts\\10-a.md',
      'a\u0000b',
      'resources/.git',
    ]
    for (const p of disallowed) {
      assert.equal(isAllowedPackagePath(p), false, `expected disallowed: ${p}`)
    }
  })
})

describe('groupOfChange', () => {
  test('returns ChangeKind for every ChangeItemDto union variant', () => {
    const base = {changeKey: 'k', op: 'modify' as const, title: 'T', subPath: null, stats: {added: 1, removed: 1}, overlap: false, baseText: null, currentText: null, lines: []}
    const items: ChangeItemDto[] = [
      {...base, kind: 'prompt', blockSlug: 'p', order: 10},
      {...base, kind: 'context', blockSlug: 'c', order: null},
      {...base, kind: 'skill', descLines: [], attachedAdded: [], attachedRemoved: []},
      {...base, kind: 'resource', rows: [], resKind: 'file', bundled: false},
      {...base, kind: 'permission', tool: 'bash', fromText: 'on', toText: 'off', toAllowed: false},
      {...base, kind: 'profile', part: 'field', field: {label: 'title', fieldType: 'text', textOld: 'a', textNew: 'b', tagsAdded: [], tagsRemoved: [], selectOld: '', selectNew: ''}},
      {...base, kind: 'profile', part: 'body'},
      {...base, kind: 'profile', part: 'avatar', oldSvg: null, newSvg: null},
    ]
    const kinds = items.map(item => groupOfChange(item))
    assert.deepEqual(kinds, ['prompt', 'context', 'skill', 'resource', 'permission', 'profile', 'profile', 'profile'])
  })
})

test('isAllowedPackagePath rejects unknown top-level folders with nested files', () => {
  assert.equal(isAllowedPackagePath('bogus/file.txt'), false)
  assert.equal(isAllowedPackagePath('other/deep/a.md'), false)
})

describe('skill invocation boolean forms and avatar/path guards', () => {
  test('parseSkillMd accepts boolean, numeric and string boolean spellings and rejects invalid values', () => {
    const base = (extra: string) => `---\nname: s-a\ndescription: d\n${extra}---\nbody`
    expect(parseSkillMd(base(''), 's-a').invocation).toEqual({modelInvocable: true, userInvocable: true})
    expect(parseSkillMd(base('disable-model-invocation: true\n'), 's-a').invocation.modelInvocable).toBe(false)
    expect(parseSkillMd(base('disable-model-invocation: on\n'), 's-a').invocation.modelInvocable).toBe(false)
    expect(parseSkillMd(base('disable-model-invocation: 1\n'), 's-a').invocation.modelInvocable).toBe(false)
    expect(parseSkillMd(base('disable-model-invocation: "true"\n'), 's-a').invocation.modelInvocable).toBe(false)
    expect(parseSkillMd(base('user-invocable: "yes"\n'), 's-a').invocation.userInvocable).toBe(true)
    expect(parseSkillMd(base('user-invocable: "on"\n'), 's-a').invocation.userInvocable).toBe(true)
    expect(parseSkillMd(base('user-invocable: "false"\n'), 's-a').invocation.userInvocable).toBe(false)
    expect(parseSkillMd(base('disable-model-invocation: 0\n'), 's-a').invocation.modelInvocable).toBe(true)
    expect(parseSkillMd(base('user-invocable: false\n'), 's-a').invocation.userInvocable).toBe(false)
    expect(parseSkillMd(base('user-invocable: no\n'), 's-a').invocation.userInvocable).toBe(false)
    expect(parseSkillMd(base('user-invocable: off\n'), 's-a').invocation.userInvocable).toBe(false)
    expect(parseSkillMd(base('user-invocable: "0"\n'), 's-a').invocation.userInvocable).toBe(false)
    expect(parseSkillMd(base('user-invocable: yes\n'), 's-a').invocation.userInvocable).toBe(true)
    for (const bad of ['maybe', '2', '[1]']) {
      expect(() => parseSkillMd(base(`user-invocable: ${bad}\n`), 's-a')).toThrow()
    }
  })

  test('validateAvatar and assertAllowedTreePaths enforce size, xss and package path whitelist', () => {
    const enc = (t: string) => new TextEncoder().encode(t)
    validateAvatar(enc('<svg></svg>'))
    expect(() => {
      validateAvatar(enc(`<svg>${'a'.repeat(65540)}</svg>`))
    }).toThrow()
    expect(() => {
      validateAvatar(enc('<svg><script>alert(1)</script></svg>'))
    }).toThrow()
    expect(() => {
      validateAvatar(enc('<svg><g ONLOAD="x()"/></svg>'))
    }).toThrow()
    expect(() => {
      validateAvatar(enc('<svg><a href="https://evil.example/x">x</a></svg>'))
    }).toThrow()
    expect(() => {
      validateAvatar(enc('<svg><a src="http://evil.example/x">x</a></svg>'))
    }).toThrow()
    expect(() => {
      assertAllowedTreePaths({'TEAMMATE.md': enc('x'), 'foo.js': enc('x')})
    }).toThrow()
    expect(() => {
      assertAllowedTreePaths({'TEAMMATE.md': enc('x'), 'avatar.svg': enc('<script/>')})
    }).toThrow()
    assertAllowedTreePaths({'TEAMMATE.md': enc('x'), 'avatar.svg': enc('<svg/>')})
  })
})
