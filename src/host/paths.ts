import {homedir} from 'node:os'
import {isAbsolute, join, posix, relative, resolve, sep} from 'node:path'
import {INITIAL_VERSION} from '../shared/constants'
import {StoreError} from './errors'

const SLUG_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/
const DRIVE_RE = /^[A-Za-z]:/

export function resolveDataRoot(dshPathFn?: (...segments: string[]) => string): string {
  if (dshPathFn) return dshPathFn('data', 'dsh-teammate')
  const home = process.env.DSH_HOME
  if (home) return join(home, 'data', 'dsh-teammate')
  return join(homedir(), '.dsh', 'data', 'dsh-teammate')
}

export function isValidSlug(s: unknown): s is string {
  return typeof s === 'string' && s.length <= 48 && SLUG_RE.test(s)
}

export function isValidSkillName(s: unknown): s is string {
  return typeof s === 'string' && SKILL_NAME_RE.test(s)
}

export function isSemver(s: unknown): s is string {
  return typeof s === 'string' && SEMVER_RE.test(s)
}

export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  if (pa[0] !== pb[0]) return pa[0] - pb[0]
  if (pa[1] !== pb[1]) return pa[1] - pb[1]
  return pa[2] - pb[2]
}

export function bumpMinor(v: unknown): string {
  if (!isSemver(v)) throw new StoreError('tm/invalid-request', `Invalid semver for minor bump: ${typeof v === 'string' ? v : typeof v}`)
  const [major, minor] = v.split('.').map(Number)
  return `${major}.${minor + 1}.0`
}

export function bumpPatch(v: unknown): string {
  if (!isSemver(v)) throw new StoreError('tm/invalid-request', `Invalid semver for patch bump: ${typeof v === 'string' ? v : typeof v}`)
  const [major, minor, patch] = v.split('.').map(Number)
  return `${major}.${minor}.${patch + 1}`
}

export function isStrictlyGreaterSemver(a: string, b: string): boolean {
  return compareSemver(a, b) > 0
}

export function normalizeRelPath(p: string): string {
  if (p.length === 0 || p.includes('\u0000')) {
    throw new StoreError('tm/invalid-request', 'Relative path must be non-empty and contain no NUL bytes')
  }
  const slashed = p.replace(/\\/g, '/')
  if (slashed.startsWith('/') || DRIVE_RE.test(slashed)) {
    throw new StoreError('tm/invalid-request', `Relative path must not be absolute: ${p}`)
  }
  const norm = posix.normalize(slashed)
  if (norm === '.' || norm === '..' || norm.startsWith('../')) {
    throw new StoreError('tm/invalid-request', `Relative path escapes root: ${p}`)
  }
  return norm
}

export function isPathInside(root: string, target: string): boolean {
  const rel = relative(resolve(root), resolve(target))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

export function makeUniqueSlug(title: string, existing: ReadonlySet<string>, rand: () => string = () => Math.random().toString(36).slice(2, 8)): string {
  const cleanedRand = rand()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8)
  const cleanRand = cleanedRand.length > 0 ? cleanedRand : 'member'
  const rawKebab = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  const base = isValidSlug(rawKebab) ? rawKebab : `tm-${cleanRand}`
  let candidate = base
  let n = 2
  while (existing.has(candidate)) {
    candidate = `${base}-${n}`
    n += 1
  }
  return candidate
}

export function makeUniqueVersion(base: string, existing: ReadonlySet<string>): string {
  let candidate = isSemver(base) ? base : INITIAL_VERSION
  while (existing.has(candidate)) {
    candidate = bumpMinor(candidate)
  }
  return candidate
}

export function dedupeSortStrings(list: string[]): string[] {
  return [...new Set(list)].sort()
}
