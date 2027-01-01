import {randomUUID} from 'node:crypto'
import {mkdir, readFile, realpath, rename, stat} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {INITIAL_VERSION} from '../shared/constants'
import type {ImportResult, TaskInvocation, TeammateFrontMatter} from '../shared/types'
import {buildExportZip, extractBundleToFolder, parseZipBundle, readHostFolderBundle, type ParsedArchive, type VersionArchiveEntry} from './archive'
import {StoreError} from './errors'
import {hashTree, removeDir, removeQuietly, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from './fsTree'
import {bumpPatch, compareSemver, isPathInside, isSemver, makeUniqueSlug, makeUniqueVersion, normalizeRelPath} from './paths'
import {isAllowedPackagePath, parsePermissionsYaml, parseResourcesYaml, parseTeammateMd} from './spec'
import type {TeammateStore} from './store'
import {
  acquireSlugLock,
  assertSlug,
  emitChange,
  existingSlugs,
  isDir,
  isPathPresent,
  isSafeId,
  listVersionKeys,
  pathsFor,
  readSnapshotMeta,
  readSnapshotTree,
  treeText,
  type SnapshotMeta,
} from './storeCore'
import {replaceFrontMatterFields} from './yamlDoc'

export interface CapabilityImportInput {
  slug: string
  tree: CapabilityTree
  version?: string
  conflictPolicy: 'rename' | 'overwrite'
  overwriteConfirmed?: boolean
}

export interface ArchiveImportOptions {
  conflictPolicy?: 'rename' | 'overwrite'
  overwriteConfirmed?: boolean
  restoreArchive?: boolean
  now?: () => number
}

export interface HostFolderImportRequest {
  path: string
  conflictPolicy?: 'rename' | 'overwrite'
  overwriteConfirmed?: boolean
}

export interface HostFolderExportRequest {
  slug: string
  targetDir: string
  mode?: 'package' | 'archive'
  includeResources?: boolean
  overwriteConfirmed?: boolean
}

const encoder = new TextEncoder()

const MIME_BY_EXT = new Map<string, string>([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

const extOf = (rel: string): string => {
  const slash = rel.lastIndexOf('/')
  const dot = rel.lastIndexOf('.')
  return dot > slash ? rel.slice(dot).toLowerCase() : ''
}

const assertValidTree = (tree: CapabilityTree): TeammateFrontMatter => {
  for (const rel of Object.keys(tree)) {
    if (!isAllowedPackagePath(rel)) throw new StoreError('tm/invalid-spec', `Disallowed package path: ${rel}`)
  }
  const rawTm = treeText(tree, 'TEAMMATE.md')
  if (rawTm === null) throw new StoreError('tm/invalid-spec', 'Package is missing TEAMMATE.md')
  const {front} = parseTeammateMd(rawTm)
  parseResourcesYaml(treeText(tree, 'resources.yaml'))
  parsePermissionsYaml(treeText(tree, 'permissions.yaml'))
  return front
}

const resolveRequestedVersion = (requested: string | undefined, fallback: string): string => {
  if (requested !== undefined && !isSemver(requested)) throw new StoreError('tm/invalid-request', `Invalid semver version: ${JSON.stringify(requested)}`)
  return requested ?? fallback
}

const buildVersionTree = (sourceTree: CapabilityTree, slug: string, version: string): CapabilityTree => {
  const rawTm = treeText(sourceTree, 'TEAMMATE.md') ?? ''
  const nextRaw = replaceFrontMatterFields(rawTm, {name: slug, version}, [])
  parseTeammateMd(nextRaw)
  return {...sourceTree, 'TEAMMATE.md': encoder.encode(nextRaw)}
}

const makeSnapshotMeta = (version: string, tree: CapabilityTree, createdAt: number, note: string, origin: string, originalVersion?: string): SnapshotMeta => ({
  version,
  createdAt,
  note,
  origin,
  ...(originalVersion !== undefined && originalVersion !== version ? {originalVersion} : {}),
  treeHash: hashTree(tree),
})

function maxSemverOf(versions: Iterable<string>): string | null {
  let max: string | null = null
  for (const v of versions) {
    if (!isSemver(v)) continue
    if (max === null || compareSemver(v, max) > 0) max = v
  }
  return max
}

function nextVersionAboveMax(baseVersion: string, used: ReadonlySet<string>): string {
  const highest = maxSemverOf(used) ?? baseVersion
  let candidate = bumpPatch(highest)
  while (used.has(candidate)) candidate = bumpPatch(candidate)
  return candidate
}

function higherVersionEntry(list: readonly {version: string; tree: CapabilityTree}[]): {version: string; tree: CapabilityTree} | null {
  let best: {version: string; tree: CapabilityTree} | null = null
  for (const item of list) {
    if (best === null || compareSemver(item.version, best.version) > 0) best = item
  }
  return best
}

export async function importCapabilityTree(store: TeammateStore, input: CapabilityImportInput): Promise<{slug: string; version: string}> {
  assertSlug(input.slug)
  const front = assertValidTree(input.tree)
  const ctx = store.getContext()
  const p = pathsFor(ctx)
  const baseVersion = resolveRequestedVersion(input.version, front.version)
  const writeAtSlug = (targetSlug: string): Promise<{slug: string; version: string}> =>
    acquireSlugLock(ctx, targetSlug, async () => {
      const used = new Set(await listVersionKeys(ctx, targetSlug))
      const version = makeUniqueVersion(baseVersion, used)
      const nextTree = buildVersionTree(input.tree, targetSlug, version)
      const meta = makeSnapshotMeta(version, nextTree, ctx.now(), 'Imported package', 'import')
      await writeSnapshotDir(p.versionDir(targetSlug, version), nextTree, meta)
      await syncWorkingDir(p.teammateDir(targetSlug), nextTree)
      await store.rebuildReadModel()
      emitChange(ctx, ['teammates', 'versions'], targetSlug)
      return {slug: targetSlug, version}
    })
  const existing = await existingSlugs(ctx)
  const taken = existing.has(input.slug) || (await isDir(p.teammateDir(input.slug)))
  if (!taken) return writeAtSlug(input.slug)
  if (input.conflictPolicy === 'overwrite') {
    if (!input.overwriteConfirmed) {
      throw new StoreError('tm/slug-exists', `Teammate slug already exists (overwrite requires overwriteConfirmed): ${input.slug}`)
    }
    return writeAtSlug(input.slug)
  }
  return ctx.mutex.runExclusive('store:slug-alloc', async () => {
    const current = await existingSlugs(ctx)
    const newSlug = makeUniqueSlug(input.slug, current, ctx.rand)
    return writeAtSlug(newSlug)
  })
}

const nextInvocationId = (rawId: unknown, existingIds: Set<string>, rand: () => string): string => {
  let candidate =
    typeof rawId === 'string' && isSafeId(rawId)
      ? rawId
      : `inv-${rand()
          .replace(/[^A-Za-z0-9_-]/g, '')
          .slice(0, 24)}`
  while (existingIds.has(candidate) || !isSafeId(candidate)) {
    candidate = `inv-${rand()
      .replace(/[^A-Za-z0-9_-]/g, '')
      .slice(0, 24)}-${existingIds.size}`
  }
  existingIds.add(candidate)
  return candidate
}

export async function importArchiveBundle(store: TeammateStore, parsed: ParsedArchive, opts: ArchiveImportOptions = {}): Promise<ImportResult> {
  const ctx = store.getContext()
  const p = pathsFor(ctx)
  const policy = opts.conflictPolicy ?? 'rename'
  const restore = opts.restoreArchive !== false
  const now = opts.now ?? (() => ctx.now())
  if (!restore || !parsed.manifestPresent) {
    return importCapabilityTree(store, {
      slug: parsed.slug,
      tree: parsed.packageTree,
      conflictPolicy: policy,
      ...(opts.overwriteConfirmed !== undefined ? {overwriteConfirmed: opts.overwriteConfirmed} : {}),
    })
  }
  const packageTm = treeText(parsed.packageTree, 'TEAMMATE.md')
  if (packageTm === null) throw new StoreError('tm/invalid-spec', 'Archive package is missing TEAMMATE.md')
  const packageFront = parseTeammateMd(packageTm).front
  const baseSlug = packageFront.name
  assertSlug(baseSlug)
  const existing = await existingSlugs(ctx)
  const taken = existing.has(baseSlug) || (await isDir(p.teammateDir(baseSlug)))
  if (taken && policy === 'overwrite' && !opts.overwriteConfirmed) {
    throw new StoreError('tm/slug-exists', `Teammate slug already exists (overwrite requires overwriteConfirmed): ${baseSlug}`)
  }
  const executeRestore = (targetSlug: string): Promise<ImportResult> =>
    acquireSlugLock(ctx, targetSlug, async () => {
      const usedVersions = new Set(await listVersionKeys(ctx, targetSlug))
      const prevMaxVersion = maxSemverOf(usedVersions)
      const existingHashes = new Map<string, string>()
      for (const v of usedVersions) {
        const meta = await readSnapshotMeta(ctx, targetSlug, v)
        if (meta.treeHash !== undefined) existingHashes.set(v, meta.treeHash)
        else {
          const snapTree = await readSnapshotTree(ctx, targetSlug, v)
          if (snapTree !== null) existingHashes.set(v, hashTree(snapTree))
        }
      }
      const sorted = [...parsed.versions].sort((a, b) => compareSemver(isSemver(a.version) ? a.version : INITIAL_VERSION, isSemver(b.version) ? b.version : INITIAL_VERSION))
      const versionMap = new Map<string, string>()
      const restored: Array<{version: string; tree: CapabilityTree}> = []
      for (const entry of sorted) {
        const baseV = isSemver(entry.version) ? entry.version : INITIAL_VERSION
        const sourceTree = Object.hasOwn(entry.tree, 'TEAMMATE.md') ? entry.tree : {...parsed.packageTree, ...entry.tree}
        const candidateBaseTree = buildVersionTree(sourceTree, targetSlug, baseV)
        const existingHash = existingHashes.get(baseV)
        if (usedVersions.has(baseV) && existingHash !== undefined && existingHash === hashTree(candidateBaseTree)) {
          const mapped = baseV
          versionMap.set(entry.version, mapped)
          const reuseTree = (await readSnapshotTree(ctx, targetSlug, baseV)) ?? candidateBaseTree
          restored.push({version: mapped, tree: reuseTree})
          continue
        }
        const mapped = usedVersions.has(baseV) ? nextVersionAboveMax(baseV, usedVersions) : makeUniqueVersion(baseV, usedVersions)
        usedVersions.add(mapped)
        versionMap.set(entry.version, mapped)
        const nextTree = buildVersionTree(sourceTree, targetSlug, mapped)
        const createdAt = typeof entry.meta.createdAt === 'number' ? entry.meta.createdAt : now()
        const note = typeof entry.meta.note === 'string' ? entry.meta.note : ''
        const origin = typeof entry.meta.origin === 'string' ? entry.meta.origin : 'archive'
        const snapMeta = makeSnapshotMeta(mapped, nextTree, createdAt, note, origin, baseV)
        await writeSnapshotDir(p.versionDir(targetSlug, mapped), nextTree, snapMeta)
        restored.push({version: mapped, tree: nextTree})
      }
      const bestRestored = higherVersionEntry(restored)
      let activeVersion: string
      let activeTree: CapabilityTree
      const prevMaxTree = prevMaxVersion !== null ? await readSnapshotTree(ctx, targetSlug, prevMaxVersion) : null
      if (prevMaxVersion !== null && prevMaxTree !== null && (bestRestored === null || compareSemver(prevMaxVersion, bestRestored.version) > 0)) {
        activeVersion = prevMaxVersion
        activeTree = prevMaxTree
      } else if (bestRestored !== null) {
        activeVersion = bestRestored.version
        activeTree = bestRestored.tree
      } else {
        activeVersion = makeUniqueVersion(packageFront.version, usedVersions)
        usedVersions.add(activeVersion)
        activeTree = buildVersionTree(parsed.packageTree, targetSlug, activeVersion)
        await writeSnapshotDir(p.versionDir(targetSlug, activeVersion), activeTree, makeSnapshotMeta(activeVersion, activeTree, now(), 'Imported package', 'import'))
      }
      await syncWorkingDir(p.teammateDir(targetSlug), activeTree)
      await store.rebuildReadModel()
      const existingInvIds = new Set<string>()
      for (const prev of await store.listInvocationsFromDisk({tmSlug: targetSlug})) existingInvIds.add(prev.id)
      for (const inv of parsed.invocations) {
        const id = nextInvocationId(inv.id, existingInvIds, ctx.rand)
        const mappedVer = versionMap.get(inv.tmVersion) ?? activeVersion
        const nextInv: TaskInvocation = {...inv, id, tmSlug: targetSlug, tmVersion: mappedVer, updatedAt: now()}
        await store.saveInvocation(nextInv)
      }
      emitChange(ctx, ['teammates', 'versions', 'tasks'], targetSlug)
      return {slug: targetSlug, version: activeVersion}
    })
  if (taken && policy === 'rename') {
    return ctx.mutex.runExclusive('store:slug-alloc', async () => {
      const current = await existingSlugs(ctx)
      return executeRestore(makeUniqueSlug(baseSlug, current, ctx.rand))
    })
  }
  return executeRestore(baseSlug)
}

export async function importFromHostFolder(store: TeammateStore, req: HostFolderImportRequest): Promise<ImportResult> {
  const bundle = await readHostFolderBundle(req.path, store.getRootDir())
  return importCapabilityTree(store, {
    slug: bundle.slug,
    tree: bundle.packageTree,
    conflictPolicy: req.conflictPolicy ?? 'rename',
    ...(req.overwriteConfirmed !== undefined ? {overwriteConfirmed: req.overwriteConfirmed} : {}),
  })
}

export async function getExportZip(store: TeammateStore, slug: string, mode: 'package' | 'archive', includeResources: boolean): Promise<Uint8Array> {
  assertSlug(slug)
  const ctx = store.getContext()
  const packageTree = await store.getActiveTree(slug)
  const resources = parseResourcesYaml(treeText(packageTree, 'resources.yaml'))
  const versions: VersionArchiveEntry[] = []
  let invocations: TaskInvocation[] = []
  if (mode === 'archive') {
    for (const ver of await listVersionKeys(ctx, slug)) {
      const tree = await readSnapshotTree(ctx, slug, ver)
      if (tree !== null) versions.push({version: ver, tree, meta: {...(await readSnapshotMeta(ctx, slug, ver))}})
    }
    invocations = await store.listInvocationsFromDisk({tmSlug: slug})
  }
  return buildExportZip({slug, mode, includeResources, packageTree, resources, versions, invocations})
}

export async function exportToHostFolder(store: TeammateStore, req: HostFolderExportRequest): Promise<{path: string}> {
  assertSlug(req.slug)
  if (req.targetDir.trim() === '') throw new StoreError('tm/invalid-request', 'Target directory must be non-empty')
  const mode = req.mode ?? 'package'
  const includeResources = req.includeResources ?? false
  const rootDir = resolve(store.getRootDir())
  const targetRoot = resolve(req.targetDir)
  if (isPathInside(rootDir, targetRoot)) throw new StoreError('tm/conflict-path', 'Export target cannot be inside plugin data root')
  const destDir = join(targetRoot, req.slug)
  const destExists = await isPathPresent(destDir)
  if (destExists && req.overwriteConfirmed !== true) {
    throw new StoreError('tm/conflict-path', `Export target already exists: ${destDir}`)
  }
  const ctx = store.getContext()
  const stageDir = pathsFor(ctx).stagingDir(`export-${randomUUID().replace(/-/g, '').slice(0, 16)}`)
  try {
    const zipBytes = await getExportZip(store, req.slug, mode, includeResources)
    const parsed = await parseZipBundle(zipBytes)
    await mkdir(targetRoot, {recursive: true})
    await extractBundleToFolder(parsed, stageDir)
    if (destExists) await removeDir(destDir)
    await rename(stageDir, destDir)
  } finally {
    await removeQuietly(stageDir)
  }
  return {path: destDir}
}

export async function readAssetBytes(store: TeammateStore, slug: string, relPath: string, version?: string): Promise<{data: Uint8Array; mime: string} | null> {
  assertSlug(slug)
  const norm = normalizeRelPath(relPath)
  const mime = MIME_BY_EXT.get(extOf(norm))
  if (mime === undefined) throw new StoreError('tm/invalid-request', `Unsupported asset extension: ${norm}`)
  if (version !== undefined && !isSemver(version)) {
    throw new StoreError('tm/invalid-request', `Invalid asset version: ${JSON.stringify(version)}`)
  }
  const p = pathsFor(store.getContext())
  const baseDir = version !== undefined ? p.versionTreeDir(slug, version) : p.teammateDir(slug)
  const candidate = resolve(baseDir, norm)
  let realBase: string
  let realFile: string
  try {
    realBase = await realpath(baseDir)
    realFile = await realpath(candidate)
  } catch (err) {
    void err
    return null
  }
  if (!isPathInside(realBase, realFile)) throw new StoreError('tm/invalid-request', 'Asset realpath escapes teammate root')
  const info = await stat(realFile)
  if (!info.isFile()) return null
  const data = new Uint8Array(await readFile(realFile))
  return {data, mime}
}
