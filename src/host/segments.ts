import {LIMITS} from '../shared/constants'
import type {TaskInvocation} from '../shared/types'
import type {SessionEventLike, SessionQueryFace} from './dshTypes'
import {KeyedMutex} from './mutex'
import type {AppendChildSegmentInput, SettleOptions} from './storeInvocations'

export type TimerHandle = ReturnType<typeof setTimeout>

export interface SegmentStoreFace {
  getChildBindingCached(childSessionId: string): {tmSlug: string; lastVersion: string} | null
  getLatestSegmentByChildCached(childSessionId: string): TaskInvocation | undefined
  appendChildSegment(input: AppendChildSegmentInput): Promise<TaskInvocation>
  settleInvocationSegment(req: {invocationId: string} & SettleOptions): Promise<TaskInvocation>
  finishInvocationSegment(req: {invocationId: string; events?: readonly SessionEventLike[]; reasonKind?: string; endEventIndex?: number | null}): Promise<TaskInvocation>
}

export interface SegmentTrackerDeps {
  store: SegmentStoreFace
  sessionQuery?: SessionQueryFace
  readEvents?: (childId: string) => Promise<readonly SessionEventLike[]>
  isAgentRunning?: (childId: string) => boolean
  setTimeoutFn?: (cb: () => void, ms: number) => TimerHandle
  clearTimeoutFn?: (handle: TimerHandle) => void
  turnSettleMs?: number
  maxTrackedChildren?: number
}

interface TimerRecord {
  gen: number
  handle: TimerHandle
  turnEndSeq: number
  reasonKind?: string
}

interface SettleArgs {
  events: readonly SessionEventLike[]
  reasonKind?: string
  status?: 'completed' | 'aborted' | 'error'
}

function defaultSetTimeout(cb: () => void, ms: number): TimerHandle {
  return setTimeout(cb, ms)
}

function defaultClearTimeout(handle: TimerHandle): void {
  clearTimeout(handle)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function narrowSessionEvent(value: unknown): SessionEventLike | null {
  const rec = asRecord(value)
  if (rec === null || typeof rec.type !== 'string' || typeof rec.seq !== 'number') return null
  return {
    seq: rec.seq,
    time: typeof rec.time === 'number' ? rec.time : Date.now(),
    type: rec.type,
    ...(rec.data !== undefined ? {data: rec.data} : {}),
    ...(typeof rec.id === 'string' ? {id: rec.id} : {}),
  }
}

function extractReasonKind(data: unknown): string | undefined {
  const rec = asRecord(data)
  const reason = rec === null ? null : asRecord(rec.reason)
  const kind = reason?.kind
  if (typeof kind === 'string') return kind
}

function extractTextSummary(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const rec = asRecord(block)
    const btype = rec?.type
    const txt = rec?.text
    if (btype === 'text' && typeof txt === 'string' && txt !== '') parts.push(txt)
  }
  return parts.join('\n')
}

function findUserMessageIndex(events: readonly SessionEventLike[], target: SessionEventLike): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].seq === target.seq) return i
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i].type === 'user/message') return i
  }
  return Math.max(0, events.length - 1)
}

function anchorStartIndex(events: readonly SessionEventLike[], msgIdx: number): number {
  for (let i = Math.min(msgIdx, events.length - 1); i >= 0; i -= 1) {
    if (events[i].type === 'turn/start') return i
  }
  return Math.max(0, msgIdx)
}

function hasNewerTurnStart(events: readonly SessionEventLike[], turnEndSeq: number): boolean {
  for (const e of events) {
    if (e.type === 'turn/start' && e.seq > turnEndSeq) return true
  }
  return false
}

export class SegmentTracker {
  private readonly deps: SegmentTrackerDeps
  private readonly mutex = new KeyedMutex()
  private readonly timers = new Map<string, TimerRecord>()
  private readonly activeByChild = new Map<string, TaskInvocation>()
  private readonly lastFollowUpSeq = new Map<string, number>()
  private timerGen = 0
  private disposed = false

  constructor(deps: SegmentTrackerDeps) {
    this.deps = deps
  }

  handleSessionEvent(session: unknown, event: unknown): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const sessionRec = asRecord(session)
    const sid = sessionRec?.id
    const childId = typeof sid === 'string' ? sid : null
    const ev = narrowSessionEvent(event)
    if (childId === null || ev === null) return Promise.resolve()
    if (!this.isKnownChild(childId)) return Promise.resolve()
    return this.mutex.runExclusive(childId, () => this.handleSessionEventInner(childId, ev))
  }

  handleSubagentEnd(childId: string, stopReason?: string): Promise<void> {
    if (this.disposed || childId === '') return Promise.resolve()
    return this.mutex.runExclusive(childId, async () => {
      this.cancelTimer(childId)
      const events = await this.readChildEvents(childId)
      await this.settleRunningInner(childId, {events, reasonKind: stopReason ?? 'completed'})
    })
  }

  handleSpawnSettled(childId: string, error?: unknown): Promise<void> {
    if (this.disposed || childId === '') return Promise.resolve()
    return this.mutex.runExclusive(childId, async () => {
      this.cancelTimer(childId)
      const events = await this.readChildEvents(childId)
      await this.settleRunningInner(childId, {events, status: error !== undefined ? 'error' : 'completed'})
    })
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const childId of [...this.timers.keys()]) this.cancelTimer(childId)
    this.timers.clear()
    this.activeByChild.clear()
    this.lastFollowUpSeq.clear()
  }

  private isKnownChild(childId: string): boolean {
    if (this.activeByChild.has(childId)) return true
    if (this.deps.store.getChildBindingCached(childId) !== null) return true
    const cached = this.deps.store.getLatestSegmentByChildCached(childId)
    if (cached !== undefined) {
      this.rememberActive(childId, cached)
      return true
    }
    return false
  }

  private rememberActive(childId: string, inv: TaskInvocation): void {
    const cap = Math.max(1, this.deps.maxTrackedChildren ?? 2048)
    if (!this.activeByChild.has(childId) && this.activeByChild.size >= cap) {
      const oldest = this.activeByChild.keys().next().value
      if (oldest !== undefined) this.activeByChild.delete(oldest)
    }
    this.activeByChild.set(childId, inv)
  }

  private rememberFollowUpSeq(childId: string, seq: number): void {
    const cap = Math.max(1, this.deps.maxTrackedChildren ?? 2048)
    if (!this.lastFollowUpSeq.has(childId) && this.lastFollowUpSeq.size >= cap) {
      const oldest = this.lastFollowUpSeq.keys().next().value
      if (oldest !== undefined) this.lastFollowUpSeq.delete(oldest)
    }
    this.lastFollowUpSeq.set(childId, seq)
  }

  private runningSegment(childId: string): TaskInvocation | null {
    const known = this.activeByChild.get(childId)
    const st = known?.status
    if (known !== undefined && st === 'running') return known
    const cached = this.deps.store.getLatestSegmentByChildCached(childId)
    if (cached?.status !== 'running') return null
    const kid = known?.id
    if (kid !== undefined && cached.id === kid) return null
    this.rememberActive(childId, cached)
    return cached
  }

  private latestSegment(childId: string): TaskInvocation | null {
    const known = this.activeByChild.get(childId)
    if (known !== undefined) return known
    const cached = this.deps.store.getLatestSegmentByChildCached(childId)
    if (cached !== undefined) {
      this.rememberActive(childId, cached)
      return cached
    }
    return null
  }

  private cancelTimer(childId: string): void {
    const prev = this.timers.get(childId)
    if (prev === undefined) return
    const clearFn = this.deps.clearTimeoutFn ?? defaultClearTimeout
    clearFn(prev.handle)
    this.timers.delete(childId)
  }

  private scheduleTimer(childId: string, ev: SessionEventLike): void {
    this.cancelTimer(childId)
    this.timerGen += 1
    const gen = this.timerGen
    const reasonKind = extractReasonKind(ev.data)
    const setFn = this.deps.setTimeoutFn ?? defaultSetTimeout
    const handle = setFn(() => {
      void this.settleFromTimer(childId, gen).catch((err: unknown) => {
        void err
      })
    }, this.deps.turnSettleMs ?? LIMITS.turnSettleMs)
    this.timers.set(childId, {gen, handle, turnEndSeq: ev.seq, ...(reasonKind !== undefined ? {reasonKind} : {})})
  }

  private async settleFromTimer(childId: string, gen: number): Promise<void> {
    await this.mutex.runExclusive(childId, async () => {
      if (this.disposed) return
      const cur = this.timers.get(childId)
      if (cur === undefined || cur.gen !== gen) return
      this.timers.delete(childId)
      if (this.deps.isAgentRunning?.(childId) === true) return
      const events = await this.readChildEvents(childId)
      if (hasNewerTurnStart(events, cur.turnEndSeq)) return
      await this.settleRunningInner(childId, {events, reasonKind: cur.reasonKind ?? 'completed'})
    })
  }

  private async settleRunningInner(childId: string, args: SettleArgs): Promise<TaskInvocation | null> {
    const running = this.runningSegment(childId)
    if (running === null) return null
    const endIdx = args.events.length
    let settled: TaskInvocation
    if (args.status !== undefined) {
      settled = await this.deps.store.settleInvocationSegment({invocationId: running.id, events: args.events, endEventIndex: endIdx, status: args.status})
    } else {
      settled = await this.deps.store.finishInvocationSegment({
        invocationId: running.id,
        events: args.events,
        endEventIndex: endIdx,
        ...(args.reasonKind !== undefined ? {reasonKind: args.reasonKind} : {}),
      })
    }
    this.rememberActive(childId, settled)
    return settled
  }

  private async readChildEvents(childId: string): Promise<readonly SessionEventLike[]> {
    try {
      if (this.deps.readEvents !== undefined) return await this.deps.readEvents(childId)
      if (this.deps.sessionQuery !== undefined) {
        const snap = await this.deps.sessionQuery.readSession(childId)
        return snap.events
      }
    } catch (err) {
      void err
    }
    return []
  }

  private async handleSessionEventInner(childId: string, ev: SessionEventLike): Promise<void> {
    if (this.disposed) return
    if (ev.type === 'turn/end') {
      if (this.runningSegment(childId) !== null) this.scheduleTimer(childId, ev)
      return
    }
    if (ev.type !== 'user/message') return
    const data = asRecord(ev.data)
    if (data === null) return
    const source = asRecord(data.source)
    const kind = source === null ? null : source.kind
    if (kind !== 'user' && kind !== 'agent-message') return
    if (source?.form === 'catalog') return
    const lastSeq = this.lastFollowUpSeq.get(childId)
    if (lastSeq !== undefined && lastSeq === ev.seq) return
    if (this.runningSegment(childId) !== null) return
    const latest = this.latestSegment(childId)
    if (latest === null) return
    const events = await this.readChildEvents(childId)
    const msgIdx = findUserMessageIndex(events, ev)
    const startEventIndex = anchorStartIndex(events, msgIdx)
    const binding = this.deps.store.getChildBindingCached(childId)
    const text = extractTextSummary(data.content)
    const input: AppendChildSegmentInput = {
      childSessionId: childId,
      tmSlug: binding !== null ? binding.tmSlug : latest.tmSlug,
      tmVersion: binding !== null ? binding.lastVersion : latest.tmVersion,
      rootSessionId: latest.rootSessionId,
      childAgentName: latest.childAgentName,
      segment: latest.segment + 1,
      startEventIndex,
      startSeq: ev.seq,
      taskSummary: text !== '' ? text : latest.taskSummary,
    }
    const created = await this.deps.store.appendChildSegment(input)
    this.rememberActive(childId, created)
    this.rememberFollowUpSeq(childId, ev.seq)
  }
}
