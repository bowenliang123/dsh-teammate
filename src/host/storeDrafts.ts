import {basename} from 'node:path'
import {INITIAL_VERSION, LIMITS} from '../shared/constants'
import type {DraftDetailDto, DraftMeta, DraftSummary, SessionBinding, UnitTarget} from '../shared/types'
import {StoreError} from './errors'
import {hashTree, removeDir, syncWorkingDir, writeSnapshotDir, type CapabilityTree} from './fsTree'
import {bumpMinor, compareSemver, dedupeSortStrings, isSemver, isValidSlug} from './paths'
import {resolveSessionRole} from './role'
import {assertAllowedTreePaths, isAllowedPackagePath, parseContextFileName, parseTeammateMd, promptFileInfo} from './spec'
import {
  acquireDraftLock,
  acquireSessionLock,
  acquireSlugLock,
  assertSafeId,
  emitChange,
  existingSlugs,
  isDir,
  isFile,
  isSafeId,
  listDraftMetaFiles,
  listJsonFiles,
  listVersionKeys,
  loadDraftBundle,
  loadSessionBinding,
  pathsFor,
  readActiveVersionMeta,
  requireWorkingTree,
  saveDraftBundle,
  saveSessionBinding,
  treeText,
  type DraftBundle,
  type SnapshotMeta,
  type StoreContext,
} from './storeCore'
import {computeDraftSummary, getDraftDetail, refreshMemberSummaryInModel, sessionBindingFor} from './storeRecords'
import {applyOverlay, applyOverlaySubset, canonicalEqual, extractUnit, findPromptPath, parseUnitKey, pathToOverlayUpdate, starterTree} from './units'
import {replaceFrontMatterFields} from './yamlDoc'

const encoder = new TextEncoder()
const enc = (s: string): Uint8Array => encoder.encode(s)

export interface DraftWriteSummary {
  draftId: string
  title: string
  tmSlug: string
  changedLabels: string[]
  itemCount: number
  added: number
  removed: number
  paths: string[]
}

export interface DraftAcceptResult {
  version: string
  remainingChangeCount: number
  draftDeleted: boolean
  tmSlug: string
  slug: string
}

const hasActiveInModel =
  (ctx: StoreContext) =>
  (slug: string): boolean =>
    ctx.readModel.teammates.has(slug)

export function assertDraftSizeLimits(targetTree: CapabilityTree, maxTotalBytes: number = LIMITS.maxDraftBytes): void {
  let total = 0
  for (const bytes of Object.values(targetTree)) total += bytes.byteLength
  if (total > maxTotalBytes) throw new StoreError('tm/too-large', `Draft target exceeds size limit: ${total} > ${maxTotalBytes}`)
}

function resolveDraftTitle(draftTitle: string | undefined, fallback: string): string {
  const t = draftTitle?.trim() ?? ''
  if (t !== '') return t
  return fallback !== '' ? fallback : 'Untitled draft'
}

async function allocateDraftId(ctx: StoreContext): Promise<string> {
  const base = `draft-${
    ctx
      .rand()
      .replace(/[^A-Za-z0-9-]/g, '')
      .slice(0, 24) || 'new'
  }`
  let candidate = base
  let n = 2
  while (await isFile(pathsFor(ctx).draftMetaFile(candidate))) {
    candidate = `${base}-${n}`
    n += 1
  }
  return candidate
}

async function ensureDraftBundleForSession(ctx: StoreContext, binding: SessionBinding, draftTitle?: string): Promise<DraftBundle> {
  if (binding.activeDraftId !== null) {
    const existing = await loadDraftBundle(ctx, binding.activeDraftId)
    if (existing !== null) return {meta: {...existing.meta, title: resolveDraftTitle(draftTitle, existing.meta.title), updatedAt: ctx.now()}, overlay: existing.overlay}
  }
  const kind = binding.purpose === 'create' ? 'create' : 'train'
  const activeMeta = kind === 'train' ? await readActiveVersionMeta(ctx, binding.tmSlug) : null
  const now = ctx.now()
  return {
    meta: {
      id: await allocateDraftId(ctx),
      kind,
      tmSlug: binding.tmSlug,
      title: resolveDraftTitle(draftTitle, binding.title),
      sourceSessionId: binding.sessionId,
      sourceSessionTitle: binding.title,
      baseVersion: kind === 'create' ? null : (activeMeta?.front.version ?? null),
      createdAt: now,
      updatedAt: now,
    },
    overlay: {},
  }
}

async function requireTrainingBinding(ctx: StoreContext, sessionId: string): Promise<SessionBinding> {
  const binding = await sessionBindingFor(ctx, sessionId)
  if (binding === null) throw new StoreError('tm/not-found', `Session is not registered: ${sessionId}`)
  const role = resolveSessionRole(binding, ctx.readModel.modes.get(sessionId) ?? 'auto', hasActiveInModel(ctx))
  if (role.kind !== 'training') throw new StoreError('tm/invalid-request', `Draft tools require an active training session: ${sessionId}`)
  return binding
}

async function saveDraftAndBinding(ctx: StoreContext, bundle: DraftBundle, binding: SessionBinding): Promise<DraftSummary> {
  await saveDraftBundle(ctx, bundle)
  await saveSessionBinding(ctx, {...binding, activeDraftId: bundle.meta.id, lastActivityAt: ctx.now()})
  const summary = await computeDraftSummary(ctx, bundle)
  ctx.readModel.draftSummaries.set(bundle.meta.id, summary)
  return summary
}

function withOptionalDraftLock<T>(ctx: StoreContext, draftId: string | null, fn: () => Promise<T>): Promise<T> {
  if (draftId === null) return fn()
  return acquireDraftLock(ctx, draftId, fn)
}

function withSortedSessionLocks<T>(ctx: StoreContext, sessionIds: readonly string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(sessionIds)].filter(isSafeId).sort()
  let body: () => Promise<T> = fn
  for (const sid of [...sorted].reverse()) {
    const inner = body
    body = () => acquireSessionLock(ctx, sid, inner)
  }
  return body()
}

async function withTrainingSessionDraftLock<T>(ctx: StoreContext, sessionId: string, fn: (binding: SessionBinding) => Promise<T>): Promise<T> {
  assertSafeId(sessionId)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const pre = await sessionBindingFor(ctx, sessionId)
    const preDraftId = pre?.activeDraftId ?? null
    const preBundle = preDraftId !== null ? await loadDraftBundle(ctx, preDraftId) : null
    const slugHint = preBundle !== null ? preBundle.meta.tmSlug : (pre?.tmSlug ?? '')
    const outcome = await withDraftSlugLock(ctx, slugHint, () =>
      withOptionalDraftLock(ctx, preDraftId, () =>
        withSortedSessionLocks(ctx, [sessionId], async () => {
          const fresh = await requireTrainingBinding(ctx, sessionId)
          if (fresh.activeDraftId !== preDraftId) return {retry: true as const}
          return {retry: false as const, value: await fn(fresh)}
        }),
      ),
    )
    if (!outcome.retry) return outcome.value
  }
  throw new StoreError('tm/conflict-path', `Concurrent draft state changes prevented session update: ${sessionId}`)
}

export function ensureActiveDraftForSession(ctx: StoreContext, sessionId: string, draftTitle?: string): Promise<DraftMeta> {
  assertSafeId(sessionId)
  return withTrainingSessionDraftLock(ctx, sessionId, async binding => {
    const bundle = await ensureDraftBundleForSession(ctx, binding, draftTitle)
    await saveDraftAndBinding(ctx, bundle, binding)
    emitChange(ctx, ['drafts'], bundle.meta.tmSlug, sessionId)
    return bundle.meta
  })
}

export async function isSlugUsedByOtherCreateDraft(ctx: StoreContext, selfDraftId: string, slug: string): Promise<boolean> {
  if (slug === '') return false
  for (const id of await listDraftMetaFiles(ctx)) {
    if (id === selfDraftId) continue
    const b = await loadDraftBundle(ctx, id)
    if (b !== null && b.meta.kind === 'create' && b.meta.tmSlug === slug) return true
  }
  return false
}

function touchedPaths(targetTree: CapabilityTree, touchedKeys: readonly string[], fallbackPath: string): string[] {
  const out: string[] = []
  for (const unitKey of touchedKeys) {
    const key = parseUnitKey(unitKey)
    switch (key.unit) {
      case 'prompt':
        out.push(findPromptPath(targetTree, key.slug) ?? `prompts/${key.slug}.md`)
        break
      case 'context':
        out.push(`context/${key.slug}.md`)
        break
      case 'skill':
        out.push(`skills/${key.name}/SKILL.md`)
        break
      case 'resource':
        out.push('resources.yaml')
        break
      case 'permission':
        out.push('permissions.yaml')
        break
      case 'profile-field':
      case 'profile-body':
        out.push('TEAMMATE.md')
        break
      case 'profile-avatar':
        out.push('avatar.svg')
        break
    }
  }
  return dedupeSortStrings(out.length === 0 ? [fallbackPath] : out)
}

async function applyDraftPathMutation(ctx: StoreContext, sessionId: string, path: string, content: string | null, reason?: string, draftTitle?: string): Promise<DraftWriteSummary> {
  assertSafeId(sessionId)
  if (content !== null && encoder.encode(content).byteLength > LIMITS.maxFileBytes) throw new StoreError('tm/too-large', `Draft file exceeds ${LIMITS.maxFileBytes} byte limit`)
  const out = await withTrainingSessionDraftLock(ctx, sessionId, async binding => {
    const initial = await ensureDraftBundleForSession(ctx, binding, draftTitle)
    let meta = initial.meta
    const baseTree = meta.kind === 'create' ? starterTree() : await requireWorkingTree(ctx, meta.tmSlug)
    const upd = pathToOverlayUpdate(baseTree, initial.overlay, path, content, reason)
    const candidate = upd.draftTmSlug ?? ''
    if (meta.kind === 'create' && candidate !== '' && candidate !== meta.tmSlug) {
      const taken = (await existingSlugs(ctx)).has(candidate) || (await isSlugUsedByOtherCreateDraft(ctx, meta.id, candidate))
      if (taken) throw new StoreError('tm/slug-exists', `Teammate slug already exists: ${candidate}`)
      meta = {...meta, tmSlug: candidate}
    }
    const nextMeta: DraftMeta = {...meta, updatedAt: ctx.now()}
    const targetTree = applyOverlay(baseTree, upd.overlay)
    assertDraftSizeLimits(targetTree)
    assertAllowedTreePaths(targetTree)
    const summary = await saveDraftAndBinding(ctx, {meta: nextMeta, overlay: upd.overlay}, binding)
    return {
      draftId: nextMeta.id,
      title: nextMeta.title,
      tmSlug: nextMeta.tmSlug,
      changedLabels: upd.changedLabels,
      itemCount: summary.itemCount,
      added: summary.added,
      removed: summary.removed,
      paths: touchedPaths(targetTree, upd.touchedKeys, path),
    }
  })
  emitChange(ctx, ['drafts', 'transcript', 'teammates'], out.tmSlug, sessionId)
  return out
}

export function writeDraftPath(ctx: StoreContext, sessionId: string, path: string, content: string, reason?: string, draftTitle?: string): Promise<DraftWriteSummary> {
  return applyDraftPathMutation(ctx, sessionId, path, content, reason, draftTitle)
}

export function deleteDraftPath(ctx: StoreContext, sessionId: string, path: string, reason?: string): Promise<DraftWriteSummary> {
  return applyDraftPathMutation(ctx, sessionId, path, null, reason)
}

export async function computeActiveDraftChangesForSession(ctx: StoreContext, sessionId: string): Promise<DraftDetailDto | null> {
  assertSafeId(sessionId)
  const binding = await sessionBindingFor(ctx, sessionId)
  if (binding === null) return null
  const role = resolveSessionRole(binding, ctx.readModel.modes.get(sessionId) ?? 'auto', hasActiveInModel(ctx))
  if (role.kind !== 'training' || binding.activeDraftId === null) return null
  const bundle = await loadDraftBundle(ctx, binding.activeDraftId)
  if (bundle === null) return null
  return getDraftDetail(ctx, bundle.meta.id)
}

export async function readDraftTargetText(ctx: StoreContext, sessionId: string, relPath: string): Promise<{path: string; content: string}> {
  assertSafeId(sessionId)
  const binding = await sessionBindingFor(ctx, sessionId)
  if (binding === null) throw new StoreError('tm/not-found', `No session binding for session: ${sessionId}`)
  if (binding.activeDraftId === null) throw new StoreError('tm/not-found', `No active draft for session: ${sessionId}`)
  const bundle = await loadDraftBundle(ctx, binding.activeDraftId)
  if (bundle === null) throw new StoreError('tm/not-found', `Active draft not found: ${binding.activeDraftId}`)
  if (!isAllowedPackagePath(relPath)) throw new StoreError('tm/invalid-request', `Disallowed package path: ${relPath}`)
  const baseTree = bundle.meta.kind === 'create' ? starterTree() : await requireWorkingTree(ctx, bundle.meta.tmSlug)
  const targetTree = applyOverlay(baseTree, bundle.overlay)
  if (relPath.startsWith('prompts/')) {
    const fileName = relPath.slice('prompts/'.length)
    const slug = promptFileInfo(fileName)?.slug ?? parseContextFileName(fileName) ?? ''
    const foundPath = slug !== '' ? findPromptPath(targetTree, slug) : null
    const direct = Object.hasOwn(targetTree, relPath) ? relPath : foundPath
    if (direct === null) throw new StoreError('tm/not-found', `Prompt target not found in draft: ${relPath}`)
    return {path: direct, content: treeText(targetTree, direct) ?? ''}
  }
  if (Object.hasOwn(targetTree, relPath)) return {path: relPath, content: treeText(targetTree, relPath) ?? ''}
  throw new StoreError('tm/not-found', `Target path not found in draft: ${relPath}`)
}

async function requireDraftBundle(ctx: StoreContext, draftId: string): Promise<DraftBundle> {
  assertSafeId(draftId)
  const bundle = await loadDraftBundle(ctx, draftId)
  if (bundle === null) throw new StoreError('tm/not-found', `Draft not found: ${draftId}`)
  return bundle
}

function withDraftSlugLock<T>(ctx: StoreContext, tmSlug: string, fn: () => Promise<T>): Promise<T> {
  if (tmSlug !== '' && isValidSlug(tmSlug)) return acquireSlugLock(ctx, tmSlug, fn)
  return ctx.mutex.runExclusive('store:slug-alloc', fn)
}

function assertSemverOrThrow(version: string): void {
  if (!isSemver(version)) throw new StoreError('tm/invalid-request', `Invalid semver version: ${JSON.stringify(version)}`)
}

async function assertUnusedSnapshotVersion(ctx: StoreContext, slug: string, version: string): Promise<void> {
  const existing = new Set(await listVersionKeys(ctx, slug))
  if (existing.has(version) || (await isDir(pathsFor(ctx).versionDir(slug, version)))) {
    throw new StoreError('tm/version-exists', `Version already exists: ${slug}@${version}`)
  }
}

function computeAcceptVersion(requested: string | undefined, defaultVersion: string): string {
  const trimmed = requested?.trim() ?? ''
  const v = trimmed !== '' ? trimmed : defaultVersion
  assertSemverOrThrow(v)
  return v
}

function prependUniqueVersion(list: readonly string[], version: string): string[] {
  const out: string[] = [version]
  for (const v of list) {
    if (v !== version) out.push(v)
  }
  return out
}

async function collectSessionIdsForDraft(ctx: StoreContext, draftId: string, sourceSessionId: string | null): Promise<string[]> {
  const ids = new Set<string>()
  if (sourceSessionId !== null) ids.add(sourceSessionId)
  for (const b of ctx.readModel.sessionBindings.values()) {
    if (b.activeDraftId === draftId) ids.add(b.sessionId)
  }
  const root = pathsFor(ctx).sessionsRoot
  for (const file of await listJsonFiles(root)) {
    const id = basename(file, '.json')
    if (!isSafeId(id) || ids.has(id)) continue
    const b = await loadSessionBinding(ctx, id)
    if (b !== null && b.activeDraftId === draftId) ids.add(id)
  }
  return [...ids].sort()
}

function remainingOverlayAfterAccept(overlay: Record<string, UnitTarget>, fullTargetTree: CapabilityTree, nextTree: CapabilityTree, selected: ReadonlySet<string>): Record<string, UnitTarget> {
  const kept = new Map<string, UnitTarget>()
  for (const [key, value] of Object.entries(overlay)) {
    if (!selected.has(key) && !canonicalEqual(extractUnit(fullTargetTree, key), extractUnit(nextTree, key))) kept.set(key, value)
  }
  const out: Record<string, UnitTarget> = {}
  for (const key of [...kept.keys()].sort()) {
    const value = kept.get(key)
    if (value !== undefined) out[key] = value
  }
  return out
}

export async function acceptDraft(ctx: StoreContext, req: {draftId: string; changeKeys?: string[]; newVersion?: string; note?: string}): Promise<DraftAcceptResult> {
  const initial = await requireDraftBundle(ctx, req.draftId)
  const sessionIds = await collectSessionIdsForDraft(ctx, req.draftId, initial.meta.sourceSessionId)
  const result = await withDraftSlugLock(ctx, initial.meta.tmSlug, () =>
    acquireDraftLock(ctx, req.draftId, () =>
      withSortedSessionLocks(ctx, sessionIds, async () => {
        const bundle = await requireDraftBundle(ctx, req.draftId)
        const {meta, overlay} = bundle
        const selectedSet = new Set<string>()
        if (req.changeKeys === undefined) {
          for (const k of Object.keys(overlay)) selectedSet.add(k)
        } else {
          for (const k of req.changeKeys) {
            if (Object.hasOwn(overlay, k)) selectedSet.add(k)
          }
        }
        if (selectedSet.size === 0) throw new StoreError('tm/nothing-selected', `No matching draft units selected: ${req.draftId}`)
        const selected = [...selectedSet]
        const starter = starterTree()
        const isCreate = meta.kind === 'create'
        const currentTree = isCreate ? starter : await requireWorkingTree(ctx, meta.tmSlug)
        const currentVersionText = isCreate ? '' : parseTeammateMd(treeText(currentTree, 'TEAMMATE.md') ?? '').front.version
        const candidateTree = applyOverlaySubset(currentTree, overlay, selected)
        const fullTargetTree = applyOverlay(currentTree, overlay)
        let resultSlug = meta.tmSlug
        const nextVersion = isCreate ? computeAcceptVersion(req.newVersion, INITIAL_VERSION) : computeAcceptVersion(req.newVersion, bumpMinor(currentVersionText))
        if (isCreate) {
          const parsedFront = parseTeammateMd(treeText(candidateTree, 'TEAMMATE.md') ?? '').front
          resultSlug = meta.tmSlug !== '' ? meta.tmSlug : parsedFront.name
          if (!isValidSlug(resultSlug)) throw new StoreError('tm/invalid-request', `Invalid created slug: ${JSON.stringify(resultSlug)}`)
          const conflict = (await isDir(pathsFor(ctx).teammateDir(resultSlug))) || ctx.readModel.teammates.has(resultSlug) || (await isSlugUsedByOtherCreateDraft(ctx, meta.id, resultSlug))
          if (conflict) throw new StoreError('tm/slug-exists', `Slug already exists: ${resultSlug}`)
          await assertUnusedSnapshotVersion(ctx, resultSlug, nextVersion)
        } else {
          if (compareSemver(nextVersion, currentVersionText) <= 0) throw new StoreError('tm/version-exists', `Version must be greater than ${currentVersionText}: ${nextVersion}`)
          await assertUnusedSnapshotVersion(ctx, resultSlug, nextVersion)
        }
        const rawTm = treeText(candidateTree, 'TEAMMATE.md') ?? ''
        const finalTm = replaceFrontMatterFields(rawTm, {name: resultSlug, version: nextVersion}, [])
        parseTeammateMd(finalTm)
        const finalTree: CapabilityTree = {...candidateTree, 'TEAMMATE.md': enc(finalTm)}
        assertAllowedTreePaths(finalTree)
        const snapshotMeta: SnapshotMeta = {
          version: nextVersion,
          createdAt: ctx.now(),
          note: req.note ?? '',
          origin: 'publish',
          treeHash: hashTree(finalTree),
          sourceDraftId: meta.id,
          sourceDraftTitle: meta.title,
          ...(meta.sourceSessionId !== null ? {sourceSessionId: meta.sourceSessionId} : {}),
        }
        const p = pathsFor(ctx)
        await writeSnapshotDir(p.versionDir(resultSlug, nextVersion), finalTree, snapshotMeta)
        await syncWorkingDir(p.teammateDir(resultSlug), finalTree)
        const remainingOverlay = remainingOverlayAfterAccept(overlay, fullTargetTree, finalTree, selectedSet)
        const remainingKeys = Object.keys(remainingOverlay)
        const draftDeleted = remainingKeys.length === 0
        let remainingChangeCount = 0
        if (draftDeleted) {
          await removeDir(p.draftDir(meta.id))
          ctx.readModel.draftSummaries.delete(meta.id)
        } else {
          const nextMeta: DraftMeta = isCreate ? {...meta, kind: 'train', tmSlug: resultSlug, baseVersion: nextVersion, updatedAt: ctx.now()} : {...meta, updatedAt: ctx.now()}
          await saveDraftBundle(ctx, {meta: nextMeta, overlay: remainingOverlay})
          const sum = await computeDraftSummary(ctx, {meta: nextMeta, overlay: remainingOverlay})
          ctx.readModel.draftSummaries.set(meta.id, sum)
          remainingChangeCount = sum.itemCount
        }
        for (const sid of sessionIds) {
          const b = await loadSessionBinding(ctx, sid)
          if (b !== null) {
            const baseActive = draftDeleted && b.activeDraftId === meta.id ? null : b.activeDraftId
            await saveSessionBinding(ctx, {
              ...b,
              ...(isCreate ? {tmSlug: resultSlug, kind: 'training' as const, purpose: 'train' as const} : {}),
              activeDraftId: draftDeleted ? baseActive : (b.activeDraftId ?? meta.id),
              acceptedVersions: prependUniqueVersion(b.acceptedVersions, nextVersion),
              lastActivityAt: ctx.now(),
            })
          }
        }
        const slugsToRefresh = [...new Set([meta.tmSlug, resultSlug])].filter(s => s !== '')
        for (const slug of slugsToRefresh) await refreshMemberSummaryInModel(ctx, slug)
        return {version: nextVersion, remainingChangeCount, draftDeleted, tmSlug: resultSlug, slug: resultSlug}
      }),
    ),
  )
  emitChange(ctx, ['teammates', 'drafts', 'versions', 'sessions'], result.slug)
  return result
}

export async function discardDraft(ctx: StoreContext, draftId: string): Promise<{discarded: true; tmSlug: string}> {
  const initial = await requireDraftBundle(ctx, draftId)
  const sessionIds = await collectSessionIdsForDraft(ctx, draftId, initial.meta.sourceSessionId)
  const result = await withDraftSlugLock(ctx, initial.meta.tmSlug, () =>
    acquireDraftLock(ctx, draftId, () =>
      withSortedSessionLocks(ctx, sessionIds, async () => {
        const bundle = await requireDraftBundle(ctx, draftId)
        const p = pathsFor(ctx)
        await removeDir(p.draftDir(draftId))
        for (const sid of sessionIds) {
          const b = await loadSessionBinding(ctx, sid)
          if (b !== null && b.activeDraftId === draftId) await saveSessionBinding(ctx, {...b, activeDraftId: null, lastActivityAt: ctx.now()})
        }
        ctx.readModel.draftSummaries.delete(draftId)
        if (bundle.meta.tmSlug !== '') await refreshMemberSummaryInModel(ctx, bundle.meta.tmSlug)
        return {discarded: true as const, tmSlug: bundle.meta.tmSlug}
      }),
    ),
  )
  emitChange(ctx, ['drafts', 'sessions', 'teammates'], result.tmSlug)
  return result
}
