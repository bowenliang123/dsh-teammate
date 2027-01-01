import assert from 'node:assert/strict'
import {describe, expect, test} from 'vitest'
import {computeDraftChanges, suggestNextVersion} from '../../src/host/changes'
import {computeFileDiffs, computeTextDiff} from '../../src/host/diff'
import {StoreError} from '../../src/host/errors'
import {hashTree, type CapabilityTree} from '../../src/host/fsTree'
import {parseTeammateMd, serializePermissionsYaml, serializeResourcesYaml, serializeTeammateMd} from '../../src/host/spec'
import {applyOverlay, starterTree} from '../../src/host/units'
import {CHANGE_KIND_ORDER} from '../../src/shared/constants'
import type {ChangeItemDto, DraftMeta, ResourceEntry, TeammateFrontMatter, UnitTarget} from '../../src/shared/types'

const encoder = new TextEncoder()
const enc = (s: string): Uint8Array => encoder.encode(s)

const resA: ResourceEntry = {name: 'alpha-res', kind: 'url', target: 'https://example.com/a', usage: 'Alpha usage', mode: 'on-demand', bundled: false}
const resRemove: ResourceEntry = {name: 'remove-res', kind: 'dir', target: 'resources/r', usage: 'Remove me', mode: 'preload', bundled: true}

const makeMeta = (kind: 'train' | 'create' = 'train', over: Partial<DraftMeta> = {}): DraftMeta => ({
  id: 'draft-1',
  kind,
  tmSlug: kind === 'train' ? 'sec-reviewer' : 'new-teammate',
  title: 'Draft title',
  sourceSessionId: null,
  sourceSessionTitle: null,
  baseVersion: kind === 'train' ? '1.2.3' : null,
  createdAt: 100,
  updatedAt: 200,
  ...over,
})

const tmRaw = (over: Partial<TeammateFrontMatter> = {}, body = 'Body v1\nLine 2\n'): string =>
  serializeTeammateMd({name: 'sec-reviewer', title: 'Sec Reviewer', summary: 'Summary v1', version: '1.2.3', hue: 'mist', tags: ['a'], model: 'm1', ...over}, body)

const skillRaw = (desc: string, body: string, name = 'pdf'): string => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}`

const v1Tree = (): CapabilityTree => ({
  'TEAMMATE.md': enc(tmRaw()),
  'prompts/10-alpha.md': enc('# Alpha\nAlpha base text\n'),
  'prompts/20-beta.md': enc('# Beta\nBeta base text\n'),
  'context/old-ctx.md': enc('Old context line\n'),
  'skills/pdf/SKILL.md': enc(skillRaw('Read PDFs', '# PDF body\nBody PDF v1\n')),
  'skills/pdf/keep.txt': enc('keep unchanged\n'),
  'skills/pdf/remove.txt': enc('remove me\n'),
  'resources.yaml': enc(serializeResourcesYaml([resA, resRemove])),
  'permissions.yaml': enc(serializePermissionsYaml({allow: ['read'], deny: ['bash']})),
  'avatar.svg': enc('<svg>v1</svg>\n'),
})

const runCompute = (over: {meta?: DraftMeta; overlay?: Record<string, UnitTarget>; currentTree?: CapabilityTree; baseVersionTree?: CapabilityTree; starter?: CapabilityTree}) => {
  const currentTree = over.currentTree ?? v1Tree()
  return computeDraftChanges({
    meta: over.meta ?? makeMeta('train'),
    overlay: over.overlay ?? {},
    currentTree,
    baseVersionTree: over.baseVersionTree ?? currentTree,
    starterTree: over.starter ?? starterTree(),
  })
}

const findItem = (items: ChangeItemDto[], key: string): ChangeItemDto => {
  const found = items.find(i => i.changeKey === key)
  assert.ok(found, `Missing change item ${key}`)
  return found
}

describe('computeDraftChanges baseline and skip-equal behavior', () => {
  test('empty overlay yields empty summary and zero stats with computed targetTree', () => {
    const cur = v1Tree()
    const out = runCompute({overlay: {}})
    expect(out.items).toEqual([])
    expect(out.summary).toEqual([])
    expect(out.stats).toEqual({itemCount: 0, added: 0, removed: 0, overlapCount: 0})
    expect(hashTree(out.targetTree)).toBe(hashTree(applyOverlay(cur, {})))
  })

  test('skips overlay entries equal to current baseline across every unit family', () => {
    const overlay: Record<string, UnitTarget> = {
      'context:old-ctx': {deleted: false, kind: 'context', text: 'Old context line\n'},
      'prompt:alpha': {deleted: false, kind: 'prompt', order: 10, text: '# Alpha\nAlpha base text\n'},
      'permission:allow:absent-tool': {deleted: false, kind: 'permission', tool: 'absent-tool', enabled: false},
      'resource:never-existed': {deleted: true},
      'skill:absent-skill': {deleted: true},
      'profile:field:model': {deleted: false, kind: 'profile-field', hasValue: true, value: 'm1'},
      'profile:body': {deleted: false, kind: 'profile-body', body: 'Body v1\nLine 2\n'},
      'profile:avatar': {deleted: false, kind: 'profile-avatar', svg: '<svg>v1</svg>\n'},
    }
    const allEqual = runCompute({overlay})
    expect(allEqual.items).toEqual([])
    expect(allEqual.summary).toEqual([])
    expect(allEqual.stats).toEqual({itemCount: 0, added: 0, removed: 0, overlapCount: 0})

    const mixed = runCompute({overlay: {...overlay, 'context:added': {deleted: false, kind: 'context', text: 'New context\n'}}})
    expect(mixed.items.map(i => i.changeKey)).toEqual(['context:added'])
  })
})

describe('computeDraftChanges prompt and context items', () => {
  test('prompt add, modify with orderChange, pure reorder, remove, and unprefixed baseline order', () => {
    const overlay: Record<string, UnitTarget> = {
      'prompt:gamma': {deleted: false, kind: 'prompt', order: 30, text: '# Gamma\nNew block\n', reason: 'add gamma'},
      'prompt:beta': {deleted: false, kind: 'prompt', order: 5, text: '# Beta\nChanged beta body\n'},
      'prompt:alpha': {deleted: true},
    }
    const out = runCompute({overlay})
    const keys = out.items.map(i => i.changeKey)
    expect(keys).toEqual(['prompt:alpha', 'prompt:beta', 'prompt:gamma'])

    const alpha = findItem(out.items, 'prompt:alpha')
    expect(alpha.kind).toBe('prompt')
    if (alpha.kind !== 'prompt') throw new Error('narrow')
    expect(alpha.op).toBe('remove')
    expect(alpha.blockSlug).toBe('alpha')
    expect(alpha.order).toBeNull()
    expect(alpha.orderChange).toBeUndefined()
    expect(alpha.subPath).toBe('prompts/10-alpha.md')
    expect(alpha.currentText).toBe('# Alpha\nAlpha base text\n')
    expect(alpha.targetText).toBeNull()
    expect(alpha.baseText).toBe('# Alpha\nAlpha base text\n')
    expect(alpha.reason).toBeUndefined()

    const beta = findItem(out.items, 'prompt:beta')
    if (beta.kind !== 'prompt') throw new Error('narrow')
    expect(beta.op).toBe('modify')
    expect(beta.order).toBe(10)
    expect(beta.orderChange).toEqual({from: 20, to: 10})
    expect(beta.subPath).toBe('prompts/10-beta.md')
    expect(beta.stats.added).toBeGreaterThan(0)

    const gamma = findItem(out.items, 'prompt:gamma')
    if (gamma.kind !== 'prompt') throw new Error('narrow')
    expect(gamma.op).toBe('add')
    expect(gamma.order).toBe(20)
    expect(gamma.subPath).toBe('prompts/20-gamma.md')
    expect(gamma.orderChange).toBeUndefined()
    expect(gamma.reason).toBe('add gamma')
    expect(gamma.currentText).toBeNull()
    expect(gamma.baseText).toBeNull()
    expect(gamma.stats).toEqual({added: 2, removed: 0})

    const pureReorder = runCompute({overlay: {'prompt:beta': {deleted: false, kind: 'prompt', order: 5, text: '# Beta\nBeta base text\n'}}})
    const pr = findItem(pureReorder.items, 'prompt:beta')
    expect(pr.stats).toEqual({added: 0, removed: 0})
    expect(pr.orderChange).toEqual({from: 20, to: 10})

    const unprefixedCur: CapabilityTree = {...v1Tree(), 'prompts/plain.md': enc('Plain text\n')}
    const plainOut = runCompute({currentTree: unprefixedCur, overlay: {'prompt:plain': {deleted: false, kind: 'prompt', order: 40, text: 'Plain updated\n'}}})
    const plainItem = findItem(plainOut.items, 'prompt:plain')
    expect(plainItem.orderChange).toBeUndefined()
  })

  test('context add, modify, and remove carry blockSlug and null order', () => {
    const out = runCompute({overlay: {'context:old-ctx': {deleted: false, kind: 'context', text: 'Updated context\n'}, 'context:new-ctx': {deleted: false, kind: 'context', text: 'New ctx\n'}}})
    const oldItem = findItem(out.items, 'context:old-ctx')
    if (oldItem.kind !== 'context') throw new Error('narrow')
    expect(oldItem.op).toBe('modify')
    expect(oldItem.blockSlug).toBe('old-ctx')
    expect(oldItem.order).toBeNull()
    expect(oldItem.subPath).toBe('context/old-ctx.md')
    expect(oldItem.currentText).toBe('Old context line\n')
    expect(oldItem.targetText).toBe('Updated context\n')

    const added = findItem(out.items, 'context:new-ctx')
    expect(added.op).toBe('add')

    const removed = runCompute({overlay: {'context:old-ctx': {deleted: true}}})
    expect(findItem(removed.items, 'context:old-ctx').op).toBe('remove')
  })
})

describe('computeDraftChanges skill, resource, permission items', () => {
  test('skill modify emits descLines, body lines, and attached add/remove lists', () => {
    const out = runCompute({
      overlay: {
        'skill:pdf': {
          deleted: false,
          kind: 'skill',
          files: {'SKILL.md': skillRaw('Read PDFs and OCR', '# PDF body\nBody PDF v2\n'), 'keep.txt': 'keep unchanged\n', 'refs/new.md': 'new attached'},
          reason: 'skill update',
        },
      },
    })
    const item = findItem(out.items, 'skill:pdf')
    if (item.kind !== 'skill') throw new Error('narrow')
    expect(item.op).toBe('modify')
    expect(item.title).toBe('pdf')
    expect(item.subPath).toBe('skills/pdf/SKILL.md')
    expect(item.reason).toBe('skill update')
    expect(item.descLines).toEqual(computeTextDiff('Read PDFs', 'Read PDFs and OCR', 'skills/pdf/SKILL.md').lines)
    expect(item.currentText).toContain('Body PDF v1')
    expect(item.targetText).toContain('Body PDF v2')
    expect(item.lines).toEqual(computeTextDiff(item.currentText, item.targetText ?? null, item.subPath ?? '').lines)
    expect(item.attachedAdded).toEqual(['refs/new.md'])
    expect(item.attachedRemoved).toEqual(['remove.txt'])
  })

  test('skill add and remove compute op and attached file lists', () => {
    const cur = v1Tree()
    const out = runCompute({
      currentTree: cur,
      overlay: {'skill:pdf': {deleted: true}, 'skill:fresh': {deleted: false, kind: 'skill', files: {'SKILL.md': skillRaw('Fresh desc', 'Fresh body\n', 'fresh'), 'z.md': 'z', 'a.md': 'a'}}},
    })
    const removed = findItem(out.items, 'skill:pdf')
    if (removed.kind !== 'skill') throw new Error('narrow')
    expect(removed.op).toBe('remove')
    expect(removed.targetText).toBeNull()
    expect(removed.currentText).not.toBeNull()
    expect(removed.attachedAdded).toEqual([])
    expect(removed.attachedRemoved).toEqual(['keep.txt', 'remove.txt'])

    const added = findItem(out.items, 'skill:fresh')
    if (added.kind !== 'skill') throw new Error('narrow')
    expect(added.op).toBe('add')
    expect(added.currentText).toBeNull()
    expect(added.baseText).toBeNull()
    expect(added.attachedAdded).toEqual(['a.md', 'z.md'])
    expect(added.attachedRemoved).toEqual([])
  })

  test('skill slice fallbacks handle missing, binary, and malformed SKILL.md without throwing', () => {
    const b64 = Buffer.from([0xff, 0xfe]).toString('base64')
    const out = runCompute({
      overlay: {
        'skill:bin-skill': {deleted: false, kind: 'skill', files: {'SKILL.md': {base64: b64}, 'extra.txt': 'x'}},
        'skill:no-md': {deleted: false, kind: 'skill', files: {'only.txt': 'hello'}},
        'skill:bad-md': {deleted: false, kind: 'skill', files: {'SKILL.md': 'not front matter body', 'b.txt': 'b'}},
      },
    })
    expect(out.items).toHaveLength(3)
    const binItem = findItem(out.items, 'skill:bin-skill')
    if (binItem.kind !== 'skill') throw new Error('narrow')
    expect(binItem.descLines).toEqual(computeTextDiff(null, null, 'skills/bin-skill/SKILL.md').lines)

    const badItem = findItem(out.items, 'skill:bad-md')
    if (badItem.kind !== 'skill') throw new Error('narrow')
    expect(badItem.targetText).toBe('not front matter body')
    expect(badItem.attachedAdded).toEqual(['b.txt'])
  })

  test('resource items provide rows, resKind, bundled, and JSON text lines for add/modify/remove', () => {
    const modRes: ResourceEntry = {...resA, target: 'https://example.com/changed', usage: 'New usage', mode: 'preload'}
    const out = runCompute({
      overlay: {
        'resource:alpha-res': {deleted: false, kind: 'resource', entry: modRes, reason: 'res mod'},
        'resource:remove-res': {deleted: true},
        'resource:added-res': {deleted: false, kind: 'resource', entry: {...resA, name: 'added-res', kind: 'dir'}},
      },
    })
    const mod = findItem(out.items, 'resource:alpha-res')
    if (mod.kind !== 'resource') throw new Error('narrow')
    expect(mod.op).toBe('modify')
    expect(mod.resKind).toBe('url')
    expect(mod.bundled).toBe(false)
    expect(mod.rows.map(r => r.label)).toEqual(['Target', 'Usage', 'Mode'])
    expect(mod.rows[0]).toEqual({label: 'Target', oldText: resA.target, newText: modRes.target})
    expect(mod.rows[1]).toEqual({label: 'Usage', oldText: resA.usage, newText: modRes.usage})
    expect(mod.rows[2]).toEqual({label: 'Mode', oldText: 'on-demand', newText: 'preload'})
    expect(mod.subPath).toBe('resources.yaml')
    expect(mod.currentText).not.toBeNull()
    expect(mod.targetText).not.toBeNull()

    const rem = findItem(out.items, 'resource:remove-res')
    if (rem.kind !== 'resource') throw new Error('narrow')
    expect(rem.op).toBe('remove')
    expect(rem.resKind).toBe('dir')
    expect(rem.bundled).toBe(true)
    expect(rem.targetText).toBeNull()
    expect(rem.rows[0].newText).toBe('')

    const add = findItem(out.items, 'resource:added-res')
    if (add.kind !== 'resource') throw new Error('narrow')
    expect(add.op).toBe('add')
    expect(add.currentText).toBeNull()
    expect(add.rows[0].oldText).toBe('')
  })

  test('permission items cover allow/deny from/to labels, toAllowed, and op transitions', () => {
    const out = runCompute({
      overlay: {
        'permission:allow:web_fetch': {deleted: false, kind: 'permission', tool: 'web_fetch', enabled: true, reason: 'allow web'},
        'permission:allow:read': {deleted: false, kind: 'permission', tool: 'read', enabled: false},
        'permission:deny:bash': {deleted: false, kind: 'permission', tool: 'bash', enabled: false},
        'permission:deny:write': {deleted: false, kind: 'permission', tool: 'write', enabled: true},
      },
    })
    expect(out.items.map(i => i.kind)).toEqual(['permission', 'permission', 'permission', 'permission'])
    const allowAdd = findItem(out.items, 'permission:allow:web_fetch')
    if (allowAdd.kind !== 'permission') throw new Error('narrow')
    expect(allowAdd.op).toBe('add')
    expect(allowAdd.tool).toBe('web_fetch')
    expect(allowAdd.fromText).toBe('Not in allow list')
    expect(allowAdd.toText).toBe('Allowed')
    expect(allowAdd.toAllowed).toBe(true)
    expect(allowAdd.reason).toBe('allow web')
    expect(allowAdd.subPath).toBe('permissions.yaml')

    const allowRem = findItem(out.items, 'permission:allow:read')
    if (allowRem.kind !== 'permission') throw new Error('narrow')
    expect(allowRem.op).toBe('remove')
    expect(allowRem.fromText).toBe('Allowed')
    expect(allowRem.toText).toBe('Not in allow list')
    expect(allowRem.toAllowed).toBe(false)

    const denyRem = findItem(out.items, 'permission:deny:bash')
    if (denyRem.kind !== 'permission') throw new Error('narrow')
    expect(denyRem.op).toBe('remove')
    expect(denyRem.fromText).toBe('Denied')
    expect(denyRem.toText).toBe('Not denied')
    expect(denyRem.toAllowed).toBe(true)

    const denyAdd = findItem(out.items, 'permission:deny:write')
    if (denyAdd.kind !== 'permission') throw new Error('narrow')
    expect(denyAdd.op).toBe('add')
    expect(denyAdd.fromText).toBe('Not denied')
    expect(denyAdd.toText).toBe('Denied')
    expect(denyAdd.toAllowed).toBe(false)
  })
})

describe('computeDraftChanges profile items', () => {
  test('profile-field text, tags, select variants and add/remove/modify ops', () => {
    const curNoModel = v1Tree()
    curNoModel['TEAMMATE.md'] = enc('---\nname: sec-reviewer\ntitle: Sec Reviewer\nsummary: Summary v1\nversion: 1.2.3\nhue: mist\ntags: [a]\n---\nBody v1\nLine 2\n')
    const out = runCompute({
      currentTree: curNoModel,
      overlay: {
        'profile:field:title': {deleted: false, kind: 'profile-field', hasValue: true, value: 'New Title'},
        'profile:field:model': {deleted: false, kind: 'profile-field', hasValue: true, value: 'm2'},
        'profile:field:tags': {deleted: false, kind: 'profile-field', hasValue: true, value: ['b', 'c']},
        'profile:field:hue': {deleted: false, kind: 'profile-field', hasValue: true, value: 'celadon'},
        'profile:field:summary': {deleted: false, kind: 'profile-field', hasValue: true, value: 'New summary'},
        'profile:field:reasoningEffort': {deleted: false, kind: 'profile-field', hasValue: true, value: 'high'},
      },
    })
    expect(out.items).toHaveLength(6)
    for (const item of out.items) {
      expect(item.kind).toBe('profile')
      expect(item.subPath).toBe('TEAMMATE.md')
    }
    const title = findItem(out.items, 'profile:field:title')
    if (title.kind !== 'profile' || title.part !== 'field') throw new Error('narrow')
    expect(title.part).toBe('field')
    expect(title.field.fieldType).toBe('text')
    expect(title.field.label).toBe('Title')
    expect(title.field.textOld).toBe('Sec Reviewer')
    expect(title.field.textNew).toBe('New Title')
    expect(title.field.selectOld).toBe('')
    expect(title.field.tagsAdded).toEqual([])

    const modelAdd = findItem(out.items, 'profile:field:model')
    if (modelAdd.kind !== 'profile' || modelAdd.part !== 'field') throw new Error('narrow')
    expect(modelAdd.op).toBe('add')
    expect(modelAdd.field.textOld).toBe('')
    expect(modelAdd.field.textNew).toBe('m2')
    expect(modelAdd.currentText).toBeNull()

    const tags = findItem(out.items, 'profile:field:tags')
    if (tags.kind !== 'profile' || tags.part !== 'field') throw new Error('narrow')
    expect(tags.field.fieldType).toBe('tags')
    expect(tags.field.tagsAdded).toEqual(['b', 'c'])
    expect(tags.field.tagsRemoved).toEqual(['a'])
    expect(tags.field.selectNew).toBe('')

    const hue = findItem(out.items, 'profile:field:hue')
    if (hue.kind !== 'profile' || hue.part !== 'field') throw new Error('narrow')
    expect(hue.field.fieldType).toBe('select')
    expect(hue.field.selectOld).toBe('mist')
    expect(hue.field.selectNew).toBe('celadon')

    const modelRem = runCompute({overlay: {'profile:field:model': {deleted: false, kind: 'profile-field', hasValue: false, value: null}}})
    const mr = findItem(modelRem.items, 'profile:field:model')
    if (mr.kind !== 'profile' || mr.part !== 'field') throw new Error('narrow')
    expect(mr.op).toBe('remove')
    expect(mr.field.textOld).toBe('m1')
    expect(mr.field.textNew).toBe('')
    expect(mr.targetText).toBeNull()
    expect(parseTeammateMd(Buffer.from(modelRem.targetTree['TEAMMATE.md']).toString('utf8')).front.model).toBeUndefined()
  })

  test('profile body and avatar variants populate part, texts, and avatar previews', () => {
    const out = runCompute({
      overlay: {'profile:body': {deleted: false, kind: 'profile-body', body: 'Brand new body\n'}, 'profile:avatar': {deleted: false, kind: 'profile-avatar', svg: '<svg>v2</svg>'}},
    })
    const body = findItem(out.items, 'profile:body')
    if (body.kind !== 'profile' || body.part !== 'body') throw new Error('narrow')
    expect(body.part).toBe('body')
    expect(body.op).toBe('modify')
    expect(body.currentText).toBe('Body v1\nLine 2\n')
    expect(body.targetText).toBe('Brand new body\n')
    expect(body.lines).toEqual(computeTextDiff('Body v1\nLine 2\n', 'Brand new body\n', 'TEAMMATE.md').lines)

    const av = findItem(out.items, 'profile:avatar')
    if (av.kind !== 'profile' || av.part !== 'avatar') throw new Error('narrow')
    expect(av.part).toBe('avatar')
    expect(av.oldSvg).toBe('<svg>v1</svg>\n')
    expect(av.newSvg).toBe('<svg>v2</svg>')

    const avRemoved = runCompute({overlay: {'profile:avatar': {deleted: true}}})
    const avr = findItem(avRemoved.items, 'profile:avatar')
    if (avr.kind !== 'profile' || avr.part !== 'avatar') throw new Error('narrow')
    expect(avr.op).toBe('remove')
    expect(avr.newSvg).toBeNull()
    expect(avr.targetText).toBeNull()

    const {'avatar.svg': _omitAvatar, ...curNoAv} = v1Tree()
    const avAdded = runCompute({currentTree: curNoAv, overlay: {'profile:avatar': {deleted: false, kind: 'profile-avatar', svg: '<svg>new</svg>'}}})
    const ava = findItem(avAdded.items, 'profile:avatar')
    expect(ava.op).toBe('add')
    if (ava.kind === 'profile' && ava.part === 'avatar') expect(ava.oldSvg).toBeNull()
  })
})

describe('computeDraftChanges overlap, create baseline, ordering, and stats', () => {
  test('parallel partial accept flags overlap per unit against baseVersionTree only', () => {
    const baseVersionTree = v1Tree()
    const currentTree = v1Tree()
    currentTree['prompts/10-alpha.md'] = enc('Alpha accepted by D1\n')
    const overlay: Record<string, UnitTarget> = {
      'prompt:alpha': {deleted: false, kind: 'prompt', order: 10, text: 'Alpha from D2\n'},
      'prompt:beta': {deleted: false, kind: 'prompt', order: 20, text: 'Beta from D2\n'},
      'context:old-ctx': {deleted: false, kind: 'context', text: 'Ctx from D2\n'},
    }
    const curHash = hashTree(currentTree)
    const baseHash = hashTree(baseVersionTree)
    const out = runCompute({overlay, currentTree, baseVersionTree})

    const a = findItem(out.items, 'prompt:alpha')
    expect(a.overlap).toBe(true)
    expect(a.baseText).toBe('# Alpha\nAlpha base text\n')
    expect(a.currentText).toBe('Alpha accepted by D1\n')
    expect(a.targetText).toBe('Alpha from D2\n')
    expect(a.lines).toEqual(computeTextDiff('Alpha accepted by D1\n', 'Alpha from D2\n', a.subPath ?? '').lines)

    expect(findItem(out.items, 'prompt:beta').overlap).toBe(false)
    expect(findItem(out.items, 'context:old-ctx').overlap).toBe(false)
    expect(out.stats.overlapCount).toBe(1)
    expect(hashTree(currentTree)).toBe(curHash)
    expect(hashTree(baseVersionTree)).toBe(baseHash)
  })

  test('kind create uses starterTree baseline for targetTree and currentText and forces overlap false', () => {
    const starter = starterTree()
    const otherCurrent = v1Tree()
    const baseVersionTree = v1Tree()
    const overlay: Record<string, UnitTarget> = {
      'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: '# Custom Identity\n'},
      'context:brand-new': {deleted: false, kind: 'context', text: 'New ctx\n'},
    }
    const out = runCompute({meta: makeMeta('create', {tmSlug: 'brand-new-tm'}), overlay, currentTree: otherCurrent, baseVersionTree, starter})
    expect(out.items.map(i => i.changeKey).sort()).toEqual(['context:brand-new', 'prompt:identity'])
    for (const item of out.items) expect(item.overlap).toBe(false)
    expect(out.stats.overlapCount).toBe(0)
    const idItem = findItem(out.items, 'prompt:identity')
    expect(idItem.currentText).toBe(new TextDecoder().decode(starter['prompts/10-identity.md']))
    expect(idItem.baseText).toBeNull()
    expect(hashTree(out.targetTree)).toBe(hashTree(applyOverlay(starter, overlay)))

    const equalToStarter = runCompute({
      meta: makeMeta('create'),
      overlay: {'prompt:identity': {deleted: false, kind: 'prompt', order: 10, text: Buffer.from(starter['prompts/10-identity.md']).toString('utf8')}},
      currentTree: otherCurrent,
      starter,
    })
    expect(equalToStarter.items).toEqual([])
  })

  test('orders items by CHANGE_KIND_ORDER then unitKey, groups non-zero summary, and sums stats matching computeFileDiffs', () => {
    const cur = v1Tree()
    const overlay: Record<string, UnitTarget> = {
      'profile:body': {deleted: false, kind: 'profile-body', body: 'Body changed\n'},
      'resource:alpha-res': {deleted: false, kind: 'resource', entry: {...resA, usage: 'Changed usage'}},
      'permission:allow:new-tool': {deleted: false, kind: 'permission', tool: 'new-tool', enabled: true},
      'context:old-ctx': {deleted: false, kind: 'context', text: 'Context changed\n'},
      'skill:pdf': {deleted: false, kind: 'skill', files: {'SKILL.md': skillRaw('New desc', 'Body v2\n')}},
    }
    overlay['prompt:beta'] = {deleted: false, kind: 'prompt', order: 20, text: 'Beta changed\n'}
    overlay['prompt:alpha'] = {deleted: false, kind: 'prompt', order: 10, text: 'Alpha changed\n'}

    const out = runCompute({overlay})
    const expectedOrder = ['prompt:alpha', 'prompt:beta', 'skill:pdf', 'context:old-ctx', 'resource:alpha-res', 'permission:allow:new-tool', 'profile:body']
    expect(out.items.map(i => i.changeKey)).toEqual(expectedOrder)

    const summaryKinds = out.summary.map(s => s.kind)
    expect(summaryKinds).toEqual(CHANGE_KIND_ORDER.filter(k => summaryKinds.includes(k)))
    expect(out.summary.find(s => s.kind === 'prompt')?.count).toBe(2)
    expect(out.summary.find(s => s.kind === 'profile')?.count).toBe(1)
    expect(out.summary.reduce((sum, s) => sum + s.count, 0)).toBe(out.items.length)

    let addedSum = 0
    let removedSum = 0
    for (const item of out.items) {
      addedSum += item.stats.added
      removedSum += item.stats.removed
    }
    expect(out.stats).toEqual({itemCount: out.items.length, added: addedSum, removed: removedSum, overlapCount: 0})

    const textOnlyOverlay: Record<string, UnitTarget> = {
      'prompt:alpha': {deleted: false, kind: 'prompt', order: 10, text: '# Alpha\nAlpha line 1 changed\nline 2 new\n'},
      'context:old-ctx': {deleted: true},
      'context:extra': {deleted: false, kind: 'context', text: 'line A\nline B\n'},
    }
    const textOut = runCompute({overlay: textOnlyOverlay})
    const fileDiffs = computeFileDiffs(cur, textOut.targetTree)
    const fileAdded = fileDiffs.reduce((sum, f) => sum + f.added, 0)
    const fileRemoved = fileDiffs.reduce((sum, f) => sum + f.removed, 0)
    expect(textOut.stats.added).toBe(fileAdded)
    expect(textOut.stats.removed).toBe(fileRemoved)
  })
})

describe('suggestNextVersion', () => {
  test('bumps minor version and rejects invalid semver via bumpMinor', () => {
    expect(suggestNextVersion('1.2.3')).toBe('1.3.0')
    expect(suggestNextVersion('0.0.9')).toBe('0.1.0')
    expect(() => suggestNextVersion('not-semver')).toThrow(StoreError)
  })
})
