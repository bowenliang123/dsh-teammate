import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {TaskInvocation, TaskListResult, TranscriptItem, TranscriptPage} from '../shared/types'
import type {SessionEventLike, SessionQueryFace} from './dshTypes'
import {StoreError} from './errors'
import {atomicWriteJson} from './fsTree'
import {aggregateScores, computeInvocationMetrics, effectiveScore as computeEffectiveScore, mapTurnEndStatus} from './metrics'
import {compareSemver, isValidSlug} from './paths'
import {assertSafeId, assertSlug, emitChange, isFile, listJsonFiles, listSubdirectories, mapPool, parseJsonSafe, pathsFor, trackInvocationInReadModel, type StoreContext} from './storeCore'
import {normalizeTaskInvocation} from './storeRecords'
import {eventsToTranscript} from './transcript'

export interface InvocationDiskFilter {
  tmSlug?: string
  rootSessionId?: string
  childSessionId?: string
}

export interface SegmentStartInput {
  id: string
  tmSlug: string
  tmVersion: string
  rootSessionId: string
  childSessionId: string | null
  childAgentName?: string | null
  segment?: number
  startEventIndex?: number | null
  taskSummary: string
  startSeq?: number
  parentSessionId?: string
}

export type AppendChildSegmentInput = Omit<SegmentStartInput, 'id' | 'segment' | 'childSessionId'> & {childSessionId: string; segment?: number; id?: string}

export interface SettleOptions {
  endedAt?: number
  endEventIndex?: number | null
  events?: readonly SessionEventLike[]
  status?: 'completed' | 'aborted' | 'error'
}

export function readWithPool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  return mapPool(items, limit, fn)
}

async function readInvocationFile(file: string): Promise<TaskInvocation | null> {
  const text = await readFile(file, 'utf8')
  return normalizeTaskInvocation(parseJsonSafe(text))
}

async function collectInvocationFiles(ctx: StoreContext, tmSlug?: string): Promise<string[]> {
  const paths = pathsFor(ctx)
  if (tmSlug !== undefined) return listJsonFiles(paths.invocationDir(tmSlug))
  const files: string[] = []
  for (const slug of await listSubdirectories(paths.invocationsRoot)) {
    for (const f of await listJsonFiles(join(paths.invocationsRoot, slug))) files.push(f)
  }
  return files
}

export function matchesInvocationFilter(inv: TaskInvocation, filter: InvocationDiskFilter | undefined): boolean {
  if (filter === undefined) return true
  if (filter.tmSlug !== undefined && inv.tmSlug !== filter.tmSlug) return false
  if (filter.rootSessionId !== undefined && inv.rootSessionId !== filter.rootSessionId) return false
  return !(filter.childSessionId !== undefined && inv.childSessionId !== filter.childSessionId)
}

export async function listInvocationsFromDisk(ctx: StoreContext, filter?: InvocationDiskFilter): Promise<TaskInvocation[]> {
  const files = await collectInvocationFiles(ctx, filter?.tmSlug)
  const items = await readWithPool(files, 16, file => readInvocationFile(file))
  const out: TaskInvocation[] = []
  for (const item of items) {
    if (item !== null && matchesInvocationFilter(item, filter)) out.push(item)
  }
  return out
}

async function writeInvocationFile(ctx: StoreContext, inv: TaskInvocation): Promise<void> {
  assertSlug(inv.tmSlug)
  assertSafeId(inv.id)
  await atomicWriteJson(pathsFor(ctx).invocationFile(inv.tmSlug, inv.id), inv)
  trackInvocationInReadModel(ctx.readModel, inv)
}

export async function saveInvocation(ctx: StoreContext, inv: TaskInvocation): Promise<void> {
  await writeInvocationFile(ctx, inv)
  emitChange(ctx, ['tasks', 'teammates'], inv.tmSlug)
}

export async function loadInvocation(ctx: StoreContext, id: string): Promise<TaskInvocation | null> {
  assertSafeId(id)
  const paths = pathsFor(ctx)
  const cachedSlug = ctx.readModel.invocationSlugs.get(id)
  if (cachedSlug !== undefined) {
    const cachedFile = paths.invocationFile(cachedSlug, id)
    if (await isFile(cachedFile)) {
      const inv = await readInvocationFile(cachedFile)
      if (inv !== null) return inv
    }
  }
  for (const slug of await listSubdirectories(paths.invocationsRoot)) {
    if (!isValidSlug(slug)) continue
    const file = join(paths.invocationsRoot, slug, `${id}.json`)
    if (await isFile(file)) {
      const inv = await readInvocationFile(file)
      if (inv !== null) return inv
    }
  }
  return null
}

export function validateScore(score: number): void {
  if (!Number.isFinite(score) || score < 1 || score > 10) throw new StoreError('tm/invalid-request', `Score must be a number from 1 to 10: ${score}`)
}

function withEffectiveScore(base: TaskInvocation): TaskInvocation {
  return {...base, effectiveScore: computeEffectiveScore(base)}
}

export async function recordAgentScore(
  ctx: StoreContext,
  req: {invocationId: string; score: number; comment?: string; rootSessionId?: string},
): Promise<{invocation: TaskInvocation; userScoreKept: boolean}> {
  assertSafeId(req.invocationId)
  validateScore(req.score)
  const result = await ctx.mutex.runExclusive(`inv-rate:${req.invocationId}`, async () => {
    const inv = await loadInvocation(ctx, req.invocationId)
    if (inv === null) throw new StoreError('tm/not-found', `Invocation not found: ${req.invocationId}`)
    if (req.rootSessionId !== undefined && inv.rootSessionId !== req.rootSessionId) {
      throw new StoreError('tm/invalid-request', `Invocation ${inv.id} does not belong to root session ${req.rootSessionId}`)
    }
    const next = withEffectiveScore({...inv, agentScore: req.score, agentComment: req.comment ?? null, updatedAt: ctx.now()})
    await writeInvocationFile(ctx, next)
    return {invocation: next, userScoreKept: inv.userScore !== null}
  })
  emitChange(ctx, ['tasks', 'teammates'], result.invocation.tmSlug)
  return result
}

export async function recordUserScore(ctx: StoreContext, req: {invocationId: string; score: number; comment?: string}): Promise<TaskInvocation> {
  assertSafeId(req.invocationId)
  validateScore(req.score)
  const updated = await ctx.mutex.runExclusive(`inv-rate:${req.invocationId}`, async () => {
    const inv = await loadInvocation(ctx, req.invocationId)
    if (inv === null) throw new StoreError('tm/not-found', `Invocation not found: ${req.invocationId}`)
    const next = withEffectiveScore({...inv, userScore: req.score, userComment: req.comment ?? null, updatedAt: ctx.now()})
    await writeInvocationFile(ctx, next)
    return next
  })
  emitChange(ctx, ['tasks', 'teammates'], updated.tmSlug)
  return updated
}

export function clampTaskLimit(limit: number | undefined): number {
  const n = limit ?? 30
  return Math.min(100, Math.max(1, Math.floor(n)))
}

export async function listTasks(ctx: StoreContext, req: {tmSlug?: string; version?: string; limit?: number; beforeStartedAt?: number; beforeId?: string}): Promise<TaskListResult> {
  const tmInvocations = await listInvocationsFromDisk(ctx, req.tmSlug !== undefined ? {tmSlug: req.tmSlug} : undefined)
  const versionSet = new Set<string>()
  for (const inv of tmInvocations) versionSet.add(inv.tmVersion)
  const versions = [...versionSet].sort(compareSemver)
  const filtered: TaskInvocation[] = []
  for (const inv of tmInvocations) {
    if (req.version === undefined || inv.tmVersion === req.version) filtered.push(inv)
  }
  const agg = aggregateScores(filtered)
  const pageSource: TaskInvocation[] = []
  for (const inv of filtered) {
    const afterCursor =
      req.beforeStartedAt === undefined || inv.startedAt < req.beforeStartedAt || (req.beforeId !== undefined && inv.startedAt === req.beforeStartedAt && inv.id.localeCompare(req.beforeId) < 0)
    if (afterCursor) pageSource.push(inv)
  }
  pageSource.sort((a, b) => b.startedAt - a.startedAt || b.id.localeCompare(a.id))
  return {
    items: pageSource.slice(0, clampTaskLimit(req.limit)),
    total: filtered.length,
    stats: {taskCount: agg.taskCount, ratedCount: agg.ratedCount, avg: agg.avg, sparkScores: agg.sparkScores, versions},
  }
}

export function nextSegmentNumber(existing: readonly TaskInvocation[]): number {
  let max = 0
  for (const inv of existing) {
    if (inv.segment > max) max = inv.segment
  }
  return max + 1
}

function makeSegmentId(rand: () => string, existing: readonly TaskInvocation[]): string {
  const used = new Set<string>()
  for (const inv of existing) used.add(inv.id)
  const cleaned = rand()
    .replace(/[^A-Za-z0-9-]/g, '')
    .slice(0, 24)
  const base = `inv-${cleaned !== '' ? cleaned : 'seg'}`
  let candidate = base
  let n = 2
  while (used.has(candidate)) {
    candidate = `${base}-${n}`
    n += 1
  }
  return candidate
}

export function createSegmentInvocation(now: number, input: SegmentStartInput): TaskInvocation {
  return {
    id: input.id,
    tmSlug: input.tmSlug,
    tmVersion: input.tmVersion,
    rootSessionId: input.rootSessionId,
    childSessionId: input.childSessionId,
    childAgentName: input.childAgentName ?? null,
    segment: input.segment ?? 1,
    startEventIndex: input.startEventIndex ?? 0,
    endEventIndex: null,
    taskSummary: input.taskSummary.slice(0, 200),
    startedAt: now,
    endedAt: null,
    status: 'running',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: now,
    ...(input.startSeq !== undefined ? {startSeq: input.startSeq} : {}),
    ...(input.parentSessionId !== undefined ? {parentSessionId: input.parentSessionId} : {}),
  }
}

export async function startSegmentRecord(ctx: StoreContext, input: SegmentStartInput): Promise<TaskInvocation> {
  const inv = createSegmentInvocation(ctx.now(), input)
  await saveInvocation(ctx, inv)
  return inv
}

export async function appendSegmentForChild(ctx: StoreContext, input: AppendChildSegmentInput): Promise<TaskInvocation> {
  const existing = await listInvocationsFromDisk(ctx, {childSessionId: input.childSessionId})
  const ordered = [...existing].sort((a, b) => a.segment - b.segment || a.startedAt - b.startedAt)
  const last = ordered.at(-1)
  const id = input.id ?? makeSegmentId(ctx.rand, existing)
  const res = await startSegmentRecord(ctx, {...input, id, segment: input.segment ?? nextSegmentNumber(existing), childAgentName: input.childAgentName ?? last?.childAgentName ?? null})
  return res
}

export function buildSettledInvocation(inv: TaskInvocation, opts: SettleOptions, now: number): TaskInvocation {
  const startIdx = inv.startEventIndex ?? 0
  const endIdx = opts.endEventIndex ?? (opts.events !== undefined ? opts.events.length : inv.endEventIndex)
  const endedAt = opts.endedAt ?? now
  const metrics = opts.events !== undefined ? computeInvocationMetrics(opts.events.slice(startIdx, endIdx ?? opts.events.length), inv.startedAt, endedAt) : inv.metrics
  return {...inv, status: opts.status ?? 'completed', endedAt, endEventIndex: endIdx, metrics, updatedAt: now}
}

export async function settleInvocationRecord(ctx: StoreContext, req: {invocationId: string} & SettleOptions): Promise<TaskInvocation> {
  assertSafeId(req.invocationId)
  const out = await ctx.mutex.runExclusive(`inv-settle:${req.invocationId}`, async () => {
    const inv = await loadInvocation(ctx, req.invocationId)
    if (inv === null) throw new StoreError('tm/not-found', `Invocation not found: ${req.invocationId}`)
    if (inv.status !== 'running') return {inv, changed: false}
    const next = buildSettledInvocation(inv, req, ctx.now())
    await writeInvocationFile(ctx, next)
    return {inv: next, changed: true}
  })
  if (out.changed) emitChange(ctx, ['tasks', 'teammates'], out.inv.tmSlug)
  return out.inv
}

export function finishInvocationRecord(
  ctx: StoreContext,
  req: {invocationId: string; events?: readonly SessionEventLike[]; reasonKind?: string; endEventIndex?: number | null},
): Promise<TaskInvocation> {
  const status = mapTurnEndStatus(req.reasonKind)
  return settleInvocationRecord(ctx, {
    invocationId: req.invocationId,
    ...(req.events !== undefined ? {events: req.events} : {}),
    ...(req.endEventIndex !== undefined ? {endEventIndex: req.endEventIndex} : {}),
    status,
  })
}

export function selectLatestSettledBySegment(invocations: readonly TaskInvocation[], childSessionId: string): TaskInvocation | null {
  const settled: TaskInvocation[] = []
  for (const inv of invocations) {
    if (inv.childSessionId === childSessionId && inv.status !== 'running') settled.push(inv)
  }
  settled.sort((a, b) => b.segment - a.segment || b.startedAt - a.startedAt)
  return settled.at(0) ?? null
}

export function selectLatestSettledByEndedAt(invocations: readonly TaskInvocation[], childSessionId: string): TaskInvocation | null {
  const settled: TaskInvocation[] = []
  for (const inv of invocations) {
    if (inv.childSessionId === childSessionId && inv.status !== 'running') settled.push(inv)
  }
  settled.sort((a, b) => {
    const ae = a.endedAt ?? 0
    const be = b.endedAt ?? 0
    return be !== ae ? be - ae : b.segment - a.segment
  })
  return settled.at(0) ?? null
}

export function clampTranscriptLimit(limit: number | undefined): number {
  const n = limit ?? 60
  return Math.min(200, Math.max(1, Math.floor(n)))
}

export function transcriptRange(totalItems: number, req: {beforeItemIndex?: number; sinceItemIndex?: number; limit?: number}): {start: number; end: number} {
  const limit = clampTranscriptLimit(req.limit)
  if (req.sinceItemIndex !== undefined) {
    const start = Math.max(0, Math.min(Math.floor(req.sinceItemIndex), totalItems))
    return {start, end: Math.min(totalItems, start + limit)}
  }
  if (req.beforeItemIndex !== undefined) {
    const end = Math.max(0, Math.min(Math.floor(req.beforeItemIndex), totalItems))
    return {start: Math.max(0, end - limit), end}
  }
  return {start: Math.max(0, totalItems - limit), end: totalItems}
}

export function sliceTranscriptPage(items: readonly TranscriptItem[], req: {beforeItemIndex?: number; sinceItemIndex?: number; limit?: number}, running: boolean): TranscriptPage {
  const {start, end} = transcriptRange(items.length, req)
  const slice = items.slice(start, end)
  return {items: slice, totalItems: items.length, startItemIndex: start, endItemIndex: start + slice.length, hasMoreBefore: start > 0, running}
}

export function readTranscriptPage(
  opts: {sessionQuery?: SessionQueryFace; isSessionRunning?: (id: string) => boolean},
  req: {sessionId: string; beforeItemIndex?: number; sinceItemIndex?: number; limit?: number},
): Promise<TranscriptPage> {
  assertSafeId(req.sessionId)
  const running = opts.isSessionRunning?.(req.sessionId) ?? false
  if (opts.sessionQuery === undefined) return Promise.resolve(sliceTranscriptPage([], req, running))
  return opts.sessionQuery.readSession(req.sessionId).then(snapshot => sliceTranscriptPage(eventsToTranscript(snapshot.events), req, running))
}
