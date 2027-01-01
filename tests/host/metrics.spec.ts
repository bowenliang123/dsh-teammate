import {describe, expect, test} from 'vitest'
import type {SessionEventLike} from '../../src/host/dshTypes'
import {aggregateScores, computeBoardDelta, computeInvocationMetrics, computeVersionStats, effectiveScore, mapTurnEndStatus} from '../../src/host/metrics'
import type {TaskInvocation} from '../../src/shared/types'

function inv(partial: Partial<TaskInvocation>): TaskInvocation {
  return {
    id: 'inv-1',
    tmSlug: 'alpha',
    tmVersion: '1.0.0',
    rootSessionId: 'root-1',
    childSessionId: null,
    childAgentName: null,
    segment: 1,
    startEventIndex: 0,
    endEventIndex: null,
    taskSummary: 'task',
    startedAt: 100,
    endedAt: 200,
    status: 'completed',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: 200,
    ...partial,
  }
}

describe('computeInvocationMetrics', () => {
  test('counts turns, steps, llm calls, tool calls and errors and sums usage from data.usage', () => {
    const events: SessionEventLike[] = [
      {seq: 1, time: 100, type: 'turn/start', data: {turn: 1}},
      {seq: 2, time: 110, type: 'step/start', data: {turn: 1, step: 1}},
      {
        seq: 3,
        time: 120,
        type: 'assistant/message',
        data: {turn: 1, step: 1, message: {role: 'assistant', content: []}, usage: {inputTokens: 100, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 5}},
      },
      {seq: 4, time: 130, type: 'tool/call', data: {turn: 1, step: 1, callId: 'c1', name: 'read', arguments: '{}'}},
      {seq: 5, time: 140, type: 'tool/result', data: {turn: 1, step: 1, message: {role: 'tool', content: []}, error: {name: 'E', code: 'EIO'}}},
      {seq: 6, time: 150, type: 'assistant/message', data: {turn: 1, step: 2, message: {role: 'assistant', content: []}, usage: {inputTokens: 50, outputTokens: 10}}},
      {seq: 7, time: 160, type: 'step/start', data: {turn: 1, step: 2}},
      {seq: 8, time: 170, type: 'tool/result', data: {turn: 1, step: 2, message: {role: 'tool', content: []}}},
      {seq: 9, time: 180, type: 'step/end', data: {turn: 1, step: 2}},
      {seq: 10, time: 190, type: 'assistant/message', data: {turn: 1, step: 3, message: {role: 'assistant', content: []}}},
      {seq: 11, time: 200, type: 'turn/end', data: {turn: 1, reason: {kind: 'completed'}}},
    ]
    const m = computeInvocationMetrics(events, 100, 600)
    expect(m).toEqual({durationMs: 500, inputTokens: 150, outputTokens: 30, cacheReadTokens: 30, cacheWriteTokens: 5, turns: 1, steps: 2, toolCalls: 1, toolErrors: 1, llmCalls: 3})
  })

  test('handles missing data, missing usage, invalid numeric fields and clamps negative duration to zero', () => {
    const events: SessionEventLike[] = [
      {seq: 1, time: 10, type: 'assistant/message'},
      {seq: 2, time: 11, type: 'assistant/message', data: null},
      {seq: 3, time: 12, type: 'assistant/message', data: {usage: null}},
      {seq: 4, time: 13, type: 'assistant/message', data: {usage: {inputTokens: 'bad', outputTokens: Number.NaN, cacheReadTokens: Number.POSITIVE_INFINITY}}},
      {seq: 5, time: 14, type: 'tool/result'},
      {seq: 6, time: 15, type: 'tool/result', data: {error: null}},
      {seq: 7, time: 16, type: 'tool/result', data: {error: 'failed'}},
      {seq: 8, time: 17, type: 'custom/event', data: {usage: {inputTokens: 999}}},
    ]
    const m = computeInvocationMetrics(events, 500, 100)
    expect(m.durationMs).toBe(0)
    expect(m.inputTokens).toBe(0)
    expect(m.outputTokens).toBe(0)
    expect(m.cacheReadTokens).toBe(0)
    expect(m.cacheWriteTokens).toBe(0)
    expect(m.llmCalls).toBe(4)
    expect(m.toolErrors).toBe(1)
    expect(m.turns).toBe(0)
    expect(m.steps).toBe(0)
    expect(computeInvocationMetrics([], 10, 25).durationMs).toBe(15)
  })
})

describe('mapTurnEndStatus', () => {
  test('maps completed/success, aborted/cancelled/interrupted and fallback reasons', () => {
    expect(mapTurnEndStatus('completed')).toBe('completed')
    expect(mapTurnEndStatus('success')).toBe('completed')
    expect(mapTurnEndStatus('aborted')).toBe('aborted')
    expect(mapTurnEndStatus('cancelled')).toBe('aborted')
    expect(mapTurnEndStatus('interrupted')).toBe('aborted')
    expect(mapTurnEndStatus('error')).toBe('error')
    expect(mapTurnEndStatus('max-tokens')).toBe('error')
    expect(mapTurnEndStatus('unknown-kind')).toBe('error')
    expect(mapTurnEndStatus(undefined)).toBe('error')
  })
})

describe('effectiveScore and aggregateScores', () => {
  test('effectiveScore prefers userScore over agentScore and falls back to null', () => {
    expect(effectiveScore(inv({userScore: 9, agentScore: 6}))).toBe(9)
    expect(effectiveScore(inv({userScore: null, agentScore: 7}))).toBe(7)
    expect(effectiveScore(inv({userScore: 0, agentScore: 7}))).toBe(0)
    expect(effectiveScore(inv({}))).toBeNull()
  })

  test('aggregateScores computes full-scope rated stats and last 12 sparkScores sorted by startedAt then id', () => {
    const items: TaskInvocation[] = [
      inv({id: 'b', startedAt: 200, userScore: 8, agentScore: 4}),
      inv({id: 'a', startedAt: 200, userScore: null, agentScore: 6}),
      inv({id: 'c', startedAt: 100, userScore: 9}),
      inv({id: 'unrated', startedAt: 50, userScore: null, agentScore: null}),
    ]
    const agg = aggregateScores(items)
    expect(agg.taskCount).toBe(4)
    expect(agg.ratedCount).toBe(3)
    expect(agg.avg).toBe(7.7)
    expect(agg.sparkScores).toEqual([9, 6, 8])
    expect(aggregateScores([])).toEqual({taskCount: 0, ratedCount: 0, avg: null, sparkScores: []})
    expect(aggregateScores([inv({})])).toEqual({taskCount: 1, ratedCount: 0, avg: null, sparkScores: []})

    const many = Array.from({length: 15}, (_, i) => inv({id: `m-${i}`, startedAt: 1000 - i * 10, agentScore: i + 1}))
    const aggMany = aggregateScores(many)
    expect(aggMany.ratedCount).toBe(15)
    expect(aggMany.sparkScores).toHaveLength(12)
    expect(aggMany.sparkScores).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    const chrono = Array.from({length: 15}, (_, i) => inv({id: `c-${i}`, startedAt: 100 + i * 10, agentScore: i + 1}))
    expect(aggregateScores(chrono).sparkScores).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
  })
})

describe('computeVersionStats and computeBoardDelta', () => {
  test('computeVersionStats groups per tmVersion with avg, ratedCount and taskCount', () => {
    const items = [
      inv({id: '1', tmVersion: '1.0.0', agentScore: 6}),
      inv({id: '2', tmVersion: '1.0.0', userScore: 8, agentScore: 2}),
      inv({id: '3', tmVersion: '1.1.0', agentScore: null}),
      inv({id: '4', tmVersion: '2.0.0', userScore: 9}),
    ]
    const stats = computeVersionStats(items)
    expect(stats.size).toBe(3)
    expect(stats.get('1.0.0')).toEqual({avg: 7, ratedCount: 2, taskCount: 2})
    expect(stats.get('1.1.0')).toEqual({avg: null, ratedCount: 0, taskCount: 1})
    expect(stats.get('2.0.0')).toEqual({avg: 9, ratedCount: 1, taskCount: 1})
    expect(computeVersionStats([]).size).toBe(0)
  })

  test('computeBoardDelta returns rounded 1 decimal delta or null when either side missing', () => {
    expect(computeBoardDelta(8.5, 7.2)).toBe(1.3)
    expect(computeBoardDelta(7.2, 8.5)).toBe(-1.3)
    expect(computeBoardDelta(5, 5)).toBe(0)
    expect(computeBoardDelta(null, 5)).toBeNull()
    expect(computeBoardDelta(5, null)).toBeNull()
    expect(computeBoardDelta(null, null)).toBeNull()
  })
})
