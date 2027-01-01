import {stringify} from 'yaml'
import {HUE_KEYS, LIMITS, type HueKey} from '../shared/constants'
import type {ChangeItemDto, ChangeKind, PermissionsSpec, ResourceEntry, ResourceKind, ResourceMode, TeammateFrontMatter} from '../shared/types'
import {StoreError} from './errors'
import type {CapabilityTree} from './fsTree'
import {isValidSkillName, isValidSlug, isSemver} from './paths'
import {parseYamlMap, splitFrontMatter} from './yamlDoc'

const PROMPT_FILE_RE = /^(\d{1,3})-([a-z][a-z0-9-]{0,47})\.md$/
const CONTEXT_FILE_RE = /^([a-z][a-z0-9-]{0,47})\.md$/
const RESOURCE_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/
const REASONING_EFFORT_RE = /^[a-z0-9-]{1,24}$/
const PERMISSION_TOKEN_RE = /^[A-Za-z0-9_:-]{1,64}$/
const DRIVE_RE = /^[A-Za-z]:/
const BUNDLED_PREFIX = 'resources/'
const LEGACY_SKILL_KEYS = ['disableModelInvocation', 'modelInvocable', 'userInvocable']
const SKILL_INVOCATION_LABELS: Record<string, string> = {disableModelInvocation: 'disable-model-invocation', modelInvocable: 'disable-model-invocation', userInvocable: 'user-invocable'}
const TOP_PACKAGE_FILES = new Set(['TEAMMATE.md', 'avatar.svg', 'resources.yaml', 'permissions.yaml'])

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const compareStrings = (a: string, b: string): number => (a === b ? 0 : a < b ? -1 : 1)

const baseName = (file: string): string => {
  const norm = file.replace(/\\/g, '/')
  return norm.slice(norm.lastIndexOf('/') + 1)
}

const isValidTag = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 24

const parseKind = (v: unknown): ResourceKind => {
  if (v === 'file' || v === 'dir' || v === 'url') return v
  throw new StoreError('tm/invalid-spec', 'Resource kind must be file, dir or url')
}

const parseMode = (v: unknown): ResourceMode => {
  if (v === 'on-demand' || v === 'preload') return v
  throw new StoreError('tm/invalid-spec', 'Resource mode must be on-demand or preload')
}

const validateResourceTarget = (kind: ResourceKind, target: unknown, bundled: boolean): string => {
  if (typeof target !== 'string' || target.length === 0) {
    throw new StoreError('tm/invalid-spec', 'Resource target must be a non-empty string')
  }
  if (kind === 'url') {
    if (bundled) throw new StoreError('tm/invalid-spec', `URL resource ${target} cannot be bundled`)
    let url: URL
    try {
      url = new URL(target)
    } catch {
      throw new StoreError('tm/invalid-spec', `Invalid resource URL: ${target}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new StoreError('tm/invalid-spec', `Resource URL must use http or https: ${target}`)
    }
  }
  if (bundled) {
    const badBundledTarget = !target.startsWith(BUNDLED_PREFIX) || target.length <= BUNDLED_PREFIX.length || target.includes('\\') || target.split('/').includes('..')
    if (badBundledTarget) {
      throw new StoreError('tm/invalid-spec', `Bundled resource target must be a relative path inside ${BUNDLED_PREFIX}: ${target}`)
    }
  }
  return target
}

const parseResourceEntry = (e: Record<string, unknown>, seen: Set<string>): ResourceEntry => {
  const name = e.name
  if (typeof name !== 'string' || !RESOURCE_NAME_RE.test(name)) {
    throw new StoreError('tm/invalid-spec', 'Resource name must match /^[a-z][a-z0-9-]{0,47}$/')
  }
  if (seen.has(name)) {
    throw new StoreError('tm/invalid-spec', `Duplicate resource name: ${name}`)
  }
  seen.add(name)
  const kind = parseKind(e.kind)
  const bundledRaw: unknown = e.bundled
  if (typeof bundledRaw !== 'boolean') {
    throw new StoreError('tm/invalid-spec', `Resource bundled must be a boolean for ${name}`)
  }
  const target = validateResourceTarget(kind, e.target, bundledRaw)
  const mode = parseMode(Object.hasOwn(e, 'mode') ? e.mode : 'on-demand')
  const usage = e.usage
  if (typeof usage !== 'string' || usage.length < 1 || usage.length > 300) {
    throw new StoreError('tm/invalid-spec', `Resource usage must be 1..300 chars for ${name}`)
  }
  return {name, kind, target, usage, mode, bundled: bundledRaw}
}

const validateToken = (token: unknown): string => {
  if (typeof token !== 'string' || !PERMISSION_TOKEN_RE.test(token)) {
    throw new StoreError('tm/invalid-spec', 'Permission tool token must match /^[A-Za-z0-9_:-]{1,64}$/')
  }
  if (token === 'run_code') {
    throw new StoreError('tm/invalid-spec', 'run_code is reserved transport and cannot be listed in permissions')
  }
  return token
}

const normalizeTokenList = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) throw new StoreError('tm/invalid-spec', 'Permission allow/deny must be an array')
  const tokens: string[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const token: unknown = raw[i]
    tokens.push(validateToken(token))
  }
  return [...new Set(tokens)].sort(compareStrings)
}

export function normalizeHue(v: unknown): HueKey {
  return HUE_KEYS.find(h => h === v) ?? 'mist'
}

export function parseTeammateMd(raw: string): {front: TeammateFrontMatter; body: string} {
  const parts = splitFrontMatter(raw)
  if (!parts.hasFront) throw new StoreError('tm/invalid-spec', 'TEAMMATE.md is missing front matter')
  const data = parseYamlMap(parts.yamlText)
  const name = data.name
  if (typeof name !== 'string' || !isValidSlug(name)) {
    throw new StoreError('tm/invalid-spec', 'Front matter name must be a kebab-case slug of at most 48 chars')
  }
  const title = data.title
  if (typeof title !== 'string' || title.length < 1 || title.length > 60) {
    throw new StoreError('tm/invalid-spec', 'Front matter title must be a string of 1..60 chars')
  }
  const summary = data.summary
  if (typeof summary !== 'string' || summary.length < 1 || summary.length > 200) {
    throw new StoreError('tm/invalid-spec', 'Front matter summary must be a string of 1..200 chars')
  }
  const version = data.version
  if (!isSemver(version)) {
    throw new StoreError('tm/invalid-spec', 'Front matter version must be numeric semver X.Y.Z')
  }
  let tags: string[] = []
  if (Object.hasOwn(data, 'tags')) {
    const rawTags = data.tags
    if (!Array.isArray(rawTags) || rawTags.length > 12 || !rawTags.every(isValidTag)) {
      throw new StoreError('tm/invalid-spec', 'Front matter tags must be an array of at most 12 strings of 1..24 chars')
    }
    tags = rawTags
  }
  let model: string | undefined
  if (Object.hasOwn(data, 'model')) {
    const m = data.model
    if (typeof m !== 'string') throw new StoreError('tm/invalid-spec', 'Front matter model must be a string')
    model = m
  }
  let reasoningEffort: string | undefined
  if (Object.hasOwn(data, 'reasoningEffort')) {
    const r = data.reasoningEffort
    if (typeof r !== 'string' || !REASONING_EFFORT_RE.test(r)) {
      throw new StoreError('tm/invalid-spec', 'Front matter reasoningEffort must match /^[a-z0-9-]{1,24}$/')
    }
    reasoningEffort = r
  }
  return {
    front: {name, title, summary, version, hue: normalizeHue(data.hue), tags, ...(model !== undefined ? {model} : {}), ...(reasoningEffort !== undefined ? {reasoningEffort} : {})},
    body: parts.body,
  }
}

export function serializeTeammateMd(front: TeammateFrontMatter, body: string): string {
  const obj: Record<string, unknown> = {
    name: front.name,
    title: front.title,
    summary: front.summary,
    version: front.version,
    hue: front.hue,
    tags: front.tags,
    ...(front.model !== undefined ? {model: front.model} : {}),
    ...(front.reasoningEffort !== undefined ? {reasoningEffort: front.reasoningEffort} : {}),
  }
  return `---\n${stringify(obj)}---\n${body}`
}

export function promptFileInfo(file: string): {order: number; slug: string} | null {
  const m = PROMPT_FILE_RE.exec(baseName(file))
  if (!m) return null
  return {order: Number(m[1]), slug: m[2]}
}

export function formatPromptFile(order: number, slug: string): string {
  return `${String(order).padStart(2, '0')}-${slug}.md`
}

export function promptTitle(text: string, slug: string): string {
  const firstLine = text.split('\n')[0].replace(/\r$/, '')
  if (firstLine.startsWith('# ')) {
    const heading = firstLine.slice(2).trim()
    if (heading.length > 0) return heading
  }
  if (slug.length === 0) return slug
  const humanized = slug.replace(/-/g, ' ')
  return `${humanized.charAt(0).toUpperCase()}${humanized.slice(1)}`
}

export function parsePromptContent(fileName: string, rawText: string, fallbackOrder: number): {slug: string; order: number; text: string} {
  const base = baseName(fileName)
  const info = promptFileInfo(base)
  if (info) return {slug: info.slug, order: info.order, text: rawText}
  const slug = parseContextFileName(base)
  if (slug !== null) return {slug, order: fallbackOrder, text: rawText}
  throw new StoreError('tm/invalid-spec', `Invalid prompt file name: ${fileName}`)
}

export function parseContextFileName(file: string): string | null {
  const m = CONTEXT_FILE_RE.exec(baseName(file))
  return m ? m[1] : null
}

function skillFrontmatterBoolean(data: Record<string, unknown>, key: string): boolean | undefined {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
      default:
        throw new StoreError('tm/invalid-spec', `Frontmatter ${key} must be a boolean`)
    }
  }
  throw new StoreError('tm/invalid-spec', `Frontmatter ${key} must be a boolean`)
}

export function validateAvatar(data: Uint8Array): void {
  if (data.byteLength > 65536) throw new StoreError('tm/invalid-spec', 'avatar.svg exceeds 64 KiB')
  const raw = new TextDecoder('utf-8').decode(data)
  if (raw.toLowerCase().includes('<script')) throw new StoreError('tm/invalid-spec', 'avatar.svg must not contain script tags')
  if (/\son[a-z]+\s*=/i.test(raw)) throw new StoreError('tm/invalid-spec', 'avatar.svg must not contain event handler attributes')
  if (/\b(?:href|src)\s*=\s*['"]\s*https?:\/\//i.test(raw)) throw new StoreError('tm/invalid-spec', 'avatar.svg must not reference external http(s) URLs')
}

export function assertAllowedTreePaths(tree: CapabilityTree): void {
  for (const rel of Object.keys(tree)) {
    if (!isAllowedPackagePath(rel)) throw new StoreError('tm/invalid-spec', `Disallowed package file path: ${rel}`)
  }
  if (Object.hasOwn(tree, 'avatar.svg')) validateAvatar(tree['avatar.svg'])
}

export function parseSkillMd(
  raw: string,
  dirName: string,
): {name: string; description: string; whenToUse?: string; invocation: {modelInvocable: boolean; userInvocable: boolean}; body: string; frontData: Record<string, unknown>} {
  const parts = splitFrontMatter(raw)
  if (!parts.hasFront) throw new StoreError('tm/invalid-spec', 'SKILL.md is missing front matter')
  const frontData = parseYamlMap(parts.yamlText)
  for (const key of LEGACY_SKILL_KEYS) {
    if (Object.hasOwn(frontData, key)) {
      throw new StoreError('tm/invalid-spec', `frontmatter field "${key}" is unsupported; use "${SKILL_INVOCATION_LABELS[key] ?? 'disable-model-invocation'}"`)
    }
  }
  const name = frontData.name
  if (typeof name !== 'string' || !isValidSkillName(name)) {
    throw new StoreError('tm/invalid-spec', 'Skill name must be kebab-case matching /^[a-z0-9]+(?:-[a-z0-9]+)*$/')
  }
  if (name !== dirName) {
    throw new StoreError('tm/invalid-spec', `Skill name ${name} does not match directory ${dirName}`)
  }
  const description = frontData.description
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new StoreError('tm/invalid-spec', `Skill description is required for ${name}`)
  }
  let whenToUse: string | undefined
  if (Object.hasOwn(frontData, 'whenToUse')) {
    const w = frontData.whenToUse
    if (typeof w !== 'string') throw new StoreError('tm/invalid-spec', `Skill whenToUse must be a string for ${name}`)
    whenToUse = w
  }
  const disableModelInvocation = skillFrontmatterBoolean(frontData, 'disable-model-invocation')
  const userInvocable = skillFrontmatterBoolean(frontData, 'user-invocable')
  const invocation = {modelInvocable: disableModelInvocation !== true, userInvocable: userInvocable !== false}
  return {name, description, ...(whenToUse !== undefined ? {whenToUse} : {}), invocation, body: parts.body, frontData}
}

export function parseResourcesYaml(text: string | null): ResourceEntry[] {
  if (text === null || text.trim() === '') return []
  const data = parseYamlMap(text)
  if (Object.hasOwn(data, 'version') && data.version !== 1) {
    throw new StoreError('tm/invalid-spec', 'resources.yaml version must be 1')
  }
  if (!Object.hasOwn(data, 'resources')) return []
  const rawList = data.resources
  if (!Array.isArray(rawList)) throw new StoreError('tm/invalid-spec', 'resources.yaml resources must be a list')
  if (rawList.length > LIMITS.maxResources) {
    throw new StoreError('tm/invalid-spec', `Too many resources: ${rawList.length} exceeds ${LIMITS.maxResources}`)
  }
  const entries: ResourceEntry[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rawList.length; i += 1) {
    const item: unknown = rawList[i]
    if (!isRecord(item)) throw new StoreError('tm/invalid-spec', 'Each resource entry must be a mapping')
    entries.push(parseResourceEntry(item, seen))
  }
  return entries
}

export function serializeResourcesYaml(entries: ResourceEntry[]): string {
  const sorted = [...entries].sort((a, b) => compareStrings(a.name, b.name))
  const resources = sorted.map(e => ({name: e.name, kind: e.kind, target: e.target, usage: e.usage, mode: e.mode, bundled: e.bundled}))
  return stringify({version: 1, resources})
}

export function parsePermissionsYaml(text: string | null): PermissionsSpec {
  if (text === null || text.trim() === '') return {allow: [], deny: []}
  const data = parseYamlMap(text)
  if (Object.hasOwn(data, 'version') && data.version !== 1) {
    throw new StoreError('tm/invalid-spec', 'permissions.yaml version must be 1')
  }
  if (!Object.hasOwn(data, 'tools')) return {allow: [], deny: []}
  const tools = data.tools
  if (!isRecord(tools)) throw new StoreError('tm/invalid-spec', 'permissions.yaml tools must be a mapping')
  return {allow: Object.hasOwn(tools, 'allow') ? normalizeTokenList(tools.allow) : [], deny: Object.hasOwn(tools, 'deny') ? normalizeTokenList(tools.deny) : []}
}

export function serializePermissionsYaml(spec: PermissionsSpec): string {
  const allow = normalizeTokenList(spec.allow)
  const deny = normalizeTokenList(spec.deny)
  if (allow.length === 0 && deny.length === 0) return ''
  return stringify({version: 1, tools: {allow, deny}})
}

export function isAllowedPackagePath(relPath: string): boolean {
  if (relPath.length === 0 || relPath.includes('\u0000') || relPath.includes('\\') || relPath.startsWith('/')) return false
  if (DRIVE_RE.test(relPath)) return false
  const segs = relPath.split('/')
  for (const seg of segs) {
    if (seg.length === 0 || seg.startsWith('.')) return false
  }
  const head = segs[0]
  if (segs.length === 1) return TOP_PACKAGE_FILES.has(relPath)
  const second = segs[1]
  if (head === 'prompts') return segs.length === 2 && (promptFileInfo(second) !== null || parseContextFileName(second) !== null)
  if (head === 'context') return segs.length === 2 && parseContextFileName(second) !== null
  if (head === 'skills') return isValidSkillName(second)
  if (head === 'resources') return true
  return false
}

export function groupOfChange(item: ChangeItemDto): ChangeKind {
  return item.kind
}
