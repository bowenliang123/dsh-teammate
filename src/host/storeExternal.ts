import {errorCode, errorMessage} from './errors'
import {hashTree, readTreeFromDir, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from './fsTree'
import {bumpPatch, isValidSlug, makeUniqueVersion} from './paths'
import {isAllowedPackagePath, parseContextFileName, parsePermissionsYaml, parsePromptContent, parseResourcesYaml, parseSkillMd, parseTeammateMd, promptFileInfo, validateAvatar} from './spec'
import {emitChange, isDir, isFile, listVersionKeys, pathsFor, readSnapshotMeta, readSnapshotTree, treeText, type SnapshotMeta, type StoreContext} from './storeCore'
import {replaceFrontMatterFields} from './yamlDoc'

export const MAX_WORKING_TREE_WARNINGS = 20

export type WorkingTreeValidation = {ok: true; slug: string} | {ok: false; message: string}

export interface ExternalEditStoreFace {
  getContext(): StoreContext
  runExclusiveSlug<T>(slug: string, fn: () => Promise<T>): Promise<T>
  rebuildReadModel(): Promise<void>
}

export interface ExternalEditDeps {
  readTree?: (dir: string) => Promise<CapabilityTree>
}

interface ExternalEditState {
  reportedInvalid: Map<string, string>
}

const encoder = new TextEncoder()
const stateByContext = new WeakMap<StoreContext, ExternalEditState>()

const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(errorMessage(err)))

const stateFor = (ctx: StoreContext): ExternalEditState => {
  const existing = stateByContext.get(ctx)
  if (existing !== undefined) return existing
  const created: ExternalEditState = {reportedInvalid: new Map()}
  stateByContext.set(ctx, created)
  return created
}

const validatePromptEntry = (rel: string, text: string, warnings: string[]): void => {
  const segs = rel.split('/')
  if (segs.length !== 2 || (promptFileInfo(rel) === null && parseContextFileName(rel) === null)) {
    warnings.push(`Invalid prompt file name: ${rel}`)
    return
  }
  parsePromptContent(rel, text, 1000)
}

const validateContextEntry = (rel: string, warnings: string[]): void => {
  const segs = rel.split('/')
  if (segs.length !== 2 || parseContextFileName(rel) === null) {
    warnings.push(`Invalid context file name: ${rel}`)
  }
}

const validateSkillEntry = (rel: string, text: string, warnings: string[]): void => {
  const segsCheck = rel.split('/')
  if (segsCheck.some(seg => seg === '' || seg.startsWith('.'))) {
    warnings.push(`Invalid skill file path: ${rel}`)
    return
  }
  if (!rel.endsWith('/SKILL.md')) return
  const segs = rel.split('/')
  if (segs.length !== 3) {
    warnings.push(`Invalid skill file path: ${rel}`)
    return
  }
  try {
    parseSkillMd(text, segs[1])
  } catch (err) {
    warnings.push(errorMessage(err))
  }
}

const validatePackageEntry = (rel: string, text: string, warnings: string[]): void => {
  if (rel.startsWith('prompts/')) {
    validatePromptEntry(rel, text, warnings)
    return
  }
  if (rel.startsWith('context/')) {
    validateContextEntry(rel, warnings)
    return
  }
  if (rel.startsWith('skills/')) {
    validateSkillEntry(rel, text, warnings)
    return
  }
  if (!isAllowedPackagePath(rel)) warnings.push(`Disallowed package file path: ${rel}`)
}

export function collectWorkingTreeWarnings(tree: CapabilityTree, expectedSlug?: string): string[] {
  const warnings: string[] = []
  const rawTm = treeText(tree, 'TEAMMATE.md')
  if (rawTm === null) {
    warnings.push('TEAMMATE.md is missing from the working tree')
  } else {
    try {
      const {front} = parseTeammateMd(rawTm)
      if (expectedSlug !== undefined && front.name !== expectedSlug) {
        warnings.push(`TEAMMATE.md name ${front.name} does not match folder slug ${expectedSlug}`)
      }
    } catch (err) {
      warnings.push(errorMessage(err))
    }
  }
  try {
    parseResourcesYaml(treeText(tree, 'resources.yaml'))
  } catch (err) {
    warnings.push(errorMessage(err))
  }
  try {
    parsePermissionsYaml(treeText(tree, 'permissions.yaml'))
  } catch (err) {
    warnings.push(errorMessage(err))
  }
  for (const rel of Object.keys(tree).sort()) {
    if (rel === 'avatar.svg') {
      try {
        validateAvatar(tree[rel])
      } catch (err) {
        warnings.push(errorMessage(err))
      }
      continue
    }
    validatePackageEntry(rel, treeText(tree, rel) ?? '', warnings)
  }
  return warnings.slice(0, MAX_WORKING_TREE_WARNINGS)
}

export function validateWorkingTree(tree: CapabilityTree): WorkingTreeValidation {
  const warnings = collectWorkingTreeWarnings(tree)
  if (warnings.length > 0) return {ok: false, message: warnings.at(0) ?? 'Invalid teammate working tree'}
  const {front} = parseTeammateMd(treeText(tree, 'TEAMMATE.md') ?? '')
  return {ok: true, slug: front.name}
}

const committedHashFor = async (ctx: StoreContext, slug: string): Promise<string | null> => {
  const versions = await listVersionKeys(ctx, slug)
  const latest = versions.at(-1)
  if (latest === undefined) return null
  const meta = await readSnapshotMeta(ctx, slug, latest)
  if (meta.treeHash !== undefined) return meta.treeHash
  const snapTree = await readSnapshotTree(ctx, slug, latest)
  if (snapTree === null) return null
  return hashTree(snapTree)
}

const publishExternalTree = async (ctx: StoreContext, store: ExternalEditStoreFace, slug: string, tree: CapabilityTree): Promise<void> => {
  const p = pathsFor(ctx)
  const rawTm = treeText(tree, 'TEAMMATE.md') ?? ''
  const {front} = parseTeammateMd(rawTm)
  const versions = await listVersionKeys(ctx, slug)
  const existing = new Set(versions)
  let committedBase: string | null = null
  for (const v of versions) {
    if (await isFile(p.versionMetaFile(slug, v))) committedBase = v
  }
  const baseVersion = committedBase ?? front.version
  const nextVersion = makeUniqueVersion(bumpPatch(baseVersion), existing)
  const nextRawTm = replaceFrontMatterFields(rawTm, {name: slug, version: nextVersion}, [])
  parseTeammateMd(nextRawTm)
  const nextTree: CapabilityTree = {...tree, 'TEAMMATE.md': encoder.encode(nextRawTm)}
  const meta: SnapshotMeta = {version: nextVersion, createdAt: ctx.now(), note: 'External working-tree edit', origin: 'external', treeHash: hashTree(nextTree)}
  await writeSnapshotDir(p.versionDir(slug, nextVersion), nextTree, meta)
  await syncWorkingDir(p.teammateDir(slug), nextTree)
  await store.rebuildReadModel()
  ctx.readModel.validationWarnings.delete(slug)
  emitChange(ctx, ['teammates', 'versions'], slug)
}

export async function handleExternalWorkingEdit(store: ExternalEditStoreFace, slug: string, deps: ExternalEditDeps = {}): Promise<void> {
  if (!isValidSlug(slug)) return
  const ctx = store.getContext()
  const state = stateFor(ctx)
  const dir = pathsFor(ctx).teammateDir(slug)
  await store.runExclusiveSlug(slug, async () => {
    if (!(await isDir(dir))) {
      state.reportedInvalid.delete(slug)
      return
    }
    const readTree = deps.readTree ?? readTreeFromDir
    let tree: CapabilityTree
    try {
      tree = await readTree(dir)
    } catch (err) {
      if (errorCode(err) === 'ENOENT') return
      throw toError(err)
    }
    const hash = hashTree(tree)
    const committedHash = await committedHashFor(ctx, slug)
    if (committedHash !== null && hash === committedHash) {
      state.reportedInvalid.delete(slug)
      const hadWarnings = ctx.readModel.validationWarnings.delete(slug)
      if (hadWarnings) emitChange(ctx, ['teammates'], slug)
      return
    }
    if (state.reportedInvalid.get(slug) === hash) return
    const warnings = collectWorkingTreeWarnings(tree, slug)
    if (warnings.length > 0) {
      state.reportedInvalid.set(slug, hash)
      ctx.readModel.validationWarnings.set(slug, warnings)
      emitChange(ctx, ['teammates'], slug)
      return
    }
    await publishExternalTree(ctx, store, slug, tree)
  })
}
