import type {TaskInvocation, TaskMetrics} from '../shared/types'
import type {SessionEventLike} from './dshTypes'

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function computeInvocationMetrics(events: SessionEventLike[], startedAt: number, endedAt: number): TaskMetrics {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let turns = 0
  let steps = 0
  let llmCalls = 0
  let toolCalls = 0
  let toolErrors = 0
  for (const ev of events) {
    const data = asRecord(ev.data)
    if (ev.type === 'assistant/message') {
      llmCalls++
      const usage = data === null ? null : asRecord(data.usage)
      if (usage !== null) {
        inputTokens += num(usage.inputTokens)
        outputTokens += num(usage.outputTokens)
        cacheReadTokens += num(usage.cacheReadTokens)
        cacheWriteTokens += num(usage.cacheWriteTokens)
      }
    } else if (ev.type === 'turn/start') {
      turns++
    } else if (ev.type === 'step/start') {
      steps++
    } else if (ev.type === 'tool/call') {
      toolCalls++
    } else if (ev.type === 'tool/result' && data !== null && Boolean(data.error)) {
      toolErrors++
    }
  }
  return {durationMs: Math.max(0, endedAt - startedAt), inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, turns, steps, toolCalls, toolErrors, llmCalls}
}

export function mapTurnEndStatus(reasonKind: string | undefined): 'completed' | 'aborted' | 'error' {
  switch (reasonKind) {
    case 'completed':
    case 'success':
      return 'completed'
    case 'aborted':
    case 'cancelled':
    case 'interrupted':
      return 'aborted'
    default:
      return 'error'
  }
}

export function effectiveScore(inv: TaskInvocation): number | null {
  return inv.userScore ?? inv.agentScore
}

export function aggregateScores(invocations: readonly TaskInvocation[]): {taskCount: number; ratedCount: number; avg: number | null; sparkScores: number[]} {
  let sum = 0
  let ratedCount = 0
  for (const inv of invocations) {
    const score = effectiveScore(inv)
    if (score !== null) {
      sum += score
      ratedCount++
    }
  }
  const ordered = [...invocations].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
  const scores: number[] = []
  for (const inv of ordered) {
    const score = effectiveScore(inv)
    if (score !== null) scores.push(score)
  }
  return {taskCount: invocations.length, ratedCount, avg: ratedCount === 0 ? null : Math.round((sum / ratedCount) * 10) / 10, sparkScores: scores.slice(-12)}
}

export function computeVersionStats(invocations: readonly TaskInvocation[]): Map<string, {avg: number | null; ratedCount: number; taskCount: number}> {
  const groups = new Map<string, TaskInvocation[]>()
  for (const inv of invocations) {
    const list = groups.get(inv.tmVersion)
    if (list === undefined) {
      groups.set(inv.tmVersion, [inv])
    } else {
      list.push(inv)
    }
  }
  const out = new Map<string, {avg: number | null; ratedCount: number; taskCount: number}>()
  for (const [version, list] of groups) {
    const agg = aggregateScores(list)
    out.set(version, {avg: agg.avg, ratedCount: agg.ratedCount, taskCount: agg.taskCount})
  }
  return out
}

export function computeBoardDelta(currentAvg: number | null, prevAvg: number | null): number | null {
  if (currentAvg === null || prevAvg === null) return null
  const delta = Math.round((currentAvg - prevAvg) * 10) / 10
  return delta === 0 ? 0 : delta
}
