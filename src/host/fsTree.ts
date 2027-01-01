import {createHash, randomBytes} from 'node:crypto'
import {mkdir, readdir, readFile, rename as fsRename, rm, rmdir, stat, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {pid} from 'node:process'
import {setTimeout as delayMs} from 'node:timers/promises'
import {StoreError, errorCode} from './errors'

export type CapabilityTree = Record<string, Uint8Array>

export type RenameImpl = (src: string, dest: string) => Promise<void>

export type SleepImpl = (ms: number) => Promise<void>

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const MANAGED_ROOT_FILES = new Set(['TEAMMATE.md', 'avatar.svg', 'resources.yaml', 'permissions.yaml'])
const MANAGED_DIRS = ['prompts', 'context', 'skills', 'resources']
const encoder = new TextEncoder()
const realSleep: SleepImpl = delayMs

export function hashBytes(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

export function hashTree(tree: CapabilityTree): string {
  const hash = createHash('sha256')
  for (const rel of Object.keys(tree).sort()) {
    const bytes = tree[rel]
    hash.update(`${rel.length}:${rel}:${bytes.byteLength}:`)
    hash.update(bytes)
  }
  return hash.digest('hex')
}

export function emptyTree(): CapabilityTree {
  return {}
}

export function cloneTree(tree: CapabilityTree): CapabilityTree {
  const out: CapabilityTree = {}
  for (const [rel, bytes] of Object.entries(tree)) {
    out[rel] = new Uint8Array(bytes)
  }
  return out
}

export async function renameWithRetry(tmp: string, dest: string, renameImpl: RenameImpl, sleepImpl: SleepImpl): Promise<void> {
  for (let attempt = 0; attempt <= 4; attempt += 1) {
    try {
      await renameImpl(tmp, dest)
      return
    } catch (err) {
      if (!RETRY_CODES.has(errorCode(err, '')) || attempt === 4) {
        throw err
      }
      await sleepImpl(15)
    }
  }
}

export async function atomicWriteBytes(filePath: string, data: Uint8Array): Promise<void> {
  await mkdir(dirname(filePath), {recursive: true})
  const tmp = `${filePath}.tmp-${pid}-${randomBytes(8).toString('hex')}`
  try {
    await writeFile(tmp, data)
    await renameWithRetry(tmp, filePath, fsRename, realSleep)
  } catch (err) {
    await removeQuietly(tmp)
    throw err
  }
}

export async function atomicWriteText(filePath: string, text: string): Promise<void> {
  await atomicWriteBytes(filePath, encoder.encode(text))
}

export async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await atomicWriteText(filePath, `${value === undefined ? 'null' : JSON.stringify(value)}\n`)
}

export async function readJsonFile<T>(filePath: string): Promise<T> {
  const text = await readFile(filePath, 'utf8')
  const value: unknown = JSON.parse(text) as unknown
  return value as T
}

export async function listRelativeFiles(rootDir: string): Promise<string[]> {
  const files: string[] = []
  const pending = ['']
  while (pending.length > 0) {
    const relDir = pending.pop()
    if (relDir === undefined) break
    const absDir = relDir === '' ? rootDir : join(rootDir, ...relDir.split('/'))
    const entries = await readdir(absDir, {withFileTypes: true})
    for (const entry of entries) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.')) continue
      const nextRel = relDir === '' ? entry.name : `${relDir}/${entry.name}`
      if (entry.isDirectory()) {
        pending.push(nextRel)
      } else if (entry.isFile() && !entry.name.includes('.tmp-')) {
        files.push(nextRel)
      }
    }
  }
  return files.sort()
}

export async function readTreeFromDir(dir: string): Promise<CapabilityTree> {
  const tree: CapabilityTree = {}
  for (const rel of await listRelativeFiles(dir)) {
    tree[rel] = new Uint8Array(await readFile(join(dir, ...rel.split('/'))))
  }
  return tree
}

export function treeToTextRecord(tree: CapabilityTree): Record<string, string> {
  const decoder = new TextDecoder()
  const out: Record<string, string> = {}
  for (const [rel, bytes] of Object.entries(tree)) {
    out[rel] = decoder.decode(bytes)
  }
  return out
}

export async function writeSnapshotDir(targetDir: string, tree: CapabilityTree, meta: unknown): Promise<void> {
  const exists = await stat(targetDir).then(
    () => true,
    () => false,
  )
  if (exists) {
    throw new StoreError('tm/version-exists', `Snapshot directory already exists: ${targetDir}`)
  }
  const parent = dirname(targetDir)
  const stagingDir = join(parent, `.staging-snap-${pid}-${randomBytes(8).toString('hex')}`)
  try {
    await mkdir(join(stagingDir, 'tree'), {recursive: true})
    for (const rel of Object.keys(tree).sort()) {
      await atomicWriteBytes(join(stagingDir, 'tree', ...rel.split('/')), tree[rel])
    }
    await atomicWriteJson(join(stagingDir, 'meta.json'), meta)
    await renameWithRetry(stagingDir, targetDir, fsRename, realSleep)
  } finally {
    await rm(stagingDir, {recursive: true, force: true})
  }
}

const isManagedPath = (rel: string): boolean => {
  if (MANAGED_ROOT_FILES.has(rel)) return true
  return MANAGED_DIRS.some(dir => rel.startsWith(`${dir}/`))
}

const comparePackagePaths = (a: string, b: string): number => {
  const aMain = a === 'TEAMMATE.md'
  const bMain = b === 'TEAMMATE.md'
  if (aMain !== bMain) return aMain ? 1 : -1
  return a < b ? -1 : a > b ? 1 : 0
}

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const collectManagedDirs = async (rootDir: string, relDir: string, out: string[]): Promise<void> => {
  const entries = await readdir(join(rootDir, ...relDir.split('/')), {withFileTypes: true})
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.')) {
      const nextRel = `${relDir}/${entry.name}`
      out.push(nextRel)
      await collectManagedDirs(rootDir, nextRel, out)
    }
  }
}

export async function syncWorkingDir(targetDir: string, tree: CapabilityTree): Promise<void> {
  await mkdir(targetDir, {recursive: true})
  const current = await listRelativeFiles(targetDir)
  const currentSet = new Set(current)
  const targetPaths = Object.keys(tree).sort(comparePackagePaths)
  const targetSet = new Set(targetPaths)
  for (const rel of targetPaths) {
    const bytes = tree[rel]
    if (currentSet.has(rel)) {
      const existing = await readFile(join(targetDir, ...rel.split('/')))
      if (sameBytes(existing, bytes)) continue
    }
    await atomicWriteBytes(join(targetDir, ...rel.split('/')), bytes)
  }
  for (const rel of current) {
    if (!targetSet.has(rel) && isManagedPath(rel)) {
      await rm(join(targetDir, ...rel.split('/')), {force: true})
    }
  }
  const managedDirs: string[] = []
  for (const dir of MANAGED_DIRS) {
    const isDir = await stat(join(targetDir, dir)).then(
      s => s.isDirectory(),
      () => false,
    )
    if (isDir) await collectManagedDirs(targetDir, dir, managedDirs)
  }
  managedDirs.sort((a, b) => b.length - a.length)
  for (const relDir of managedDirs) {
    try {
      await rmdir(join(targetDir, ...relDir.split('/')))
    } catch {}
  }
}

export async function removeDir(dir: string): Promise<void> {
  await rm(dir, {recursive: true, force: true})
}

export async function removeQuietly(path: string, removeImpl: (p: string, opts: {force: boolean}) => Promise<void> = rm): Promise<void> {
  try {
    await removeImpl(path, {force: true})
  } catch {}
}
