import {CHANGE_KIND_ORDER} from '../shared/constants'
import type {BaseChangeItem, ChangeItemDto, ChangeKind, ChangeSummaryEntry, DraftMeta, OrderChange, ProfileFieldDto, ResourceEntry, ResourceFieldRow, TextDiffDto, UnitTarget} from '../shared/types'
import {computeTextDiff} from './diff'
import type {CapabilityTree} from './fsTree'
import {bumpMinor} from './paths'
import {parseSkillMd, promptTitle} from './spec'
import {
  applyOverlay,
  avatarUnitText,
  canonicalEqual,
  contextUnitText,
  extractUnit,
  findPromptPath,
  parseUnitKey,
  permissionUnitMembership,
  profileBodyText,
  profileFieldLabel,
  profileFieldValue,
  promptUnitSlice,
  resourceUnitEntry,
  skillUnitFiles,
  type ParsedUnitKey,
  type ProfileFieldKey,
  type PromptUnitSlice,
  type SkillFileValue,
} from './units'

function compareStrings(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1
}

export function suggestNextVersion(currentVersion: string): string {
  return bumpMinor(currentVersion)
}

function changeKindOf(key: ParsedUnitKey): ChangeKind {
  switch (key.unit) {
    case 'prompt':
      return 'prompt'
    case 'skill':
      return 'skill'
    case 'context':
      return 'context'
    case 'resource':
      return 'resource'
    case 'permission':
      return 'permission'
    case 'profile-field':
    case 'profile-body':
    case 'profile-avatar':
      return 'profile'
  }
}

function presenceOp(hasCur: boolean, hasTgt: boolean): 'add' | 'remove' | 'modify' {
  if (!hasCur && hasTgt) return 'add'
  if (hasCur && !hasTgt) return 'remove'
  return 'modify'
}

function permissionStateText(list: 'allow' | 'deny', value: boolean): string {
  if (list === 'allow') return value ? 'Allowed' : 'Not in allow list'
  return value ? 'Denied' : 'Not denied'
}

function profileValueText(value: string | string[] | null): string | null {
  return value === null ? null : Array.isArray(value) ? value.join('\n') : value
}

function parseSkillSafe(files: Record<string, SkillFileValue> | null, name: string): {description: string; body: string} {
  if (files === null || !Object.hasOwn(files, 'SKILL.md')) return {description: '', body: ''}
  const raw = files['SKILL.md']
  if (typeof raw !== 'string') return {description: '', body: ''}
  try {
    const parsed = parseSkillMd(raw, name)
    return {description: parsed.description, body: parsed.body}
  } catch {
    return {description: '', body: raw}
  }
}

function unitTextFor(tree: CapabilityTree, key: ParsedUnitKey): string | null {
  switch (key.unit) {
    case 'prompt':
      return promptUnitSlice(tree, key.slug)?.text ?? null
    case 'context':
      return contextUnitText(tree, key.slug)
    case 'skill': {
      const files = skillUnitFiles(tree, key.name)
      return files === null ? null : parseSkillSafe(files, key.name).body
    }
    case 'resource': {
      const entry = resourceUnitEntry(tree, key.name)
      return entry === null ? null : JSON.stringify(entry, null, 2)
    }
    case 'permission':
      return permissionStateText(key.list, permissionUnitMembership(tree, key.list, key.tool))
    case 'profile-field':
      return profileValueText(profileFieldValue(tree, key.field))
    case 'profile-body':
      return profileBodyText(tree)
    case 'profile-avatar':
      return avatarUnitText(tree)
  }
}

function subPathFor(key: ParsedUnitKey, baseline: CapabilityTree, targetTree: CapabilityTree): string {
  switch (key.unit) {
    case 'prompt':
      return findPromptPath(targetTree, key.slug) ?? findPromptPath(baseline, key.slug) ?? `prompts/${key.slug}.md`
    case 'context':
      return `context/${key.slug}.md`
    case 'skill':
      return `skills/${key.name}/SKILL.md`
    case 'resource':
      return 'resources.yaml'
    case 'permission':
      return 'permissions.yaml'
    case 'profile-field':
    case 'profile-body':
      return 'TEAMMATE.md'
    case 'profile-avatar':
      return 'avatar.svg'
  }
}

function titleFor(key: ParsedUnitKey, curText: string | null, tgtText: string | null): string {
  switch (key.unit) {
    case 'prompt':
      return promptTitle(curText ?? tgtText ?? '', key.slug)
    case 'context':
      return key.slug
    case 'skill':
    case 'resource':
      return key.name
    case 'permission':
      return `${key.list}: ${key.tool}`
    case 'profile-field':
      return profileFieldLabel(key.field)
    case 'profile-body':
      return 'Resume'
    case 'profile-avatar':
      return 'Avatar'
  }
}

function promptOrderChange(cur: PromptUnitSlice | null, tgt: PromptUnitSlice | null): OrderChange | undefined {
  if (cur === null || tgt === null || cur.order === null || tgt.order === null || cur.order === tgt.order) return
  return {from: cur.order, to: tgt.order}
}

function attachedNotIn(a: Record<string, SkillFileValue> | null, b: Record<string, SkillFileValue> | null): string[] {
  const out: string[] = []
  const keys: string[] = a === null ? [] : Object.keys(a)
  for (const k of keys) {
    if (k !== 'SKILL.md' && (b === null || !Object.hasOwn(b, k))) out.push(k)
  }
  out.sort()
  return out
}

function resourceRows(cur: ResourceEntry | null, tgt: ResourceEntry | null): ResourceFieldRow[] {
  return [
    {label: 'Target', oldText: cur === null ? '' : cur.target, newText: tgt === null ? '' : tgt.target},
    {label: 'Usage', oldText: cur === null ? '' : cur.usage, newText: tgt === null ? '' : tgt.usage},
    {label: 'Mode', oldText: cur === null ? '' : cur.mode, newText: tgt === null ? '' : tgt.mode},
  ]
}

function stringsNotIn(from: string[], against: string[]): string[] {
  const out: string[] = []
  for (const s of from) {
    if (!against.includes(s)) out.push(s)
  }
  return out
}

function profileFieldDtoOf(field: ProfileFieldKey, curVal: string | string[] | null, tgtVal: string | string[] | null): ProfileFieldDto {
  const label = profileFieldLabel(field)
  const oldText = typeof curVal === 'string' ? curVal : ''
  const newText = typeof tgtVal === 'string' ? tgtVal : ''
  if (field === 'tags') {
    const oldTags = Array.isArray(curVal) ? curVal : []
    const newTags = Array.isArray(tgtVal) ? tgtVal : []
    return {
      label,
      fieldType: 'tags',
      textOld: oldTags.join(', '),
      textNew: newTags.join(', '),
      tagsAdded: stringsNotIn(newTags, oldTags),
      tagsRemoved: stringsNotIn(oldTags, newTags),
      selectOld: '',
      selectNew: '',
    }
  }
  if (field === 'hue') {
    return {label, fieldType: 'select', textOld: oldText, textNew: newText, tagsAdded: [], tagsRemoved: [], selectOld: oldText, selectNew: newText}
  }
  return {label, fieldType: 'text', textOld: oldText, textNew: newText, tagsAdded: [], tagsRemoved: [], selectOld: '', selectNew: ''}
}

interface CommonBuild {
  unitKey: string
  subPath: string
  reasonText: string | null
  overlap: boolean
  baseText: string | null
  curText: string | null
  tgtText: string | null
  diff: TextDiffDto
}

function buildItem(parsed: ParsedUnitKey, baseline: CapabilityTree, targetTree: CapabilityTree, c: CommonBuild): ChangeItemDto {
  const base: Omit<BaseChangeItem, 'kind' | 'op'> = {
    changeKey: c.unitKey,
    title: titleFor(parsed, c.curText, c.tgtText),
    subPath: c.subPath,
    ...(c.reasonText !== null ? {reason: c.reasonText} : {}),
    stats: {added: c.diff.added, removed: c.diff.removed},
    overlap: c.overlap,
    baseText: c.baseText,
    currentText: c.curText,
    lines: c.diff.lines,
    targetText: c.tgtText,
  }
  switch (parsed.unit) {
    case 'prompt': {
      const cur = promptUnitSlice(baseline, parsed.slug)
      const tgt = promptUnitSlice(targetTree, parsed.slug)
      const oc = promptOrderChange(cur, tgt)
      return {...base, kind: 'prompt', op: presenceOp(cur !== null, tgt !== null), ...(oc !== undefined ? {orderChange: oc} : {}), blockSlug: parsed.slug, order: tgt?.order ?? null}
    }
    case 'context':
      return {...base, kind: 'context', op: presenceOp(c.curText !== null, c.tgtText !== null), blockSlug: parsed.slug, order: null}
    case 'skill': {
      const curFiles = skillUnitFiles(baseline, parsed.name)
      const tgtFiles = skillUnitFiles(targetTree, parsed.name)
      const curInfo = parseSkillSafe(curFiles, parsed.name)
      const tgtInfo = parseSkillSafe(tgtFiles, parsed.name)
      const descDiff = computeTextDiff(curFiles === null ? null : curInfo.description, tgtFiles === null ? null : tgtInfo.description, c.subPath)
      return {
        ...base,
        kind: 'skill',
        op: presenceOp(curFiles !== null, tgtFiles !== null),
        descLines: descDiff.lines,
        attachedAdded: attachedNotIn(tgtFiles, curFiles),
        attachedRemoved: attachedNotIn(curFiles, tgtFiles),
      }
    }
    case 'resource': {
      const curEntry = resourceUnitEntry(baseline, parsed.name)
      const tgtEntry = resourceUnitEntry(targetTree, parsed.name)
      const active = tgtEntry ?? curEntry
      return {
        ...base,
        kind: 'resource',
        op: presenceOp(curEntry !== null, tgtEntry !== null),
        rows: resourceRows(curEntry, tgtEntry),
        resKind: active === null ? 'file' : active.kind,
        bundled: active === null ? false : active.bundled,
      }
    }
    case 'permission': {
      const fromBool = permissionUnitMembership(baseline, parsed.list, parsed.tool)
      const toBool = permissionUnitMembership(targetTree, parsed.list, parsed.tool)
      return {
        ...base,
        kind: 'permission',
        op: presenceOp(fromBool, toBool),
        tool: parsed.tool,
        fromText: permissionStateText(parsed.list, fromBool),
        toText: permissionStateText(parsed.list, toBool),
        toAllowed: parsed.list === 'allow' ? toBool : !toBool,
      }
    }
    case 'profile-field': {
      const curVal = profileFieldValue(baseline, parsed.field)
      const tgtVal = profileFieldValue(targetTree, parsed.field)
      return {...base, kind: 'profile', op: presenceOp(curVal !== null, tgtVal !== null), part: 'field', field: profileFieldDtoOf(parsed.field, curVal, tgtVal)}
    }
    case 'profile-body':
      return {...base, kind: 'profile', op: presenceOp(c.curText !== null, c.tgtText !== null), part: 'body'}
    case 'profile-avatar':
      return {...base, kind: 'profile', op: presenceOp(c.curText !== null, c.tgtText !== null), part: 'avatar', oldSvg: c.curText, newSvg: c.tgtText}
  }
}

export function computeDraftChanges(args: {meta: DraftMeta; overlay: Record<string, UnitTarget>; currentTree: CapabilityTree; baseVersionTree: CapabilityTree; starterTree: CapabilityTree}): {
  items: ChangeItemDto[]
  summary: ChangeSummaryEntry[]
  stats: {itemCount: number; added: number; removed: number; overlapCount: number}
  targetTree: CapabilityTree
} {
  const baseline = args.meta.kind === 'create' ? args.starterTree : args.currentTree
  const targetTree = applyOverlay(baseline, args.overlay)
  const entries: Array<{key: string; parsed: ParsedUnitKey; rank: number}> = []
  for (const key of Object.keys(args.overlay)) {
    const parsed = parseUnitKey(key)
    entries.push({key, parsed, rank: CHANGE_KIND_ORDER.indexOf(changeKindOf(parsed))})
  }
  entries.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : compareStrings(a.key, b.key)))

  const items: ChangeItemDto[] = []
  for (const entry of entries) {
    const {key, parsed} = entry
    if (canonicalEqual(extractUnit(baseline, key), extractUnit(targetTree, key))) continue
    const target = args.overlay[key]
    const reasonText = target.deleted ? null : (target.reason ?? null)
    const subPath = subPathFor(parsed, baseline, targetTree)
    const curText = unitTextFor(baseline, parsed)
    const tgtText = unitTextFor(targetTree, parsed)
    const overlap = args.meta.kind === 'train' && !canonicalEqual(extractUnit(args.baseVersionTree, key), extractUnit(args.currentTree, key))
    const item = buildItem(parsed, baseline, targetTree, {
      unitKey: key,
      subPath,
      reasonText,
      overlap,
      baseText: unitTextFor(args.baseVersionTree, parsed),
      curText,
      tgtText,
      diff: computeTextDiff(curText, tgtText, subPath),
    })
    items.push(item)
  }

  const counts = new Map<ChangeKind, number>()
  let added = 0
  let removed = 0
  let overlapCount = 0
  for (const item of items) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
    added += item.stats.added
    removed += item.stats.removed
    if (item.overlap) overlapCount += 1
  }
  const summary: ChangeSummaryEntry[] = []
  for (const kind of CHANGE_KIND_ORDER) {
    const count = counts.get(kind) ?? 0
    if (count > 0) summary.push({kind, count})
  }
  return {items, summary, stats: {itemCount: items.length, added, removed, overlapCount}, targetTree}
}
