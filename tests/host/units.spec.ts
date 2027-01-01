import assert from 'node:assert/strict'
import {describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {hashTree, type CapabilityTree} from '../../src/host/fsTree'
import {isAllowedPackagePath, parsePermissionsYaml, parseResourcesYaml, parseSkillMd, parseTeammateMd, serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {
  PROFILE_FIELD_KEYS,
  STARTER_NAME,
  applyOverlay,
  applyOverlaySubset,
  applyUnit,
  avatarUnitText,
  canonicalEqual,
  contextUnitText,
  extractUnit,
  findPromptPath,
  normalizePromptFiles,
  parseUnitKey,
  pathToOverlayUpdate,
  permissionUnitMembership,
  profileBodyText,
  profileFieldLabel,
  profileFieldValue,
  promptUnitSlice,
  resourceUnitEntry,
  skillUnitFiles,
  starterTree,
  unitChangeLabel,
} from '../../src/host/units'
import {splitFrontMatter} from '../../src/host/yamlDoc'
import {INITIAL_VERSION} from '../../src/shared/constants'
import type {ResourceEntry, TeammateFrontMatter, UnitTarget} from '../../src/shared/types'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const enc = (s: string): Uint8Array => encoder.encode(s)
const dec = (b: Uint8Array): string => decoder.decode(b)
const treeText = (tree: CapabilityTree, path: string): string | null => (Object.hasOwn(tree, path) ? dec(tree[path]) : null)

const resOwasp: ResourceEntry = {name: 'owasp', kind: 'url', target: 'https://owasp.org/', usage: 'Security reference', mode: 'on-demand', bundled: false}
const resDocs: ResourceEntry = {name: 'docs', kind: 'file', target: 'resources/docs/guide.md', usage: 'Bundled guide', mode: 'preload', bundled: true}

const skillMd = (name = 'pdf', desc = 'Read PDF documents'): string => `---\nname: ${name}\ndescription: ${desc}\n---\n# PDF Skill\nExtract text from PDFs.\n`

const makeFront = (over: Partial<TeammateFrontMatter> = {}): TeammateFrontMatter => ({
  name: 'sec-reviewer',
  title: 'Security Reviewer',
  summary: 'Reviews code for security issues',
  version: '1.2.3',
  hue: 'iris',
  tags: ['sec'],
  model: 'deepseek-chat',
  reasoningEffort: 'high',
  ...over,
})

const tmFile = (over: Partial<TeammateFrontMatter> = {}, body = 'Resume body\nLine two\n'): string => serializeTeammateMd(makeFront(over), body)

const baseTree = (): CapabilityTree => ({
  'TEAMMATE.md': enc(tmFile()),
  'prompts/10-identity.md': enc('# Identity\nYou are a security reviewer.\n'),
  'prompts/20-review.md': enc('# Review\nReview code carefully.\n'),
  'context/arch.md': enc('Architecture notes\n'),
  'skills/pdf/SKILL.md': enc(skillMd()),
  'skills/pdf/refs/tips.md': enc('Tips v1\n'),
  'resources.yaml': enc(serializeResourcesYaml([resOwasp, resDocs])),
  'permissions.yaml': enc(serializePermissionsYaml({allow: ['read'], deny: ['bash']})),
  'avatar.svg': enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>\n'),
})

const expectStoreError = (fn: () => unknown, code?: string): StoreError => {
  let caught: unknown
  try {
    fn()
  } catch (err) {
    caught = err
  }
  assert.ok(caught instanceof StoreError, `Expected StoreError, got ${String(caught)}`)
  if (code !== undefined) assert.equal(caught.code, code)
  return caught
}

describe('starterTree and canonical helpers', () => {
  test('starterTree is valid, fresh per call, and uses placeholder slug', () => {
    const a = starterTree()
    const b = starterTree()
    const front = parseTeammateMd(treeText(a, 'TEAMMATE.md') ?? '').front
    expect(front.name).toBe('new-teammate')
    expect(front.name).toBe(STARTER_NAME)
    expect(front.version).toBe(INITIAL_VERSION)
    expect(Object.hasOwn(a, 'prompts/10-identity.md')).toBe(true)
    for (const p of Object.keys(a)) expect(isAllowedPackagePath(p)).toBe(true)
    a['TEAMMATE.md'][0] = 0
    expect(a['TEAMMATE.md'][0]).not.toBe(b['TEAMMATE.md'][0])
  })

  test('canonicalEqual and labels cover all label branches', () => {
    expect(canonicalEqual({a: [1, 'x']}, {a: [1, 'x']})).toBe(true)
    expect(canonicalEqual({a: 1}, {a: 2})).toBe(false)
    expect(PROFILE_FIELD_KEYS).toEqual(['title', 'summary', 'hue', 'tags', 'model', 'reasoningEffort'])
    for (const f of PROFILE_FIELD_KEYS) expect(profileFieldLabel(f).length).toBeGreaterThan(0)
    expect(unitChangeLabel('prompt:identity')).toBe('Prompt identity')
    expect(unitChangeLabel('context:arch')).toBe('Context arch')
    expect(unitChangeLabel('skill:pdf')).toBe('Skill pdf')
    expect(unitChangeLabel('resource:owasp')).toBe('Resource owasp')
    expect(unitChangeLabel('permission:allow:read')).toBe('Permission allow read')
    expect(unitChangeLabel('permission:deny:bash')).toBe('Permission deny bash')
    expect(unitChangeLabel('profile:field:title')).toBe('Profile Title')
    expect(unitChangeLabel('profile:body')).toBe('Profile body')
    expect(unitChangeLabel('profile:avatar')).toBe('Avatar')
  })
})

describe('parseUnitKey and extractUnit', () => {
  test('parseUnitKey parses every unit family and rejects malformed keys', () => {
    expect(parseUnitKey('prompt:my-block')).toEqual({unit: 'prompt', slug: 'my-block'})
    expect(parseUnitKey('context:arch')).toEqual({unit: 'context', slug: 'arch'})
    expect(parseUnitKey('skill:pdf')).toEqual({unit: 'skill', name: 'pdf'})
    expect(parseUnitKey('resource:owasp')).toEqual({unit: 'resource', name: 'owasp'})
    expect(parseUnitKey('permission:allow:mcp:read')).toEqual({unit: 'permission', list: 'allow', tool: 'mcp:read'})
    expect(parseUnitKey('permission:deny:bash')).toEqual({unit: 'permission', list: 'deny', tool: 'bash'})
    expect(parseUnitKey('profile:field:model')).toEqual({unit: 'profile-field', field: 'model'})
    expect(parseUnitKey('profile:body')).toEqual({unit: 'profile-body'})
    expect(parseUnitKey('profile:avatar')).toEqual({unit: 'profile-avatar'})

    const badKeys = [
      '',
      'unknown:x',
      'prompt:',
      'prompt:9bad',
      'prompt:UPPER',
      'context:',
      'context:Bad',
      'skill:',
      'skill:Bad_Name',
      'resource:',
      'resource:Bad',
      'permission:other:x',
      'permission:allow:',
      'permission:deny:bad token',
      `permission:allow:${'x'.repeat(65)}`,
      'profile:field:name',
      'profile:field:version',
      'profile:field:bogus',
      'profile:body:extra',
      'profile:',
    ]
    for (const k of badKeys) expectStoreError(() => parseUnitKey(k), 'tm/invalid-request')
    expectStoreError(() => extractUnit(baseTree(), 'bogus'), 'tm/invalid-request')
  })

  test('extractUnit returns canonical slices with LF normalization and null absence', () => {
    const t = baseTree()
    t['prompts/30-crlf.md'] = enc('line1\r\nline2\r\n')
    t['prompts/plain.md'] = enc('plain text\r\n')
    t['skills/pdf/logo.bin'] = new Uint8Array([0x89, 0x50, 0xff, 0xfe])
    expect(extractUnit(t, 'prompt:identity')).toEqual({order: 10, text: '# Identity\nYou are a security reviewer.\n'})
    expect(extractUnit(t, 'prompt:crlf')).toEqual({order: 30, text: 'line1\nline2\n'})
    expect(extractUnit(t, 'prompt:plain')).toEqual({order: null, text: 'plain text\n'})
    expect(extractUnit(t, 'prompt:missing')).toBeNull()
    expect(promptUnitSlice(t, 'identity')).toEqual({order: 10, text: '# Identity\nYou are a security reviewer.\n'})
    expect(findPromptPath(t, 'identity')).toBe('prompts/10-identity.md')
    expect(findPromptPath(t, 'plain')).toBe('prompts/plain.md')
    expect(findPromptPath(t, 'missing')).toBeNull()

    expect(extractUnit(t, 'context:arch')).toBe('Architecture notes\n')
    expect(extractUnit(t, 'context:missing')).toBeNull()
    expect(contextUnitText(t, 'arch')).toBe('Architecture notes\n')

    const skillFiles = skillUnitFiles(t, 'pdf')
    expect(skillFiles).not.toBeNull()
    expect(Object.keys(skillFiles ?? {})).toEqual(['SKILL.md', 'logo.bin', 'refs/tips.md'])
    expect(skillFiles?.['logo.bin']).toEqual({base64: Buffer.from([0x89, 0x50, 0xff, 0xfe]).toString('base64')})
    expect(extractUnit(t, 'skill:pdf')).toEqual(skillFiles)
    expect(extractUnit(t, 'skill:missing')).toBeNull()
    expect(skillUnitFiles(t, 'missing')).toBeNull()

    expect(extractUnit(t, 'resource:owasp')).toEqual(resOwasp)
    expect(extractUnit(t, 'resource:missing')).toBeNull()
    expect(resourceUnitEntry(t, 'docs')).toEqual(resDocs)
    expect(resourceUnitEntry({'TEAMMATE.md': enc(tmFile())}, 'owasp')).toBeNull()

    expect(extractUnit(t, 'permission:allow:read')).toBe(true)
    expect(extractUnit(t, 'permission:allow:write')).toBe(false)
    expect(extractUnit(t, 'permission:deny:bash')).toBe(true)
    expect(extractUnit(t, 'permission:deny:write')).toBe(false)
    expect(extractUnit({}, 'permission:allow:read')).toBe(false)
    expect(permissionUnitMembership(t, 'allow', 'read')).toBe(true)
    expect(permissionUnitMembership(t, 'deny', 'bash')).toBe(true)

    expect(extractUnit(t, 'profile:field:title')).toBe('Security Reviewer')
    expect(extractUnit(t, 'profile:field:summary')).toBe('Reviews code for security issues')
    expect(extractUnit(t, 'profile:field:hue')).toBe('iris')
    expect(extractUnit(t, 'profile:field:tags')).toEqual(['sec'])
    expect(extractUnit(t, 'profile:field:model')).toBe('deepseek-chat')
    expect(extractUnit(t, 'profile:field:reasoningEffort')).toBe('high')
    expect(extractUnit(t, 'profile:body')).toBe('Resume body\nLine two\n')
    expect(extractUnit(t, 'profile:avatar')).toBe('<svg xmlns="http://www.w3.org/2000/svg"></svg>\n')

    const minimal: CapabilityTree = {'TEAMMATE.md': enc('---\nname: minimal-tm\ntitle: Min\nsummary: S\nversion: 0.1.0\n---\nbody\r\n')}
    expect(profileFieldValue(minimal, 'hue')).toBe('mist')
    expect(profileFieldValue(minimal, 'tags')).toEqual([])
    expect(profileFieldValue(minimal, 'model')).toBeNull()
    expect(profileFieldValue(minimal, 'reasoningEffort')).toBeNull()
    expect(extractUnit(minimal, 'profile:field:model')).toBeNull()
    expect(profileBodyText(minimal)).toBe('body\n')
    expect(avatarUnitText(minimal)).toBeNull()
    expect(profileBodyText({})).toBeNull()
    expect(profileFieldValue({}, 'title')).toBeNull()
    expect(extractUnit({}, 'profile:body')).toBeNull()
  })
})

describe('applyUnit', () => {
  test('prompt apply replaces same slug prefix without renumbering others', () => {
    const t = baseTree()
    t['prompts/plain.md'] = enc('old plain')
    const beforeHash = hashTree(t)
    const next = applyUnit(t, 'prompt:review', {deleted: false, kind: 'prompt', order: 5, text: '# Review\r\nNew body\r\n'})
    expect(Object.hasOwn(next, 'prompts/20-review.md')).toBe(false)
    expect(dec(next['prompts/05-review.md'])).toBe('# Review\nNew body\n')
    expect(Object.hasOwn(next, 'prompts/10-identity.md')).toBe(true)
    expect(hashTree(t)).toBe(beforeHash)

    const nullOrder = applyUnit(next, 'prompt:fresh', {deleted: false, kind: 'prompt', order: null, text: 'Fresh'})
    expect(Object.hasOwn(nullOrder, 'prompts/15-fresh.md')).toBe(false)
    expect(Object.hasOwn(nullOrder, 'prompts/20-fresh.md')).toBe(true)

    const onlyTm: CapabilityTree = {'TEAMMATE.md': enc(tmFile())}
    const firstPrompt = applyUnit(onlyTm, 'prompt:one', {deleted: false, kind: 'prompt', order: null, text: 'One'})
    expect(Object.hasOwn(firstPrompt, 'prompts/10-one.md')).toBe(true)

    const unprefixedOld = applyUnit({...onlyTm, 'prompts/plain.md': enc('p')}, 'prompt:plain', {deleted: false, kind: 'prompt', order: 0, text: 'P2'})
    expect(Object.keys(unprefixedOld).sort()).toEqual(['TEAMMATE.md', 'prompts/00-plain.md'])

    const deleted = applyUnit(next, 'prompt:review', {deleted: true})
    expect(findPromptPath(deleted, 'review')).toBeNull()
    const delAbsent = applyUnit(onlyTm, 'prompt:ghost', {deleted: true})
    expect(hashTree(delAbsent)).toBe(hashTree(onlyTm))

    for (const order of [-1, 1.5, 1000]) {
      expectStoreError(() => applyUnit(t, 'prompt:review', {deleted: false, kind: 'prompt', order, text: 'x'}), 'tm/invalid-request')
    }
  })

  test('applyUnit rejects kind mismatch and tombstone misuse for all variants', () => {
    const t = baseTree()
    expectStoreError(() => applyUnit(t, 'context:arch', {deleted: false, kind: 'prompt', order: 1, text: 'x'}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'prompt:identity', {deleted: false, kind: 'context', text: 'x'}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'context:arch', {deleted: false, kind: 'skill', files: {}}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'context:arch', {deleted: false, kind: 'resource', entry: resOwasp}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'resource:other', {deleted: false, kind: 'resource', entry: resOwasp}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'context:arch', {deleted: false, kind: 'permission', tool: 'read', enabled: true}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'permission:allow:read', {deleted: false, kind: 'permission', tool: 'bash', enabled: true}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'profile:body', {deleted: false, kind: 'profile-field', hasValue: true, value: 'x'}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'profile:field:title', {deleted: false, kind: 'profile-body', body: 'x'}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'context:arch', {deleted: false, kind: 'profile-avatar', svg: '<svg/>'}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'profile:field:title', {deleted: true}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'profile:body', {deleted: true}), 'tm/invalid-request')
  })

  test('skill apply replaces whole subtree with string and base64 files and validates paths', () => {
    const t = baseTree()
    const bin = new Uint8Array([0xff, 0xfe, 0x00, 0x81])
    const b64 = Buffer.from(bin).toString('base64')
    const next = applyUnit(t, 'skill:pdf', {deleted: false, kind: 'skill', files: {'SKILL.md': skillMd('pdf', 'Updated PDF description'), 'refs/new.md': 'New ref\r\n', 'data/bin.dat': {base64: b64}}})
    expect(Object.hasOwn(next, 'skills/pdf/refs/tips.md')).toBe(false)
    expect(Array.from(next['skills/pdf/data/bin.dat'])).toEqual(Array.from(bin))
    const canon = skillUnitFiles(next, 'pdf') ?? {}
    expect(canon['refs/new.md']).toBe('New ref\n')
    expect(canon['data/bin.dat']).toEqual({base64: b64})

    const emptySkill = applyUnit(next, 'skill:pdf', {deleted: false, kind: 'skill', files: {}})
    expect(skillUnitFiles(emptySkill, 'pdf')).toBeNull()
    const removedSkill = applyUnit(t, 'skill:pdf', {deleted: true})
    expect(extractUnit(removedSkill, 'skill:pdf')).toBeNull()

    for (const rel of ['../evil', './dot', '.hidden', 'a\\b', 'C:/x', '', '/abs', 'a//b', 'a\u0000b']) {
      expectStoreError(() => applyUnit(t, 'skill:pdf', {deleted: false, kind: 'skill', files: {[rel]: 'x'}}), 'tm/invalid-request')
    }
    const ok = applyUnit(t, 'skill:pdf', {deleted: false, kind: 'skill', files: {'scripts/run.py': 'print(1)\n'}})
    expect(dec(ok['skills/pdf/scripts/run.py'])).toBe('print(1)\n')
  })

  test('context, avatar, and permission apply cover add/remove/idempotence and run_code rejection', () => {
    const t = baseTree()
    const ctxAdded = applyUnit(t, 'context:deploy', {deleted: false, kind: 'context', text: 'Deploy notes\r\n'})
    expect(dec(ctxAdded['context/deploy.md'])).toBe('Deploy notes\n')
    const ctxDel = applyUnit(ctxAdded, 'context:deploy', {deleted: true})
    expect(Object.hasOwn(ctxDel, 'context/deploy.md')).toBe(false)

    const av = applyUnit(t, 'profile:avatar', {deleted: false, kind: 'profile-avatar', svg: '<svg>new</svg>\r\n'})
    expect(avatarUnitText(av)).toBe('<svg>new</svg>\n')
    expect(avatarUnitText(applyUnit(av, 'profile:avatar', {deleted: true}))).toBeNull()

    const p1 = applyUnit(t, 'permission:allow:web_fetch', {deleted: false, kind: 'permission', tool: 'web_fetch', enabled: true})
    expect(permissionUnitMembership(p1, 'allow', 'web_fetch')).toBe(true)
    expect(permissionUnitMembership(p1, 'allow', 'read')).toBe(true)
    expect(parsePermissionsYaml(treeText(p1, 'permissions.yaml')).allow).toEqual(['read', 'web_fetch'])
    const p2 = applyUnit(p1, 'permission:deny:write', {deleted: false, kind: 'permission', tool: 'write', enabled: true})
    expect(permissionUnitMembership(p2, 'deny', 'write')).toBe(true)
    const p3 = applyUnit(p2, 'permission:deny:write', {deleted: true})
    expect(permissionUnitMembership(p3, 'deny', 'write')).toBe(false)

    const onlyAllow: CapabilityTree = {'permissions.yaml': enc(serializePermissionsYaml({allow: ['only'], deny: []}))}
    const emptyPerm = applyUnit(onlyAllow, 'permission:allow:only', {deleted: false, kind: 'permission', tool: 'only', enabled: false})
    expect(Object.hasOwn(emptyPerm, 'permissions.yaml')).toBe(false)
    expect(permissionUnitMembership(emptyPerm, 'allow', 'only')).toBe(false)

    expectStoreError(() => applyUnit(t, 'permission:allow:run_code', {deleted: false, kind: 'permission', tool: 'run_code', enabled: true}), 'tm/invalid-spec')
  })

  test('resource apply updates, appends, deletes, validates, and avoids empty file creation', () => {
    const t = baseTree()
    const updatedEntry: ResourceEntry = {...resOwasp, usage: 'Updated usage', mode: 'preload'}
    const u = applyUnit(t, 'resource:owasp', {deleted: false, kind: 'resource', entry: updatedEntry})
    expect(resourceUnitEntry(u, 'owasp')).toEqual(updatedEntry)
    expect(resourceUnitEntry(u, 'docs')).toEqual(resDocs)

    const added = applyUnit(u, 'resource:extra', {deleted: false, kind: 'resource', entry: {...resOwasp, name: 'extra'}})
    expect(parseResourcesYaml(treeText(added, 'resources.yaml'))).toHaveLength(3)

    const removed = applyUnit(added, 'resource:docs', {deleted: true})
    expect(resourceUnitEntry(removed, 'docs')).toBeNull()
    expect(resourceUnitEntry(removed, 'owasp')).not.toBeNull()

    const noResTree: CapabilityTree = {'TEAMMATE.md': enc(tmFile())}
    const noopDel = applyUnit(noResTree, 'resource:ghost', {deleted: true})
    expect(Object.hasOwn(noopDel, 'resources.yaml')).toBe(false)

    const singleRes: CapabilityTree = {'resources.yaml': enc(serializeResourcesYaml([resOwasp]))}
    const emptied = applyUnit(singleRes, 'resource:owasp', {deleted: true})
    expect(parseResourcesYaml(treeText(emptied, 'resources.yaml'))).toEqual([])

    expectStoreError(() => applyUnit(t, 'resource:bad', {deleted: false, kind: 'resource', entry: {...resOwasp, name: 'bad', target: 'not a url'}}), 'tm/invalid-spec')
  })

  test('profile-field and profile-body apply preserve front matter and validate results', () => {
    const rawWithComment = tmFile().replace('title:', '# keep comment\ntitle:')
    const t: CapabilityTree = {'TEAMMATE.md': enc(rawWithComment)}
    const next = applyUnit(t, 'profile:field:title', {deleted: false, kind: 'profile-field', hasValue: true, value: 'New Title', reason: 'rename'})
    const rawNext = treeText(next, 'TEAMMATE.md') ?? ''
    expect(rawNext).toContain('# keep comment')
    expect(profileFieldValue(next, 'title')).toBe('New Title')
    expect(parseTeammateMd(rawNext).front.version).toBe('1.2.3')
    expect(Object.hasOwn(parseTeammateMd(rawNext).front, 'model')).toBe(true)

    const noModel = applyUnit(t, 'profile:field:model', {deleted: false, kind: 'profile-field', hasValue: false, value: null})
    expect(profileFieldValue(noModel, 'model')).toBeNull()

    expectStoreError(() => applyUnit(t, 'profile:field:title', {deleted: false, kind: 'profile-field', hasValue: false, value: null}), 'tm/invalid-spec')
    expectStoreError(() => applyUnit(t, 'profile:field:model', {deleted: false, kind: 'profile-field', hasValue: true, value: undefined}), 'tm/invalid-request')
    expectStoreError(() => applyUnit(t, 'profile:field:tags', {deleted: false, kind: 'profile-field', hasValue: true, value: 'not-array'}), 'tm/invalid-spec')

    const before = splitFrontMatter(rawWithComment)
    const bodyChanged = applyUnit(t, 'profile:body', {deleted: false, kind: 'profile-body', body: 'New body\r\nline\r\n'})
    const rawBody = treeText(bodyChanged, 'TEAMMATE.md') ?? ''
    expect(splitFrontMatter(rawBody).rawFrontBlock).toBe(before.rawFrontBlock)
    expect(profileBodyText(bodyChanged)).toBe('New body\nline\n')

    expectStoreError(() => applyUnit({}, 'profile:field:title', {deleted: false, kind: 'profile-field', hasValue: true, value: 'x'}), 'tm/invalid-spec')
    expectStoreError(() => applyUnit({}, 'profile:body', {deleted: false, kind: 'profile-body', body: 'x'}), 'tm/invalid-spec')
  })
})

describe('normalizePromptFiles and overlays', () => {
  test('normalizePromptFiles sorts by numeric order then filename and canonicalizes 10/20/30', () => {
    const t: CapabilityTree = {
      'TEAMMATE.md': enc(tmFile()),
      'prompts/20-beta.md': enc('beta'),
      'prompts/10-zeta.md': enc('zeta'),
      'prompts/10-alpha.md': enc('alpha'),
      'prompts/05-first.md': enc('first'),
      'prompts/plain.md': enc('plain'),
      'prompts/notes.txt': enc('keep me'),
      'other/file.md': enc('outside'),
    }
    const n = normalizePromptFiles(t)
    expect(Object.keys(n).sort()).toEqual(
      ['TEAMMATE.md', 'other/file.md', 'prompts/10-first.md', 'prompts/20-alpha.md', 'prompts/30-zeta.md', 'prompts/40-beta.md', 'prompts/50-plain.md', 'prompts/notes.txt'].sort(),
    )
    expect(dec(n['prompts/10-first.md'])).toBe('first')
    expect(dec(n['prompts/20-alpha.md'])).toBe('alpha')
    expect(dec(n['prompts/30-zeta.md'])).toBe('zeta')
    expect(dec(n['prompts/40-beta.md'])).toBe('beta')
    expect(dec(n['prompts/50-plain.md'])).toBe('plain')
    expect(dec(n['prompts/notes.txt'])).toBe('keep me')
  })

  test('applyOverlay and applyOverlaySubset fold sorted keys, normalize once, and stay pure', () => {
    const t = baseTree()
    const beforeHash = hashTree(t)
    const overlay: Record<string, UnitTarget> = {
      'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: 'Identity updated'},
      'context:extra': {deleted: false, kind: 'context', text: 'Extra ctx'},
    }
    const out = applyOverlay(t, overlay)
    expect(Object.hasOwn(out, 'prompts/10-identity.md')).toBe(true)
    expect(dec(out['prompts/10-identity.md'])).toBe('Identity updated')
    expect(dec(out['context/extra.md'])).toBe('Extra ctx')
    expect(Object.keys(out).filter(k => k.startsWith('prompts/'))).toEqual(['prompts/10-identity.md', 'prompts/20-review.md'])
    expect(hashTree(t)).toBe(beforeHash)

    const messy: CapabilityTree = {'prompts/15-one.md': enc('one')}
    expect(Object.keys(applyOverlay(messy, {}))).toEqual(['prompts/10-one.md'])

    const sub = applyOverlaySubset(t, overlay, new Set(['context:extra', 'context:not-in-overlay', 'context:extra']))
    expect(Object.hasOwn(sub, 'context/extra.md')).toBe(true)
    expect(promptUnitSlice(sub, 'identity')?.text).toContain('You are a security reviewer')
  })
})

describe('pathToOverlayUpdate', () => {
  test('prompt create, unprefixed write, reorder, delete tombstones, and pruning', () => {
    const cur = baseTree()
    const explicit = pathToOverlayUpdate(cur, {}, 'prompts/30-extra.md', '# Extra\nNew prompt\n', 'add extra')
    expect(explicit.overlay['prompt:extra']).toEqual({deleted: false, kind: 'prompt', order: 30, text: '# Extra\nNew prompt\n', reason: 'add extra'})
    expect(explicit.touchedKeys).toEqual(['prompt:extra'])
    expect(explicit.changedLabels).toEqual(['Prompt extra'])
    expect(explicit.draftTmSlug).toBeUndefined()

    const unprefixedNew = pathToOverlayUpdate(cur, {}, 'prompts/fresh.md', 'Fresh body')
    expect(unprefixedNew.overlay['prompt:fresh']).toMatchObject({kind: 'prompt', order: 30})

    const unprefixedExisting = pathToOverlayUpdate(cur, {}, 'prompts/review.md', 'Edited review body')
    expect(unprefixedExisting.overlay['prompt:review']).toMatchObject({kind: 'prompt', order: 20, text: 'Edited review body'})
    const appliedReview = applyOverlay(cur, unprefixedExisting.overlay)
    expect(findPromptPath(appliedReview, 'review')).toBe('prompts/20-review.md')
    expect(dec(appliedReview['prompts/20-review.md'])).toBe('Edited review body')

    const reordered = pathToOverlayUpdate(cur, {}, 'prompts/05-review.md', dec(cur['prompts/20-review.md']))
    expect(reordered.overlay['prompt:review']).toMatchObject({kind: 'prompt', order: 5})
    const appliedReorder = applyOverlay(cur, reordered.overlay)
    expect(
      Object.keys(appliedReorder)
        .filter(k => k.startsWith('prompts/'))
        .sort(),
    ).toEqual(['prompts/10-review.md', 'prompts/20-identity.md'])

    const singleDigit = pathToOverlayUpdate(cur, {}, 'prompts/7-review.md', 'Seven')
    expect(singleDigit.overlay['prompt:review']).toMatchObject({kind: 'prompt', order: 7})

    const delExisting = pathToOverlayUpdate(cur, {}, 'prompts/20-review.md', null, 'remove')
    expect(delExisting.overlay).toEqual({'prompt:review': {deleted: true}})
    const delUnprefixed = pathToOverlayUpdate(cur, {}, 'prompts/review.md', null)
    expect(delUnprefixed.overlay).toEqual({'prompt:review': {deleted: true}})
    const delAbsent = pathToOverlayUpdate(cur, {}, 'prompts/ghost.md', null)
    expect(delAbsent).toEqual({overlay: {}, touchedKeys: [], changedLabels: []})

    const firstPass = pathToOverlayUpdate(cur, {}, 'prompts/10-identity.md', 'Changed identity')
    expect(Object.hasOwn(firstPass.overlay, 'prompt:identity')).toBe(true)
    const revertPass = pathToOverlayUpdate(cur, firstPass.overlay, 'prompts/10-identity.md', dec(cur['prompts/10-identity.md']))
    expect(revertPass.overlay).toEqual({})

    const addThenDeleteNew = pathToOverlayUpdate(cur, {}, 'prompts/new-temp.md', 'Temp')
    const deleteTemp = pathToOverlayUpdate(cur, addThenDeleteNew.overlay, 'prompts/new-temp.md', null)
    expect(deleteTemp.overlay).toEqual({})

    const renameStep1 = pathToOverlayUpdate(cur, {}, 'prompts/30-renamed.md', 'Renamed body')
    const renameStep2 = pathToOverlayUpdate(cur, renameStep1.overlay, 'prompts/10-identity.md', null)
    expect(Object.keys(renameStep2.overlay).sort()).toEqual(['prompt:identity', 'prompt:renamed'])
    expect(renameStep2.overlay['prompt:identity']).toEqual({deleted: true})
  })

  test('skill writes, attached deletes, binary preservation, and skill deletions', () => {
    const cur = baseTree()
    cur['skills/pdf/logo.bin'] = new Uint8Array([0xff, 0xfe])
    const editAttached = pathToOverlayUpdate(cur, {}, 'skills/pdf/refs/tips.md', 'Tips v2', 'update tips')
    const skillTarget = editAttached.overlay['skill:pdf']
    if (!skillTarget || skillTarget.deleted || skillTarget.kind !== 'skill') throw new Error('expected skill target')
    expect(skillTarget.files['refs/tips.md']).toBe('Tips v2')
    expect(skillTarget.files['logo.bin']).toEqual({base64: Buffer.from([0xff, 0xfe]).toString('base64')})
    expect(skillTarget.reason).toBe('update tips')
    const appliedSkill = applyOverlay(cur, editAttached.overlay)
    expect(Array.from(appliedSkill['skills/pdf/logo.bin'])).toEqual([0xff, 0xfe])
    expect(dec(appliedSkill['skills/pdf/refs/tips.md'])).toBe('Tips v2')
    expect(pathToOverlayUpdate(cur, editAttached.overlay, 'skills/pdf/refs/tips.md', 'Tips v1\n').overlay).toEqual({})

    const delAttached = pathToOverlayUpdate(cur, {}, 'skills/pdf/refs/tips.md', null)
    const delTarget = delAttached.overlay['skill:pdf']
    if (!delTarget || delTarget.deleted || delTarget.kind !== 'skill') throw new Error('expected skill target')
    expect(Object.hasOwn(delTarget.files, 'refs/tips.md')).toBe(false)
    expect(Object.hasOwn(delTarget.files, 'SKILL.md')).toBe(true)

    expect(pathToOverlayUpdate(cur, {}, 'skills/pdf/SKILL.md', null).overlay['skill:pdf']).toEqual({deleted: true})
    expect(pathToOverlayUpdate(cur, {}, 'skills/pdf', null).overlay['skill:pdf']).toEqual({deleted: true})

    const delAbsentDir = pathToOverlayUpdate(cur, {}, 'skills/brand-new', null)
    expect(delAbsentDir.overlay).toEqual({})

    const writeNewSkill = pathToOverlayUpdate(cur, {}, 'skills/fresh/SKILL.md', skillMd('fresh', 'Fresh skill'))
    expect(Object.hasOwn(writeNewSkill.overlay, 'skill:fresh')).toBe(true)
    expect(parseSkillMd(dec(applyOverlay(cur, writeNewSkill.overlay)['skills/fresh/SKILL.md']), 'fresh').description).toBe('Fresh skill')

    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'skills/pdf', 'dir write'), 'tm/invalid-request')
  })

  test('context writes, deletes, and prune on revert', () => {
    const cur = baseTree()
    const added = pathToOverlayUpdate(cur, {}, 'context/deploy.md', 'Deploy info\n', 'ctx')
    expect(added.overlay['context:deploy']).toEqual({deleted: false, kind: 'context', text: 'Deploy info\n', reason: 'ctx'})
    expect(unitChangeLabel(Object.keys(added.overlay)[0])).toBe('Context deploy')
    const removedNew = pathToOverlayUpdate(cur, added.overlay, 'context/deploy.md', null)
    expect(removedNew.overlay).toEqual({})
    const editExisting = pathToOverlayUpdate(cur, {}, 'context/arch.md', 'Changed arch')
    expect(Object.hasOwn(editExisting.overlay, 'context:arch')).toBe(true)
    const reverted = pathToOverlayUpdate(cur, editExisting.overlay, 'context/arch.md', 'Architecture notes\n')
    expect(reverted.overlay).toEqual({})
    expect(pathToOverlayUpdate(cur, {}, 'context/arch.md', null).overlay).toEqual({'context:arch': {deleted: true}})
    expect(pathToOverlayUpdate(cur, {}, 'context/absent.md', null).overlay).toEqual({})
  })

  test('resources.yaml simulation updates, tombstones existing only, prunes stale, and validates', () => {
    const cur = baseTree()
    const nextRes: ResourceEntry[] = [
      {...resOwasp, usage: 'New owasp usage'},
      {...resDocs, name: 'bundled-two'},
    ]
    const seeded: Record<string, UnitTarget> = {
      'resource:stale': {deleted: false, kind: 'resource', entry: {...resOwasp, name: 'stale'}},
      'context:keep-me': {deleted: false, kind: 'context', text: 'untouched'},
    }
    const res = pathToOverlayUpdate(cur, seeded, 'resources.yaml', serializeResourcesYaml(nextRes), 'res update')
    expect(Object.keys(res.overlay).sort()).toEqual(['context:keep-me', 'resource:bundled-two', 'resource:docs', 'resource:owasp'])
    expect(res.overlay['resource:owasp']).toMatchObject({kind: 'resource', reason: 'res update', entry: nextRes[0]})
    expect(res.overlay['resource:docs']).toEqual({deleted: true})
    expect(res.overlay['context:keep-me']).toEqual({deleted: false, kind: 'context', text: 'untouched'})

    const applied = applyOverlay(cur, res.overlay)
    const codeUnitSort = (a: ResourceEntry, b: ResourceEntry): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    expect(parseResourcesYaml(treeText(applied, 'resources.yaml'))).toEqual([...nextRes].sort(codeUnitSort))

    const revertOnly = pathToOverlayUpdate(cur, {'resource:owasp': res.overlay['resource:owasp']}, 'resources.yaml', serializeResourcesYaml([resOwasp, resDocs]))
    expect(revertOnly.overlay).toEqual({})
    const delAll = pathToOverlayUpdate(cur, {}, 'resources.yaml', null)
    expect(delAll.overlay).toEqual({'resource:owasp': {deleted: true}, 'resource:docs': {deleted: true}})

    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'resources.yaml', 'resources: [{name: bad}]'), 'tm/invalid-spec')
    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'resources.yaml', serializeResourcesYaml([{...resOwasp, usage: ''}])), 'tm/invalid-spec')
  })

  test('permissions.yaml simulation uses canonical boolean membership and rejects run_code', () => {
    const cur = baseTree()
    const nextPerm = serializePermissionsYaml({allow: ['write', 'mcp:read'], deny: ['bash']})
    const seeded: Record<string, UnitTarget> = {'permission:allow:stale-noop': {deleted: false, kind: 'permission', tool: 'stale-noop', enabled: false}}
    const p = pathToOverlayUpdate(cur, seeded, 'permissions.yaml', nextPerm, 'perm change')
    expect(Object.keys(p.overlay).sort()).toEqual(['permission:allow:mcp:read', 'permission:allow:read', 'permission:allow:write'])
    expect(p.overlay['permission:allow:mcp:read']).toMatchObject({tool: 'mcp:read', enabled: true})
    expect(p.overlay['permission:allow:write']).toEqual({deleted: false, kind: 'permission', tool: 'write', enabled: true, reason: 'perm change'})
    expect(p.overlay['permission:allow:read']).toEqual({deleted: false, kind: 'permission', tool: 'read', enabled: false, reason: 'perm change'})

    const withColon = pathToOverlayUpdate(cur, {}, 'permissions.yaml', serializePermissionsYaml({allow: ['read', 'mcp:read'], deny: []}))
    expect(withColon.overlay['permission:allow:mcp:read']).toMatchObject({tool: 'mcp:read', enabled: true})
    expect(permissionUnitMembership(applyOverlay(cur, withColon.overlay), 'allow', 'mcp:read')).toBe(true)

    const delPerm = pathToOverlayUpdate(cur, {}, 'permissions.yaml', null)
    expect(delPerm.overlay['permission:allow:read']).toMatchObject({enabled: false})
    expect(delPerm.overlay['permission:deny:bash']).toMatchObject({enabled: false})
    expect(permissionUnitMembership(applyOverlay(cur, delPerm.overlay), 'deny', 'bash')).toBe(false)

    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'permissions.yaml', 'tools:\n  allow: [run_code]\n'), 'tm/invalid-spec')
    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'permissions.yaml', 'tools:\n  allow: ["bad token"]\n'), 'tm/invalid-spec')
    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'permissions.yaml', 'tools: [not-map]'), 'tm/invalid-spec')
  })

  test('avatar and TEAMMATE.md updates cover immutable name, ignored version, subset fields, and starter slug', () => {
    const cur = baseTree()
    const av = pathToOverlayUpdate(cur, {}, 'avatar.svg', '<svg>changed</svg>\r\n')
    expect(av.overlay['profile:avatar']).toEqual({deleted: false, kind: 'profile-avatar', svg: '<svg>changed</svg>\n'})
    expect(pathToOverlayUpdate(cur, av.overlay, 'avatar.svg', dec(cur['avatar.svg'])).overlay).toEqual({})
    expect(pathToOverlayUpdate(cur, {}, 'avatar.svg', null).overlay).toEqual({'profile:avatar': {deleted: true}})
    const noAv: CapabilityTree = {'TEAMMATE.md': enc(tmFile())}
    expect(pathToOverlayUpdate(noAv, {}, 'avatar.svg', null).overlay).toEqual({})

    const nextMd = tmFile({title: 'Updated Title', version: '9.9.9'}, 'Updated body\n')
    const tm = pathToOverlayUpdate(cur, {'profile:field:summary': {deleted: false, kind: 'profile-field', hasValue: true, value: 'old draft summary'}}, 'TEAMMATE.md', nextMd, 'profile edit')
    expect(tm.draftTmSlug).toBe('sec-reviewer')
    expect(tm.overlay['profile:field:title']).toEqual({deleted: false, kind: 'profile-field', hasValue: true, value: 'Updated Title', reason: 'profile edit'})
    expect(tm.overlay['profile:body']).toEqual({deleted: false, kind: 'profile-body', body: 'Updated body\n', reason: 'profile edit'})
    expect(Object.hasOwn(tm.overlay, 'profile:field:summary')).toBe(false)
    expect(Object.hasOwn(tm.overlay, 'profile:field:version')).toBe(false)
    const appliedTm = applyOverlay(cur, tm.overlay)
    expect(parseTeammateMd(treeText(appliedTm, 'TEAMMATE.md') ?? '').front.version).toBe('1.2.3')
    expect(parseTeammateMd(treeText(appliedTm, 'TEAMMATE.md') ?? '').front.title).toBe('Updated Title')

    const noModelRaw = '---\nname: sec-reviewer\ntitle: Security Reviewer\nsummary: S\nversion: 1.2.3\n---\nResume body\nLine two\n'
    const removedModel = pathToOverlayUpdate(cur, {}, 'TEAMMATE.md', noModelRaw)
    expect(removedModel.overlay['profile:field:model']).toMatchObject({kind: 'profile-field', hasValue: false, value: null})
    expect(removedModel.overlay['profile:field:reasoningEffort']).toMatchObject({kind: 'profile-field', hasValue: false, value: null})
    expect(profileFieldValue(applyOverlay(cur, removedModel.overlay), 'model')).toBeNull()

    const bodyOnly = pathToOverlayUpdate(cur, {}, 'TEAMMATE.md', tmFile({}, 'Only body changed\n'))
    expect(bodyOnly.touchedKeys).toEqual(['profile:body'])

    const revertedTm = pathToOverlayUpdate(cur, tm.overlay, 'TEAMMATE.md', dec(cur['TEAMMATE.md']))
    expect(revertedTm.overlay).toEqual({})

    const immutableErr = expectStoreError(() => pathToOverlayUpdate(cur, {}, 'TEAMMATE.md', tmFile({name: 'other-slug'})), 'tm/invalid-spec')
    expect(immutableErr.message).toBe('name is immutable')
    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'TEAMMATE.md', null), 'tm/invalid-request')
    expectStoreError(() => pathToOverlayUpdate(cur, {}, 'TEAMMATE.md', 'no front matter'), 'tm/invalid-spec')
    expectStoreError(() => pathToOverlayUpdate({}, {}, 'TEAMMATE.md', tmFile()), 'tm/invalid-spec')

    const starter = starterTree()
    const createTm = pathToOverlayUpdate(starter, {}, 'TEAMMATE.md', tmFile({name: 'my-new-agent', title: 'My Agent', version: '3.0.0'}, 'Created body\n'))
    expect(createTm.draftTmSlug).toBe('my-new-agent')
    expect(Object.hasOwn(createTm.overlay, 'profile:field:name')).toBe(false)
    const appliedStarter = applyOverlay(starter, createTm.overlay)
    expect(parseTeammateMd(treeText(appliedStarter, 'TEAMMATE.md') ?? '').front.name).toBe(STARTER_NAME)
    expect(parseTeammateMd(treeText(appliedStarter, 'TEAMMATE.md') ?? '').front.version).toBe(INITIAL_VERSION)
  })

  test('pathToOverlayUpdate preserves unrelated overlay keys on other path writes', () => {
    const cur = baseTree()
    const overlay: Record<string, UnitTarget> = {'prompt:review': {deleted: false, kind: 'prompt', order: 20, text: 'Existing draft review', reason: 'earlier'}}
    const res = pathToOverlayUpdate(cur, overlay, 'context/new-ctx.md', 'new ctx')
    expect(res.overlay['prompt:review']).toEqual(overlay['prompt:review'])
    expect(res.touchedKeys).toEqual(['context:new-ctx'])
  })

  test('pathToOverlayUpdate rejects unsafe and disallowed paths with StoreError', () => {
    const cur = baseTree()
    const badPaths = [
      '',
      '../escape.md',
      '/TEAMMATE.md',
      'prompts/../x.md',
      'prompts/.hidden.md',
      '.hidden',
      'prompts//x.md',
      'prompts\\x.md',
      'C:/prompts/x.md',
      'foo/bar.md',
      'resources/data.txt',
      'skills/Bad_Name/a.md',
      'prompts/bad name.md',
      'package.json',
      'prompts/a\u0000b.md',
      'prompts/sub/dir.md',
      'context/sub/dir.md',
    ]
    for (const p of badPaths) expectStoreError(() => pathToOverlayUpdate(cur, {}, p, 'x'), 'tm/invalid-request')
  })

  test('pathToOverlayUpdate works for resources and permissions when files absent initially', () => {
    const minimal = starterTree()
    const r = pathToOverlayUpdate(minimal, {}, 'resources.yaml', serializeResourcesYaml([resOwasp]))
    expect(r.overlay['resource:owasp']).toMatchObject({kind: 'resource', entry: resOwasp})
    const p = pathToOverlayUpdate(minimal, {}, 'permissions.yaml', serializePermissionsYaml({allow: ['read'], deny: []}))
    expect(p.overlay['permission:allow:read']).toMatchObject({enabled: true})
  })
})
