import {Buffer} from 'node:buffer'
import {INITIAL_VERSION} from '../shared/constants'
import type {PermissionsSpec, ResourceEntry, TeammateFrontMatter, UnitTarget} from '../shared/types'
import {StoreError} from './errors'
import {cloneTree, type CapabilityTree} from './fsTree'
import {isValidSkillName} from './paths'
import {
  formatPromptFile,
  isAllowedPackagePath,
  parseContextFileName,
  parsePermissionsYaml,
  parseResourcesYaml,
  parseTeammateMd,
  promptFileInfo,
  serializePermissionsYaml,
  serializeResourcesYaml,
  serializeTeammateMd,
} from './spec'
import {replaceBody, replaceFrontMatterFields, splitFrontMatter} from './yamlDoc'

export const STARTER_NAME = 'new-teammate'
export const PROFILE_FIELD_KEYS = ['title', 'summary', 'hue', 'tags', 'model', 'reasoningEffort'] as const

export type ProfileFieldKey = (typeof PROFILE_FIELD_KEYS)[number]
export type SkillFileValue = string | {base64: string}

export interface PromptUnitSlice {
  order: number | null
  text: string
}

export type ParsedUnitKey =
  | {unit: 'prompt'; slug: string}
  | {unit: 'context'; slug: string}
  | {unit: 'skill'; name: string}
  | {unit: 'resource'; name: string}
  | {unit: 'permission'; list: 'allow' | 'deny'; tool: string}
  | {unit: 'profile-field'; field: ProfileFieldKey}
  | {unit: 'profile-body'}
  | {unit: 'profile-avatar'}

export interface PathOverlayUpdateResult {
  overlay: Record<string, UnitTarget>
  touchedKeys: string[]
  changedLabels: string[]
  draftTmSlug?: string
}

const SLUG_RE = /^[a-z][a-z0-9-]{0,47}$/
const TOOL_RE = /^[A-Za-z0-9_:-]{1,64}$/
const DRIVE_RE = /^[A-Za-z]:/
const ALLOW_PREFIX = 'permission:allow:'
const DENY_PREFIX = 'permission:deny:'
const PROMPT_PREFIX = 'prompts/'
const TM_PATH = 'TEAMMATE.md'
const AVATAR_PATH = 'avatar.svg'
const RES_PATH = 'resources.yaml'
const PERM_PATH = 'permissions.yaml'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const fatalDecoder = new TextDecoder('utf-8', {fatal: true})

const lf = (s: string): string => s.replace(/\r\n/g, '\n')
const enc = (s: string): Uint8Array => encoder.encode(s)
function compareStrings(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1
}
function bytesOf(tree: CapabilityTree, path: string): Uint8Array | null {
  return Object.hasOwn(tree, path) ? tree[path] : null
}
function textOfFile(tree: CapabilityTree, path: string): string | null {
  const bytes = bytesOf(tree, path)
  return bytes === null ? null : decoder.decode(bytes)
}
function invalidUnitKey(unitKey: string): StoreError {
  return new StoreError('tm/invalid-request', `Invalid unit key: ${unitKey}`)
}
function mismatchError(expected: string, unitKey: string): StoreError {
  return new StoreError('tm/invalid-request', `Expected ${expected} target for unit key ${unitKey}`)
}
function reasonFields(reason: string | undefined): {reason?: string} {
  return reason === undefined ? {} : {reason}
}
export function canonicalEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
export function profileFieldLabel(field: ProfileFieldKey): string {
  switch (field) {
    case 'title':
      return 'Title'
    case 'summary':
      return 'Summary'
    case 'hue':
      return 'Hue'
    case 'tags':
      return 'Tags'
    case 'model':
      return 'Model'
    case 'reasoningEffort':
      return 'Reasoning effort'
  }
}
export function parseUnitKey(unitKey: string): ParsedUnitKey {
  if (unitKey === 'profile:body') return {unit: 'profile-body'}
  if (unitKey === 'profile:avatar') return {unit: 'profile-avatar'}
  if (unitKey.startsWith('prompt:')) {
    const slug = unitKey.slice('prompt:'.length)
    if (!SLUG_RE.test(slug)) throw invalidUnitKey(unitKey)
    return {unit: 'prompt', slug}
  }
  if (unitKey.startsWith('context:')) {
    const slug = unitKey.slice('context:'.length)
    if (!SLUG_RE.test(slug)) throw invalidUnitKey(unitKey)
    return {unit: 'context', slug}
  }
  if (unitKey.startsWith('skill:')) {
    const name = unitKey.slice('skill:'.length)
    if (!isValidSkillName(name)) throw invalidUnitKey(unitKey)
    return {unit: 'skill', name}
  }
  if (unitKey.startsWith('resource:')) {
    const name = unitKey.slice('resource:'.length)
    if (!SLUG_RE.test(name)) throw invalidUnitKey(unitKey)
    return {unit: 'resource', name}
  }
  if (unitKey.startsWith(ALLOW_PREFIX) || unitKey.startsWith(DENY_PREFIX)) {
    const allow = unitKey.startsWith(ALLOW_PREFIX)
    const tool = unitKey.slice(allow ? ALLOW_PREFIX.length : DENY_PREFIX.length)
    if (!TOOL_RE.test(tool)) throw invalidUnitKey(unitKey)
    return {unit: 'permission', list: allow ? 'allow' : 'deny', tool}
  }
  if (unitKey.startsWith('profile:field:')) {
    const found = PROFILE_FIELD_KEYS.find(f => f === unitKey.slice('profile:field:'.length))
    if (found === undefined) throw invalidUnitKey(unitKey)
    return {unit: 'profile-field', field: found}
  }
  throw invalidUnitKey(unitKey)
}
export function unitChangeLabel(unitKey: string): string {
  const parsed = parseUnitKey(unitKey)
  switch (parsed.unit) {
    case 'prompt':
      return `Prompt ${parsed.slug}`
    case 'context':
      return `Context ${parsed.slug}`
    case 'skill':
      return `Skill ${parsed.name}`
    case 'resource':
      return `Resource ${parsed.name}`
    case 'permission':
      return `Permission ${parsed.list} ${parsed.tool}`
    case 'profile-field':
      return `Profile ${profileFieldLabel(parsed.field)}`
    case 'profile-body':
      return 'Profile body'
    case 'profile-avatar':
      return 'Avatar'
  }
}
function promptSlugOfPath(path: string): string | null {
  if (!path.startsWith(PROMPT_PREFIX)) return null
  const base = path.slice(PROMPT_PREFIX.length)
  if (base.includes('/')) return null
  const info = promptFileInfo(base)
  return info !== null ? info.slug : parseContextFileName(base)
}
export function findPromptPath(tree: CapabilityTree, slug: string): string | null {
  for (const path of Object.keys(tree).sort()) {
    if (promptSlugOfPath(path) === slug) return path
  }
  return null
}
export function promptUnitSlice(tree: CapabilityTree, slug: string): PromptUnitSlice | null {
  const path = findPromptPath(tree, slug)
  if (path === null) return null
  const info = promptFileInfo(path.slice(PROMPT_PREFIX.length))
  return {order: info === null ? null : info.order, text: lf(decoder.decode(tree[path]))}
}
export function contextUnitText(tree: CapabilityTree, slug: string): string | null {
  const bytes = bytesOf(tree, `context/${slug}.md`)
  return bytes === null ? null : lf(decoder.decode(bytes))
}
export function skillUnitFiles(tree: CapabilityTree, name: string): Record<string, SkillFileValue> | null {
  const prefix = `skills/${name}/`
  const rels: string[] = []
  for (const path of Object.keys(tree)) {
    if (path.startsWith(prefix) && path.length > prefix.length) rels.push(path.slice(prefix.length))
  }
  if (rels.length === 0) return null
  rels.sort()
  const out: Record<string, SkillFileValue> = {}
  for (const rel of rels) {
    const bytes = tree[`${prefix}${rel}`]
    try {
      out[rel] = lf(fatalDecoder.decode(bytes))
    } catch {
      out[rel] = {base64: Buffer.from(bytes).toString('base64')}
    }
  }
  return out
}
export function resourceUnitEntry(tree: CapabilityTree, name: string): ResourceEntry | null {
  for (const entry of parseResourcesYaml(textOfFile(tree, RES_PATH))) {
    if (entry.name === name) return entry
  }
  return null
}
export function permissionUnitMembership(tree: CapabilityTree, list: 'allow' | 'deny', tool: string): boolean {
  const spec = parsePermissionsYaml(textOfFile(tree, PERM_PATH))
  return (list === 'allow' ? spec.allow : spec.deny).includes(tool)
}
export function profileFieldValue(tree: CapabilityTree, field: ProfileFieldKey): string | string[] | null {
  const raw = textOfFile(tree, TM_PATH)
  if (raw === null) return null
  const front = parseTeammateMd(raw).front
  switch (field) {
    case 'title':
      return front.title
    case 'summary':
      return front.summary
    case 'hue':
      return front.hue
    case 'tags':
      return [...front.tags]
    case 'model':
      return front.model ?? null
    case 'reasoningEffort':
      return front.reasoningEffort ?? null
  }
}
export function profileBodyText(tree: CapabilityTree): string | null {
  const raw = textOfFile(tree, TM_PATH)
  return raw === null ? null : lf(splitFrontMatter(raw).body)
}
export function avatarUnitText(tree: CapabilityTree): string | null {
  const bytes = bytesOf(tree, AVATAR_PATH)
  return bytes === null ? null : lf(decoder.decode(bytes))
}
export function extractUnit(tree: CapabilityTree, unitKey: string): unknown {
  const key = parseUnitKey(unitKey)
  switch (key.unit) {
    case 'prompt':
      return promptUnitSlice(tree, key.slug)
    case 'context':
      return contextUnitText(tree, key.slug)
    case 'skill':
      return skillUnitFiles(tree, key.name)
    case 'resource':
      return resourceUnitEntry(tree, key.name)
    case 'permission':
      return permissionUnitMembership(tree, key.list, key.tool)
    case 'profile-field':
      return profileFieldValue(tree, key.field)
    case 'profile-body':
      return profileBodyText(tree)
    case 'profile-avatar':
      return avatarUnitText(tree)
  }
}
export function starterTree(): CapabilityTree {
  const front: TeammateFrontMatter = {name: STARTER_NAME, title: 'New Teammate', summary: 'A new teammate ready to be trained.', version: INITIAL_VERSION, hue: 'mist', tags: []}
  return {
    [TM_PATH]: enc(serializeTeammateMd(front, 'Describe this teammate background and working principles here.\n')),
    'prompts/10-identity.md': enc('# Identity\nYou are a focused teammate. Follow instructions carefully and communicate clearly.\n'),
  }
}
function omitPaths(tree: CapabilityTree, remove: ReadonlySet<string>): CapabilityTree {
  const out: CapabilityTree = {}
  for (const [path, bytes] of Object.entries(tree)) {
    if (!remove.has(path)) out[path] = new Uint8Array(bytes)
  }
  return out
}
function withFile(tree: CapabilityTree, path: string, bytes: Uint8Array): CapabilityTree {
  const out = cloneTree(tree)
  out[path] = bytes
  return out
}
function removeByPrefix(tree: CapabilityTree, prefix: string): CapabilityTree {
  const out: CapabilityTree = {}
  for (const [path, bytes] of Object.entries(tree)) {
    if (!path.startsWith(prefix)) out[path] = new Uint8Array(bytes)
  }
  return out
}
function removePromptsForSlug(tree: CapabilityTree, slug: string): CapabilityTree {
  const remove = new Set<string>()
  for (const path of Object.keys(tree)) {
    if (promptSlugOfPath(path) === slug) remove.add(path)
  }
  return omitPaths(tree, remove)
}
function maxPromptOrder(tree: CapabilityTree): number {
  let max = 0
  for (const path of Object.keys(tree)) {
    if (!path.startsWith(PROMPT_PREFIX) || path.slice(PROMPT_PREFIX.length).includes('/')) continue
    const info = promptFileInfo(path.slice(PROMPT_PREFIX.length))
    if (info !== null && info.order > max) max = info.order
  }
  return max
}
export function normalizePromptFiles(tree: CapabilityTree): CapabilityTree {
  const items: Array<{path: string; slug: string; order: number}> = []
  const oldPaths = new Set<string>()
  for (const path of Object.keys(tree)) {
    const slug = promptSlugOfPath(path)
    if (slug === null) continue
    const info = promptFileInfo(path.slice(PROMPT_PREFIX.length))
    items.push({path, slug, order: info === null ? Number.MAX_SAFE_INTEGER : info.order})
    oldPaths.add(path)
  }
  items.sort((a, b) => (a.order !== b.order ? a.order - b.order : compareStrings(a.path, b.path)))
  const out: CapabilityTree = {}
  for (const [path, bytes] of Object.entries(tree)) {
    if (!oldPaths.has(path)) out[path] = new Uint8Array(bytes)
  }
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    out[`prompts/${formatPromptFile((i + 1) * 10, item.slug)}`] = new Uint8Array(tree[item.path])
  }
  return out
}
function applyPromptUnit(tree: CapabilityTree, slug: string, order: number | null, text: string): CapabilityTree {
  if (order !== null && (!Number.isInteger(order) || order < 0 || order > 999)) {
    throw new StoreError('tm/invalid-request', `Invalid prompt order for ${slug}`)
  }
  const cleaned = removePromptsForSlug(tree, slug)
  const resolved = order ?? Math.max(10, maxPromptOrder(cleaned) + 10)
  cleaned[`prompts/${formatPromptFile(resolved, slug)}`] = enc(lf(text))
  return cleaned
}
function isValidSkillRelPath(rel: string): boolean {
  if (rel.length === 0 || rel.includes('\\') || rel.includes('\u0000') || rel.startsWith('/') || DRIVE_RE.test(rel)) return false
  for (const seg of rel.split('/')) {
    if (seg.length === 0 || seg.startsWith('.')) return false
  }
  return true
}
function applySkillUnit(tree: CapabilityTree, name: string, files: Record<string, SkillFileValue>): CapabilityTree {
  const prefix = `skills/${name}/`
  const out = removeByPrefix(tree, prefix)
  for (const rel of Object.keys(files).sort()) {
    if (!isValidSkillRelPath(rel)) throw new StoreError('tm/invalid-request', `Invalid skill file path: ${rel}`)
    const value = files[rel]
    out[`${prefix}${rel}`] = typeof value === 'string' ? enc(value) : new Uint8Array(Buffer.from(value.base64, 'base64'))
  }
  return out
}
function applyContextUnit(tree: CapabilityTree, slug: string, text: string): CapabilityTree {
  return withFile(tree, `context/${slug}.md`, enc(lf(text)))
}
function applyResourceUnit(tree: CapabilityTree, name: string, entry: ResourceEntry | null): CapabilityTree {
  const cur = parseResourcesYaml(textOfFile(tree, RES_PATH))
  const nextList: ResourceEntry[] = []
  let replaced = false
  for (const e of cur) {
    if (e.name === name) {
      if (entry !== null) nextList.push(entry)
      replaced = true
    } else {
      nextList.push(e)
    }
  }
  if (entry !== null && !replaced) nextList.push(entry)
  const text = serializeResourcesYaml(nextList)
  parseResourcesYaml(text)
  if (nextList.length === 0 && !Object.hasOwn(tree, RES_PATH)) return cloneTree(tree)
  return withFile(tree, RES_PATH, enc(text))
}
function applyPermissionUnit(tree: CapabilityTree, list: 'allow' | 'deny', tool: string, enabled: boolean): CapabilityTree {
  const cur = parsePermissionsYaml(textOfFile(tree, PERM_PATH))
  const targetList = list === 'allow' ? cur.allow : cur.deny
  const nextTokens: string[] = []
  for (const token of targetList) {
    if (token !== tool) nextTokens.push(token)
  }
  if (enabled) nextTokens.push(tool)
  const nextSpec: PermissionsSpec = {allow: list === 'allow' ? nextTokens : cur.allow, deny: list === 'deny' ? nextTokens : cur.deny}
  const serialized = serializePermissionsYaml(nextSpec)
  if (serialized === '') return omitPaths(tree, new Set([PERM_PATH]))
  return withFile(tree, PERM_PATH, enc(serialized))
}
function applyProfileFieldUnit(tree: CapabilityTree, field: ProfileFieldKey, hasValue: boolean, value: unknown): CapabilityTree {
  const raw = textOfFile(tree, TM_PATH)
  if (raw === null) throw new StoreError('tm/invalid-spec', 'TEAMMATE.md is missing')
  if (hasValue && value === undefined) throw new StoreError('tm/invalid-request', `Profile field ${field} requires a value`)
  const nextRaw = hasValue ? replaceFrontMatterFields(raw, {[field]: value}, []) : replaceFrontMatterFields(raw, {}, [field])
  parseTeammateMd(nextRaw)
  return withFile(tree, TM_PATH, enc(nextRaw))
}
function applyProfileBodyUnit(tree: CapabilityTree, body: string): CapabilityTree {
  const raw = textOfFile(tree, TM_PATH)
  if (raw === null) throw new StoreError('tm/invalid-spec', 'TEAMMATE.md is missing')
  return withFile(tree, TM_PATH, enc(replaceBody(raw, lf(body))))
}
function applyProfileAvatarUnit(tree: CapabilityTree, svg: string | null): CapabilityTree {
  if (svg === null) return omitPaths(tree, new Set([AVATAR_PATH]))
  return withFile(tree, AVATAR_PATH, enc(lf(svg)))
}
function applyTombstone(tree: CapabilityTree, key: ParsedUnitKey): CapabilityTree {
  switch (key.unit) {
    case 'prompt':
      return removePromptsForSlug(tree, key.slug)
    case 'context':
      return omitPaths(tree, new Set([`context/${key.slug}.md`]))
    case 'skill':
      return removeByPrefix(tree, `skills/${key.name}/`)
    case 'resource':
      return applyResourceUnit(tree, key.name, null)
    case 'permission':
      return applyPermissionUnit(tree, key.list, key.tool, false)
    case 'profile-avatar':
      return applyProfileAvatarUnit(tree, null)
    case 'profile-field':
      throw new StoreError('tm/invalid-request', 'Use profile-field hasValue false to clear a field')
    case 'profile-body':
      throw new StoreError('tm/invalid-request', 'Use a profile-body target to update body')
  }
}
export function applyUnit(tree: CapabilityTree, unitKey: string, target: UnitTarget): CapabilityTree {
  const key = parseUnitKey(unitKey)
  if (target.deleted) return applyTombstone(tree, key)
  switch (target.kind) {
    case 'prompt':
      if (key.unit !== 'prompt') throw mismatchError('prompt', unitKey)
      return applyPromptUnit(tree, key.slug, target.order, target.text)
    case 'skill':
      if (key.unit !== 'skill') throw mismatchError('skill', unitKey)
      return applySkillUnit(tree, key.name, target.files)
    case 'context':
      if (key.unit !== 'context') throw mismatchError('context', unitKey)
      return applyContextUnit(tree, key.slug, target.text)
    case 'resource':
      if (key.unit !== 'resource' || target.entry.name !== key.name) throw mismatchError('resource with matching name', unitKey)
      return applyResourceUnit(tree, key.name, target.entry)
    case 'permission':
      if (key.unit !== 'permission' || target.tool !== key.tool) throw mismatchError('permission with matching tool', unitKey)
      return applyPermissionUnit(tree, key.list, key.tool, target.enabled)
    case 'profile-field':
      if (key.unit !== 'profile-field') throw mismatchError('profile-field', unitKey)
      return applyProfileFieldUnit(tree, key.field, target.hasValue, target.value)
    case 'profile-body':
      if (key.unit !== 'profile-body') throw mismatchError('profile-body', unitKey)
      return applyProfileBodyUnit(tree, target.body)
    case 'profile-avatar':
      if (key.unit !== 'profile-avatar') throw mismatchError('profile-avatar', unitKey)
      return applyProfileAvatarUnit(tree, target.svg)
  }
}
function foldOverlayKeys(tree: CapabilityTree, overlay: Record<string, UnitTarget>, keys: Iterable<string>): CapabilityTree {
  let cur = cloneTree(tree)
  for (const key of [...new Set(keys)].sort()) {
    if (Object.hasOwn(overlay, key)) cur = applyUnit(cur, key, overlay[key])
  }
  return normalizePromptFiles(cur)
}
export function applyOverlay(tree: CapabilityTree, overlay: Record<string, UnitTarget>): CapabilityTree {
  return foldOverlayKeys(tree, overlay, Object.keys(overlay))
}
export function applyOverlaySubset(tree: CapabilityTree, overlay: Record<string, UnitTarget>, keys: Iterable<string>): CapabilityTree {
  return foldOverlayKeys(tree, overlay, keys)
}
function putOrDelete(map: Map<string, UnitTarget>, key: string, target: UnitTarget | null): void {
  if (target === null) map.delete(key)
  if (target !== null) map.set(key, target)
}
function assertDraftPath(relPath: string): void {
  if (!isAllowedPackagePath(relPath)) throw new StoreError('tm/invalid-request', `Disallowed package path: ${relPath}`)
  if (relPath === TM_PATH || relPath === AVATAR_PATH || relPath === RES_PATH || relPath === PERM_PATH) return
  if (relPath.startsWith('prompts/') || relPath.startsWith('context/') || relPath.startsWith('skills/')) return
  throw new StoreError('tm/invalid-request', `Path is not writable by draft tools: ${relPath}`)
}
function simulatePromptWrite(sim: CapabilityTree, relPath: string, text: string | null): {tree: CapabilityTree; slug: string} {
  const base = relPath.slice(PROMPT_PREFIX.length)
  const info = promptFileInfo(base)
  const slug = info !== null ? info.slug : (parseContextFileName(base) ?? '')
  const existingOrder = promptUnitSlice(sim, slug)?.order ?? null
  const maxOrder = maxPromptOrder(sim)
  const cleaned = removePromptsForSlug(sim, slug)
  if (text === null) return {tree: cleaned, slug}
  const chosen = info !== null ? info.order : (existingOrder ?? Math.max(10, maxOrder + 10))
  cleaned[`prompts/${formatPromptFile(chosen, slug)}`] = enc(text)
  return {tree: cleaned, slug}
}
function simulateSkillWrite(sim: CapabilityTree, relPath: string, content: string | null): {tree: CapabilityTree; name: string} {
  const name = relPath.split('/')[1]
  const skillDir = `skills/${name}`
  if (content === null) {
    if (relPath === skillDir || relPath === `${skillDir}/SKILL.md`) return {tree: removeByPrefix(sim, `${skillDir}/`), name}
    return {tree: omitPaths(sim, new Set([relPath])), name}
  }
  if (relPath === skillDir) throw new StoreError('tm/invalid-request', 'Skill directory path supports deletion only')
  return {tree: withFile(sim, relPath, enc(content)), name}
}
function updatePromptOverlay(currentTree: CapabilityTree, sim: CapabilityTree, slug: string, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const key = `prompt:${slug}`
  const simSlice = promptUnitSlice(sim, slug)
  const curSlice = promptUnitSlice(currentTree, slug)
  if (simSlice === null) putOrDelete(map, key, curSlice !== null ? {deleted: true} : null)
  else if (canonicalEqual(simSlice, curSlice)) putOrDelete(map, key, null)
  else putOrDelete(map, key, {deleted: false, kind: 'prompt', order: simSlice.order, text: simSlice.text, ...reasonFields(reason)})
  return [key]
}
function updateSkillOverlay(currentTree: CapabilityTree, sim: CapabilityTree, name: string, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const key = `skill:${name}`
  const simFiles = skillUnitFiles(sim, name)
  const curFiles = skillUnitFiles(currentTree, name)
  if (simFiles === null) putOrDelete(map, key, curFiles !== null ? {deleted: true} : null)
  else if (canonicalEqual(simFiles, curFiles)) putOrDelete(map, key, null)
  else putOrDelete(map, key, {deleted: false, kind: 'skill', files: simFiles, ...reasonFields(reason)})
  return [key]
}
function updateContextOverlay(currentTree: CapabilityTree, sim: CapabilityTree, slug: string, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const key = `context:${slug}`
  const simText = contextUnitText(sim, slug)
  const curText = contextUnitText(currentTree, slug)
  if (simText === null) putOrDelete(map, key, curText !== null ? {deleted: true} : null)
  else if (simText === curText) putOrDelete(map, key, null)
  else putOrDelete(map, key, {deleted: false, kind: 'context', text: simText, ...reasonFields(reason)})
  return [key]
}
function updateResourceOverlay(currentTree: CapabilityTree, sim: CapabilityTree, content: string | null, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const simEntries = parseResourcesYaml(content)
  const names = new Set<string>()
  for (const e of parseResourcesYaml(textOfFile(currentTree, RES_PATH))) names.add(e.name)
  for (const e of simEntries) names.add(e.name)
  for (const k of map.keys()) {
    if (k.startsWith('resource:')) names.add(k.slice('resource:'.length))
  }
  const affected: string[] = []
  for (const name of [...names].sort()) {
    const key = `resource:${name}`
    const simEntry = resourceUnitEntry(sim, name)
    const curEntry = resourceUnitEntry(currentTree, name)
    if (simEntry === null) putOrDelete(map, key, curEntry !== null ? {deleted: true} : null)
    else if (canonicalEqual(simEntry, curEntry)) putOrDelete(map, key, null)
    else putOrDelete(map, key, {deleted: false, kind: 'resource', entry: simEntry, ...reasonFields(reason)})
    affected.push(key)
  }
  return affected
}
function updatePermissionOverlay(currentTree: CapabilityTree, content: string | null, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const simSpec = parsePermissionsYaml(content)
  const curSpec = parsePermissionsYaml(textOfFile(currentTree, PERM_PATH))
  const keys = new Set<string>()
  for (const tool of curSpec.allow) keys.add(`${ALLOW_PREFIX}${tool}`)
  for (const tool of simSpec.allow) keys.add(`${ALLOW_PREFIX}${tool}`)
  for (const tool of curSpec.deny) keys.add(`${DENY_PREFIX}${tool}`)
  for (const tool of simSpec.deny) keys.add(`${DENY_PREFIX}${tool}`)
  for (const k of map.keys()) {
    if (k.startsWith(ALLOW_PREFIX) || k.startsWith(DENY_PREFIX)) keys.add(k)
  }
  const affected: string[] = []
  for (const key of [...keys].sort()) {
    const allow = key.startsWith(ALLOW_PREFIX)
    const tool = key.slice(allow ? ALLOW_PREFIX.length : DENY_PREFIX.length)
    const curBool = (allow ? curSpec.allow : curSpec.deny).includes(tool)
    const simBool = (allow ? simSpec.allow : simSpec.deny).includes(tool)
    if (curBool === simBool) putOrDelete(map, key, null)
    else putOrDelete(map, key, {deleted: false, kind: 'permission', tool, enabled: simBool, ...reasonFields(reason)})
    affected.push(key)
  }
  return affected
}
function updateAvatarOverlay(currentTree: CapabilityTree, sim: CapabilityTree, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const key = 'profile:avatar'
  const simSvg = avatarUnitText(sim)
  const curSvg = avatarUnitText(currentTree)
  if (simSvg === null) putOrDelete(map, key, curSvg !== null ? {deleted: true} : null)
  else if (simSvg === curSvg) putOrDelete(map, key, null)
  else putOrDelete(map, key, {deleted: false, kind: 'profile-avatar', svg: simSvg, ...reasonFields(reason)})
  return [key]
}
function updateProfileOverlay(currentTree: CapabilityTree, sim: CapabilityTree, map: Map<string, UnitTarget>, reason: string | undefined): string[] {
  const affected: string[] = []
  for (const field of PROFILE_FIELD_KEYS) {
    const key = `profile:field:${field}`
    const simVal = profileFieldValue(sim, field)
    const curVal = profileFieldValue(currentTree, field)
    if (canonicalEqual(simVal, curVal)) putOrDelete(map, key, null)
    else putOrDelete(map, key, {deleted: false, kind: 'profile-field', hasValue: simVal !== null, value: simVal, ...reasonFields(reason)})
    affected.push(key)
  }
  const bodyKey = 'profile:body'
  const simBody = profileBodyText(sim)
  const curBody = profileBodyText(currentTree)
  if (simBody === curBody) putOrDelete(map, bodyKey, null)
  else putOrDelete(map, bodyKey, simBody === null ? null : {deleted: false, kind: 'profile-body', body: simBody, ...reasonFields(reason)})
  affected.push(bodyKey)
  return affected
}
export function pathToOverlayUpdate(currentTree: CapabilityTree, overlay: Record<string, UnitTarget>, relPath: string, content: string | null, reason?: string): PathOverlayUpdateResult {
  assertDraftPath(relPath)
  let sim = applyOverlay(currentTree, overlay)
  const nextMap = new Map<string, UnitTarget>(Object.entries(overlay))
  let affected: string[]
  let draftTmSlug: string | undefined
  if (relPath === TM_PATH) {
    if (content === null) throw new StoreError('tm/invalid-request', 'TEAMMATE.md cannot be deleted')
    const curRaw = textOfFile(currentTree, TM_PATH)
    if (curRaw === null) throw new StoreError('tm/invalid-spec', 'currentTree is missing TEAMMATE.md')
    const simRaw = lf(content)
    const simParsed = parseTeammateMd(simRaw)
    const curParsed = parseTeammateMd(curRaw)
    if (simParsed.front.name !== curParsed.front.name && curParsed.front.name !== STARTER_NAME) {
      throw new StoreError('tm/invalid-spec', 'name is immutable')
    }
    sim = withFile(sim, TM_PATH, enc(simRaw))
    affected = updateProfileOverlay(currentTree, sim, nextMap, reason)
    draftTmSlug = simParsed.front.name
  } else if (relPath === AVATAR_PATH) {
    sim = content === null ? omitPaths(sim, new Set([AVATAR_PATH])) : withFile(sim, AVATAR_PATH, enc(lf(content)))
    affected = updateAvatarOverlay(currentTree, sim, nextMap, reason)
  } else if (relPath === RES_PATH) {
    sim = content === null ? omitPaths(sim, new Set([RES_PATH])) : withFile(sim, RES_PATH, enc(content))
    affected = updateResourceOverlay(currentTree, sim, content, nextMap, reason)
  } else if (relPath === PERM_PATH) {
    affected = updatePermissionOverlay(currentTree, content, nextMap, reason)
  } else if (relPath.startsWith('prompts/')) {
    const r = simulatePromptWrite(sim, relPath, content)
    sim = r.tree
    affected = updatePromptOverlay(currentTree, sim, r.slug, nextMap, reason)
  } else if (relPath.startsWith('context/')) {
    const slug = parseContextFileName(relPath.slice('context/'.length)) ?? ''
    sim = content === null ? omitPaths(sim, new Set([relPath])) : withFile(sim, relPath, enc(lf(content)))
    affected = updateContextOverlay(currentTree, sim, slug, nextMap, reason)
  } else {
    const r = simulateSkillWrite(sim, relPath, content)
    sim = r.tree
    affected = updateSkillOverlay(currentTree, sim, r.name, nextMap, reason)
  }
  const finalOverlay: Record<string, UnitTarget> = {}
  const entries = [...nextMap.entries()].sort((a, b) => compareStrings(a[0], b[0]))
  for (const [key, value] of entries) finalOverlay[key] = value
  const touchedKeys: string[] = []
  const changedLabels: string[] = []
  for (const key of [...new Set(affected)].sort()) {
    if (!nextMap.has(key)) continue
    touchedKeys.push(key)
    changedLabels.push(unitChangeLabel(key))
  }
  return {overlay: finalOverlay, touchedKeys, changedLabels, ...(draftTmSlug !== undefined ? {draftTmSlug} : {})}
}
