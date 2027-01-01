import type {BaseChangeItem, ChangeItemDto, DiffRow, ProfileFieldDto, ResourceFieldRow} from '../../src/shared/types'

type Op = ChangeItemDto['op']
type ResKind = Extract<ChangeItemDto, {kind: 'resource'}>['resKind']

export const SAMPLE_SVG_A = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#69ab97"/></svg>'
export const SAMPLE_SVG_B = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="2" y="2" width="12" height="12" fill="#ca8c66"/></svg>'

export const SAMPLE_DIFF_LINES: DiffRow[] = [
  {kind: 'ctx', on: 1, nn: 1, text: 'shared context line'},
  {kind: 'del', on: 2, nn: null, text: 'legacy phrase removed'},
  {kind: 'add', on: null, nn: 2, text: 'fresh phrase added'},
  {kind: 'pair', on: 3, nn: 3, text: 'new pair line', oldText: 'old pair line', newText: 'new pair line'},
  {kind: 'gap', count: 3, lines: [{kind: 'ctx', on: 4, nn: 4, text: 'gap inner context'}]},
]

export const DESC_DIFF_LINES: DiffRow[] = [
  {kind: 'ctx', on: 1, nn: 1, text: 'Skill summary'},
  {kind: 'pair', on: 2, nn: 2, text: 'Precise review skill', oldText: 'Broad review skill', newText: 'Precise review skill'},
]

export interface BaseFixtureOverrides {
  changeKey?: string
  op?: Op
  title?: string
  subPath?: string | null
  reason?: string
  orderChange?: {from: number; to: number}
  overlap?: boolean
  baseText?: string | null
  currentText?: string | null
  targetText?: string | null
  lines?: DiffRow[]
}

let seq = 0

function baseFields(kind: ChangeItemDto['kind'], over: BaseFixtureOverrides): Omit<BaseChangeItem, 'kind'> & {kind: ChangeItemDto['kind']} {
  seq += 1
  const key = over.changeKey ?? `${kind}-${seq}`
  return {
    changeKey: key,
    kind,
    op: over.op ?? 'modify',
    title: over.title ?? `Title ${key}`,
    subPath: over.subPath === undefined ? `units/${key}.md` : over.subPath,
    ...(over.reason !== undefined ? {reason: over.reason} : {}),
    ...(over.orderChange !== undefined ? {orderChange: over.orderChange} : {}),
    stats: {added: 4, removed: 2},
    overlap: over.overlap ?? false,
    baseText: over.baseText === undefined ? 'base snapshot text' : over.baseText,
    currentText: over.currentText === undefined ? 'current active text' : over.currentText,
    ...(Object.hasOwn(over, 'targetText') ? {targetText: over.targetText} : {targetText: 'draft target text'}),
    lines: over.lines ?? SAMPLE_DIFF_LINES,
  }
}

export function promptFixture(over: BaseFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'prompt'}> {
  return {...baseFields('prompt', over), kind: 'prompt', blockSlug: 'delivery', order: 2}
}

export function contextFixture(over: BaseFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'context'}> {
  return {...baseFields('context', over), kind: 'context', blockSlug: 'repo-rules', order: null}
}

export interface SkillFixtureOverrides extends BaseFixtureOverrides {
  attachedAdded?: string[]
  attachedRemoved?: string[]
  descLines?: DiffRow[]
}

export function skillFixture(over: SkillFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'skill'}> {
  return {
    ...baseFields('skill', over),
    kind: 'skill',
    descLines: over.descLines ?? DESC_DIFF_LINES,
    attachedAdded: over.attachedAdded ?? ['scripts/check.ts', 'references/rules.md'],
    attachedRemoved: over.attachedRemoved ?? ['scripts/legacy.ts'],
  }
}

export interface ResourceFixtureOverrides extends BaseFixtureOverrides {
  rows?: ResourceFieldRow[]
  resKind?: ResKind
  bundled?: boolean
}

export function resourceFixture(over: ResourceFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'resource'}> {
  return {
    ...baseFields('resource', over),
    kind: 'resource',
    rows: over.rows ?? [
      {label: 'Target', oldText: 'docs/old.md', newText: 'docs/new.md'},
      {label: 'Usage', oldText: 'style guide', newText: 'style and API guide'},
      {label: 'Mode', oldText: 'on-demand', newText: 'on-demand'},
    ],
    resKind: over.resKind ?? 'file',
    bundled: over.bundled ?? true,
  }
}

export interface PermissionFixtureOverrides extends BaseFixtureOverrides {
  tool?: string
  fromText?: string
  toText?: string
  toAllowed?: boolean
}

export function permissionFixture(over: PermissionFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'permission'}> {
  return {...baseFields('permission', over), kind: 'permission', tool: over.tool ?? 'run_code', fromText: over.fromText ?? 'allow', toText: over.toText ?? 'deny', toAllowed: over.toAllowed ?? false}
}

export function profileFieldDto(fieldType: ProfileFieldDto['fieldType']): ProfileFieldDto {
  if (fieldType === 'tags') {
    return {label: 'Tags', fieldType: 'tags', textOld: 'alpha, legacy', textNew: 'alpha, beta', tagsAdded: ['beta', 'gamma'], tagsRemoved: ['legacy'], selectOld: '', selectNew: ''}
  }
  if (fieldType === 'select') {
    return {label: 'Mineral hue', fieldType: 'select', textOld: 'mist', textNew: 'celadon', tagsAdded: [], tagsRemoved: [], selectOld: 'mist', selectNew: 'celadon'}
  }
  return {label: 'Display name', fieldType: 'text', textOld: 'Old reviewer', textNew: 'Sharp reviewer', tagsAdded: [], tagsRemoved: [], selectOld: '', selectNew: ''}
}

export function profileFieldFixture(fieldType: ProfileFieldDto['fieldType'], over: BaseFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'profile'; part: 'field'}> {
  return {...baseFields('profile', over), kind: 'profile', part: 'field', field: profileFieldDto(fieldType)}
}

export function profileBodyFixture(over: BaseFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'profile'; part: 'body'}> {
  return {...baseFields('profile', over), kind: 'profile', part: 'body'}
}

export function profileAvatarFixture(oldSvg: string | null, newSvg: string | null, over: BaseFixtureOverrides = {}): Extract<ChangeItemDto, {kind: 'profile'; part: 'avatar'}> {
  return {...baseFields('profile', over), kind: 'profile', part: 'avatar', oldSvg, newSvg}
}

export function allVariantItems(): ChangeItemDto[] {
  return [
    promptFixture({changeKey: 'k-prompt', op: 'modify', orderChange: {from: 1, to: 4}, reason: 'Tighten structure'}),
    promptFixture({changeKey: 'k-prompt-add', op: 'add', subPath: null}),
    promptFixture({changeKey: 'k-prompt-del', op: 'remove', orderChange: {from: 3, to: 1}, reason: 'Obsolete block'}),
    contextFixture({changeKey: 'k-context', op: 'modify'}),
    contextFixture({changeKey: 'k-context-add', op: 'add', subPath: 'context/rules.md'}),
    skillFixture({changeKey: 'k-skill', overlap: true, reason: 'Add log masking'}),
    skillFixture({changeKey: 'k-skill-add', op: 'add', attachedAdded: [], attachedRemoved: []}),
    resourceFixture({changeKey: 'k-res-file', resKind: 'file', bundled: true}),
    resourceFixture({changeKey: 'k-res-dir', resKind: 'dir', bundled: false}),
    resourceFixture({changeKey: 'k-res-url', resKind: 'url', bundled: false, overlap: true, baseText: null, currentText: null, targetText: undefined}),
    permissionFixture({changeKey: 'k-perm-deny', fromText: 'allow', toText: 'deny', toAllowed: false}),
    permissionFixture({changeKey: 'k-perm-allow', fromText: 'deny', toText: 'allow', toAllowed: true}),
    profileFieldFixture('text', {changeKey: 'k-pf-text'}),
    profileFieldFixture('tags', {changeKey: 'k-pf-tags'}),
    profileFieldFixture('select', {changeKey: 'k-pf-select'}),
    profileBodyFixture({changeKey: 'k-pb-plain'}),
    profileBodyFixture({changeKey: 'k-pb-overlap', overlap: true, baseText: 'overlap base resume', currentText: 'overlap current resume'}),
    profileAvatarFixture(SAMPLE_SVG_A, SAMPLE_SVG_B, {changeKey: 'k-av-both'}),
    profileAvatarFixture(null, SAMPLE_SVG_B, {changeKey: 'k-av-new', op: 'add'}),
    profileAvatarFixture(SAMPLE_SVG_A, null, {changeKey: 'k-av-del', op: 'remove'}),
    profileAvatarFixture(null, null, {changeKey: 'k-av-none'}),
  ]
}
