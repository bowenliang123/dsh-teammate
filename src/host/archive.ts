import type {Stats} from 'node:fs'
import {readFile, realpath, stat} from 'node:fs/promises'
import {basename, join, resolve} from 'node:path'
import {unzipSync, zipSync, type UnzipFileInfo} from 'fflate'
import {LIMITS} from '../shared/constants'
import type {ResourceEntry, TaskInvocation, TeammateFrontMatter} from '../shared/types'
import {StoreError} from './errors'
import {atomicWriteBytes, listRelativeFiles, syncWorkingDir, type CapabilityTree} from './fsTree'
import {isPathInside, isSemver, isValidSlug} from './paths'
import {assertAllowedTreePaths, isAllowedPackagePath, parsePermissionsYaml, parseResourcesYaml, parseSkillMd, parseTeammateMd, serializeResourcesYaml} from './spec'

export interface VersionArchiveEntry {
  version: string
  tree: CapabilityTree
  meta: Record<string, unknown>
}

export interface ExportBundleInput {
  slug: string
  mode: 'package' | 'archive'
  includeResources: boolean
  packageTree: CapabilityTree
  resources: ResourceEntry[]
  versions: VersionArchiveEntry[]
  invocations: TaskInvocation[]
}

export interface ParsedArchive {
  slug: string
  rootPrefix: string
  packageTree: CapabilityTree
  manifestPresent: boolean
  versions: VersionArchiveEntry[]
  versionMetas: Record<string, unknown>[]
  invocations: TaskInvocation[]
}

const ARCHIVE_DIR = '.tm-archive/'
const MANIFEST_FILE = 'manifest.json'
const VERSIONS_META_FILE = 'versions-meta.json'
const INVOCATIONS_FILE = 'invocations.json'
const VERSIONS_PREFIX = 'versions/'
const MAX_RESOURCE_BYTES = 50 * 1024 * 1024
const MAX_RESOURCE_TOTAL_BYTES = 200 * 1024 * 1024
const MAX_RESOURCE_FILES = 5000
const RESOURCE_NAME_RE = /^[a-z][a-z0-9-]{0,47}$/
const DRIVE_RE = /^[A-Za-z]:/
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const CONTROL_GLOBAL_RE = /[\u0000-\u001f\u007f]/g
const EOCD_SIG = 0x06054b50
const CDIR_SIG = 0x02014b50
const S_IFMT = 0o170000
const S_IFREG = 0o100000
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const encodeText = (s: string): Uint8Array => encoder.encode(s)
const decodeText = (b: Uint8Array): string => decoder.decode(b)
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const getEntry = (tree: CapabilityTree, rel: string): Uint8Array | undefined => {
  if (!Object.hasOwn(tree, rel)) return
  return tree[rel]
}

const statOrNull = async (target: string): Promise<Stats | null> => {
  try {
    return await stat(target)
  } catch {
    return null
  }
}

const isSafeSegments = (norm: string): boolean => {
  if (norm === '' || norm.startsWith('/') || DRIVE_RE.test(norm) || CONTROL_RE.test(norm)) return false
  for (const seg of norm.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return false
  }
  return true
}

const isSafeLabel = (label: string): boolean => label !== '' && label !== '.' && label !== '..' && !label.includes('/') && !label.includes('\\') && !CONTROL_RE.test(label)

const normalizeEntryName = (rawName: string): string => {
  const norm = rawName.replace(/\\/g, '/')
  if (norm.endsWith('/')) throw new StoreError('tm/invalid-spec', `Directory entries are not supported: ${rawName}`)
  if (!isSafeSegments(norm)) throw new StoreError('tm/invalid-spec', `Unsafe zip entry path: ${rawName}`)
  return norm
}

const validateCentralDirectory = (data: Uint8Array): void => {
  if (data.byteLength < 22) throw new StoreError('tm/invalid-spec', 'Invalid zip archive')
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let eocd = -1
  const minPos = Math.max(0, data.length - 65558)
  for (let pos = data.length - 22; pos >= minPos; pos -= 1) {
    if (d.getUint32(pos, true) === EOCD_SIG && pos + 22 + d.getUint16(pos + 20, true) === data.length) {
      eocd = pos
      break
    }
  }
  if (eocd === -1) throw new StoreError('tm/invalid-spec', 'Invalid zip archive')
  const count = d.getUint16(eocd + 10, true)
  const diskCount = d.getUint16(eocd + 8, true)
  if (count !== diskCount || count === 0xffff) throw new StoreError('tm/invalid-spec', 'Multi-disk and zip64 archives are not supported')
  if (count > LIMITS.maxZipEntries) throw new StoreError('tm/too-large', `Archive entry count ${count} exceeds limit`)
  const cdSize = d.getUint32(eocd + 12, true)
  let offset = d.getUint32(eocd + 16, true)
  if (cdSize === 0xffffffff || offset === 0xffffffff) throw new StoreError('tm/invalid-spec', 'Zip64 archives are not supported')
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > data.length || d.getUint32(offset, true) !== CDIR_SIG) throw new StoreError('tm/invalid-spec', 'Invalid zip central directory')
    const attrs = d.getUint32(offset + 38, true)
    const fileType = (attrs >>> 16) & S_IFMT
    if ((fileType !== 0 && fileType !== S_IFREG) || (attrs & 0x10) !== 0) throw new StoreError('tm/invalid-spec', 'Symlink, special file, or directory entry in zip archive')
    const nextOffset = offset + 46 + d.getUint16(offset + 28, true) + d.getUint16(offset + 30, true) + d.getUint16(offset + 32, true)
    if (nextOffset > data.length) throw new StoreError('tm/invalid-spec', 'Invalid zip central directory size')
    offset = nextOffset
  }
}

const findRootPrefix = (names: string[]): string => {
  const candidates = names.filter(n => {
    const segs = n.split('/')
    return (segs.length === 1 && segs[0] === 'TEAMMATE.md') || (segs.length === 2 && segs[1] === 'TEAMMATE.md')
  })
  const first = candidates.at(0)
  if (first === undefined) throw new StoreError('tm/invalid-spec', 'Archive is missing TEAMMATE.md')
  if (candidates.length > 1) throw new StoreError('tm/invalid-spec', 'Archive contains multiple TEAMMATE.md files')
  return first === 'TEAMMATE.md' ? '' : first.slice(0, first.length - 'TEAMMATE.md'.length)
}

const isDotPath = (rel: string): boolean => rel.split('/').some(seg => seg.startsWith('.'))

const archiveRelOf = (fullName: string, rootPrefix: string): string | null => {
  if (fullName.startsWith(ARCHIVE_DIR)) return fullName.slice(ARCHIVE_DIR.length)
  if (rootPrefix !== '' && fullName.startsWith(`${rootPrefix}${ARCHIVE_DIR}`)) return fullName.slice(rootPrefix.length + ARCHIVE_DIR.length)
  return null
}

const packageRelOf = (fullName: string, rootPrefix: string): string | null => {
  if (rootPrefix === '') return fullName
  if (fullName.startsWith(rootPrefix)) return fullName.slice(rootPrefix.length)
  return null
}

const validateArchivePaths = (names: string[], rootPrefix: string): void => {
  for (const fullName of names) {
    if (archiveRelOf(fullName, rootPrefix) !== null) continue
    const rel = packageRelOf(fullName, rootPrefix)
    if (rel === null) {
      if (!isDotPath(fullName)) throw new StoreError('tm/invalid-spec', `Entry outside package root: ${fullName}`)
      continue
    }
    if (isDotPath(rel)) continue
    if (!isAllowedPackagePath(rel)) throw new StoreError('tm/invalid-spec', `Disallowed package file in archive: ${rel}`)
  }
}

const unzipValidated = (bytes: Uint8Array): {rootPrefix: string; packageTree: CapabilityTree; archiveFiles: CapabilityTree} => {
  if (bytes.byteLength > LIMITS.maxZipBytes) throw new StoreError('tm/too-large', 'Zip archive exceeds compressed size limit')
  try {
    validateCentralDirectory(bytes)
    const names: string[] = []
    const seen = new Set<string>()
    let totalOriginal = 0
    unzipSync(bytes, {
      filter: (info: UnzipFileInfo): boolean => {
        const norm = normalizeEntryName(info.name)
        if (seen.has(norm)) throw new StoreError('tm/invalid-spec', `Duplicate zip entry path: ${norm}`)
        seen.add(norm)
        names.push(norm)
        if (info.originalSize > LIMITS.maxZipEntryBytes) throw new StoreError('tm/too-large', `Zip entry exceeds size limit: ${norm}`)
        totalOriginal += info.originalSize
        if (totalOriginal > LIMITS.maxZipUncompressedBytes) throw new StoreError('tm/too-large', 'Zip uncompressed total exceeds limit')
        return false
      },
    })
    const rootPrefix = findRootPrefix(names)
    validateArchivePaths(names, rootPrefix)
    const raw = unzipSync(bytes)
    const packageTree: CapabilityTree = {}
    const archiveFiles: CapabilityTree = {}
    let actualTotal = 0
    for (const [rawName, data] of Object.entries(raw)) {
      const fullName = normalizeEntryName(rawName)
      if (data.byteLength > LIMITS.maxZipEntryBytes) throw new StoreError('tm/too-large', `Extracted entry exceeds limit: ${fullName}`)
      actualTotal += data.byteLength
      if (actualTotal > LIMITS.maxZipUncompressedBytes) throw new StoreError('tm/too-large', 'Extracted archive exceeds size limit')
      const aRel = archiveRelOf(fullName, rootPrefix)
      if (aRel !== null) {
        archiveFiles[aRel] = data
      } else {
        const pRel = packageRelOf(fullName, rootPrefix)
        if (pRel !== null && !isDotPath(pRel)) packageTree[pRel] = data
      }
    }
    return {rootPrefix, packageTree, archiveFiles}
  } catch (err) {
    if (err instanceof StoreError) throw err
    throw new StoreError('tm/invalid-spec', 'Invalid zip archive')
  }
}

const parseJsonUnknown = (raw: string, label: string): unknown => {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new StoreError('tm/invalid-spec', `Invalid JSON in ${label}`)
  }
}

const parseJsonRecord = (raw: string, label: string): Record<string, unknown> => {
  const value = parseJsonUnknown(raw, label)
  if (!isRecord(value)) throw new StoreError('tm/invalid-spec', `Expected JSON object in ${label}`)
  return value
}

const parseJsonRecordArray = (raw: string, label: string): Record<string, unknown>[] => {
  const value = parseJsonUnknown(raw, label)
  if (!Array.isArray(value) || !value.every(isRecord)) throw new StoreError('tm/invalid-spec', `Expected JSON object array in ${label}`)
  return value
}

const entryText = (tree: CapabilityTree, rel: string): string | null => {
  const data = getEntry(tree, rel)
  return data === undefined ? null : decodeText(data)
}

const validatePackageTree = (tree: CapabilityTree): TeammateFrontMatter => {
  const tmBytes = getEntry(tree, 'TEAMMATE.md')
  if (tmBytes === undefined) throw new StoreError('tm/invalid-spec', 'Package is missing TEAMMATE.md')
  const {front} = parseTeammateMd(decodeText(tmBytes))
  parseResourcesYaml(entryText(tree, 'resources.yaml'))
  parsePermissionsYaml(entryText(tree, 'permissions.yaml'))
  const skillNames = new Set<string>()
  for (const rel of Object.keys(tree)) {
    if (!rel.startsWith('skills/')) continue
    const segs = rel.split('/')
    if (segs.length < 3) throw new StoreError('tm/invalid-spec', `Invalid skill path: ${rel}`)
    skillNames.add(segs[1])
  }
  for (const name of [...skillNames].sort()) {
    const skillMd = getEntry(tree, `skills/${name}/SKILL.md`)
    if (skillMd === undefined) throw new StoreError('tm/invalid-spec', `Skill ${name} is missing SKILL.md`)
    parseSkillMd(decodeText(skillMd), name)
  }
  assertAllowedTreePaths(tree)
  return front
}

const parseArchiveSidecar = (archiveFiles: CapabilityTree): Pick<ParsedArchive, 'manifestPresent' | 'versions' | 'versionMetas' | 'invocations'> => {
  const manifestRaw = getEntry(archiveFiles, MANIFEST_FILE)
  if (manifestRaw !== undefined) parseJsonRecord(decodeText(manifestRaw), MANIFEST_FILE)
  const vmRaw = getEntry(archiveFiles, VERSIONS_META_FILE)
  const versionMetas: Record<string, unknown>[] = vmRaw === undefined ? [] : parseJsonRecordArray(decodeText(vmRaw), VERSIONS_META_FILE)
  const invRaw = getEntry(archiveFiles, INVOCATIONS_FILE)
  const invList: Record<string, unknown>[] = invRaw === undefined ? [] : parseJsonRecordArray(decodeText(invRaw), INVOCATIONS_FILE)
  const versionTrees = new Map<string, CapabilityTree>()
  const versionMetaRaw = new Map<string, Uint8Array>()
  for (const key of Object.keys(archiveFiles)) {
    if (!key.startsWith(VERSIONS_PREFIX)) continue
    const rest = key.slice(VERSIONS_PREFIX.length)
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const label = rest.slice(0, slash)
    const sub = rest.slice(slash + 1)
    if (sub === 'meta.json') {
      versionMetaRaw.set(label, archiveFiles[key])
      continue
    }
    if (!sub.startsWith('tree/')) continue
    const rel = sub.slice('tree/'.length)
    const tree = versionTrees.get(label) ?? {}
    tree[rel] = archiveFiles[key]
    versionTrees.set(label, tree)
  }
  const labels = [...new Set([...versionTrees.keys(), ...versionMetaRaw.keys()])].sort()
  const versions: VersionArchiveEntry[] = labels.map((label, index) => {
    const metaRaw = versionMetaRaw.get(label)
    const meta: Record<string, unknown> = metaRaw !== undefined ? parseJsonRecord(decodeText(metaRaw), `snapshot meta ${label}`) : (versionMetas.at(index) ?? {})
    return {version: label, tree: versionTrees.get(label) ?? {}, meta}
  })
  return {manifestPresent: manifestRaw !== undefined || Object.keys(archiveFiles).length > 0, versions, versionMetas, invocations: invList as unknown as TaskInvocation[]}
}

const copyLocalResources = async (input: ExportBundleInput, exportedTree: CapabilityTree): Promise<ResourceEntry[]> => {
  const nextResources = input.resources.map(e => ({...e}))
  if (!input.includeResources) return nextResources
  let totalBytes = 0
  for (const entry of nextResources) {
    if (entry.kind === 'url' || entry.bundled) continue
    if (!RESOURCE_NAME_RE.test(entry.name)) throw new StoreError('tm/invalid-spec', `Invalid resource name: ${entry.name}`)
    const info = await statOrNull(entry.target)
    if (info === null) continue
    if (info.isDirectory()) {
      const files = await listRelativeFiles(entry.target)
      if (files.length > MAX_RESOURCE_FILES) throw new StoreError('tm/too-large', `Resource ${entry.name} has too many files`)
      let resourceBytes = 0
      for (const rel of files) {
        const st = await stat(join(entry.target, ...rel.split('/')))
        totalBytes += st.size
        resourceBytes += st.size
        if (resourceBytes > MAX_RESOURCE_BYTES || totalBytes > MAX_RESOURCE_TOTAL_BYTES) throw new StoreError('tm/too-large', `Resource size limit exceeded at ${entry.name}`)
        exportedTree[`resources/${entry.name}/${rel}`] = new Uint8Array(await readFile(join(entry.target, ...rel.split('/'))))
      }
      entry.target = `resources/${entry.name}/`
      entry.bundled = true
    }
    if (info.isFile()) {
      const baseName = basename(resolve(entry.target)).replace(CONTROL_GLOBAL_RE, '')
      totalBytes += info.size
      if (info.size > MAX_RESOURCE_BYTES || totalBytes > MAX_RESOURCE_TOTAL_BYTES) throw new StoreError('tm/too-large', `Resource size limit exceeded at ${entry.name}`)
      exportedTree[`resources/${entry.name}/${baseName}`] = new Uint8Array(await readFile(entry.target))
      entry.target = `resources/${entry.name}/${baseName}`
      entry.bundled = true
    }
  }
  return nextResources
}

export async function buildExportZip(input: ExportBundleInput): Promise<Uint8Array> {
  if (!isValidSlug(input.slug)) throw new StoreError('tm/invalid-request', `Invalid teammate slug: ${JSON.stringify(input.slug)}`)
  for (const rel of Object.keys(input.packageTree)) {
    if (!isSafeSegments(rel)) throw new StoreError('tm/invalid-spec', `Unsafe package path: ${rel}`)
  }
  const exportedTree: CapabilityTree = {}
  for (const [rel, data] of Object.entries(input.packageTree)) exportedTree[rel] = data
  const nextResources = await copyLocalResources(input, exportedTree)
  if (nextResources.length > 0 || Object.hasOwn(exportedTree, 'resources.yaml')) {
    exportedTree['resources.yaml'] = encodeText(serializeResourcesYaml(nextResources))
  }
  const zipEntries: Record<string, Uint8Array> = {}
  for (const rel of Object.keys(exportedTree).sort()) zipEntries[`${input.slug}/${rel}`] = exportedTree[rel]
  if (input.mode === 'archive') {
    zipEntries[`${ARCHIVE_DIR}${MANIFEST_FILE}`] = encodeText(JSON.stringify({format: 1, slug: input.slug, exportedAt: Date.now()}))
    for (const v of input.versions) {
      if (!isSemver(v.version)) throw new StoreError('tm/invalid-spec', `Invalid snapshot version: ${JSON.stringify(v.version)}`)
      for (const rel of Object.keys(v.tree)) {
        if (!isSafeSegments(rel)) throw new StoreError('tm/invalid-spec', `Unsafe snapshot path: ${rel}`)
        zipEntries[`${ARCHIVE_DIR}${VERSIONS_PREFIX}${v.version}/tree/${rel}`] = v.tree[rel]
      }
      zipEntries[`${ARCHIVE_DIR}${VERSIONS_PREFIX}${v.version}/meta.json`] = encodeText(JSON.stringify(v.meta))
    }
    zipEntries[`${ARCHIVE_DIR}${VERSIONS_META_FILE}`] = encodeText(JSON.stringify(input.versions.map(v => v.meta)))
    zipEntries[`${ARCHIVE_DIR}${INVOCATIONS_FILE}`] = encodeText(JSON.stringify(input.invocations))
  }
  return zipSync(zipEntries)
}

export const parseZipBundle = (bytes: Uint8Array): Promise<ParsedArchive> =>
  Promise.resolve().then(() => {
    const {rootPrefix, packageTree, archiveFiles} = unzipValidated(bytes)
    const front = validatePackageTree(packageTree)
    return {slug: front.name, rootPrefix, packageTree, ...parseArchiveSidecar(archiveFiles)}
  })

export async function extractBundleToFolder(parsed: ParsedArchive, destDir: string): Promise<void> {
  if (destDir.trim() === '') throw new StoreError('tm/invalid-request', 'Destination folder must be non-empty')
  for (const rel of Object.keys(parsed.packageTree)) {
    if (!isSafeSegments(rel)) throw new StoreError('tm/invalid-spec', `Unsafe package path: ${rel}`)
  }
  for (const v of parsed.versions) {
    if (!isSafeLabel(v.version)) throw new StoreError('tm/invalid-spec', `Unsafe version label: ${v.version}`)
    for (const rel of Object.keys(v.tree)) {
      if (!isSafeSegments(rel)) throw new StoreError('tm/invalid-spec', `Unsafe snapshot path: ${rel}`)
    }
  }
  await syncWorkingDir(destDir, parsed.packageTree)
  if (parsed.manifestPresent) {
    const root = join(destDir, '.tm-archive')
    await atomicWriteBytes(join(root, MANIFEST_FILE), encodeText(JSON.stringify({format: 1, slug: parsed.slug, exportedAt: Date.now()})))
    await atomicWriteBytes(join(root, VERSIONS_META_FILE), encodeText(JSON.stringify(parsed.versionMetas)))
    await atomicWriteBytes(join(root, INVOCATIONS_FILE), encodeText(JSON.stringify(parsed.invocations)))
    for (const v of parsed.versions) {
      const vDir = join(root, 'versions', v.version)
      await atomicWriteBytes(join(vDir, 'meta.json'), encodeText(JSON.stringify(v.meta)))
      for (const rel of Object.keys(v.tree)) {
        await atomicWriteBytes(join(vDir, 'tree', ...rel.split('/')), v.tree[rel])
      }
    }
  }
}

export async function readHostFolderBundle(folderPath: string, pluginDataRoot?: string): Promise<{slug: string; packageTree: CapabilityTree}> {
  if (folderPath.trim() === '') throw new StoreError('tm/invalid-request', 'Folder path must be non-empty')
  const resolvedFolder = resolve(folderPath)
  if (pluginDataRoot !== undefined && isPathInside(resolve(pluginDataRoot), resolvedFolder)) {
    throw new StoreError('tm/conflict-path', 'Host folder cannot be inside the plugin data root')
  }
  const info = await statOrNull(resolvedFolder)
  if (info === null) throw new StoreError('tm/not-found', `Host folder does not exist: ${folderPath}`)
  if (!info.isDirectory()) throw new StoreError('tm/invalid-spec', `Host folder path is not a directory: ${folderPath}`)
  if (pluginDataRoot !== undefined) {
    const dataRoot = resolve(pluginDataRoot)
    const realFolder = await realpath(resolvedFolder)
    const rootStat = await statOrNull(dataRoot)
    const realRoot = rootStat === null ? dataRoot : await realpath(dataRoot)
    if (isPathInside(realRoot, realFolder)) throw new StoreError('tm/conflict-path', 'Host folder realpath is inside plugin data root')
  }
  const tree: CapabilityTree = {}
  for (const rel of await listRelativeFiles(resolvedFolder)) {
    if (isAllowedPackagePath(rel)) tree[rel] = new Uint8Array(await readFile(join(resolvedFolder, ...rel.split('/'))))
  }
  const front = validatePackageTree(tree)
  return {slug: front.name, packageTree: tree}
}
