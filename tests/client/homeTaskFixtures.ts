import assert from 'node:assert/strict'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {DefaultPortal, type PortalComp} from '../../src/client/popover'
import type {FlowDeps} from '../../src/client/sessionFlows'
import type {HueKey} from '../../src/shared/constants'
import type {BoardRow, HomeData, TaskInvocation, TaskMetrics} from '../../src/shared/types'
import {flush, makeDraftSummary, makeSummary, makeTask} from './storeSpecHelpers'

export const t = createDictTranslate(en)
export const portal: PortalComp = DefaultPortal
export const noop = (): void => {}

export function makeFlows(): FlowDeps {
  return {sessions: {create: () => Promise.resolve('s-fake')}, api: {}} as unknown as FlowDeps
}

export function boardRowOf(slug: string, hue: HueKey, avg: number | null, delta: number | null, version = '1.0.0'): BoardRow {
  return {slug, title: `${slug} title`, hue, version, avg, ratedCount: 4, taskCount: 6, prevRatedAvg: avg === null ? null : avg - (delta ?? 0), delta}
}

export function metricsOf(over: Partial<TaskMetrics> = {}): TaskMetrics {
  return {durationMs: 1_500, inputTokens: 400, outputTokens: 600, cacheReadTokens: 0, turns: 4, toolCalls: 3, llmCalls: 2, ...over}
}

export function taskOf(id: string, over: Partial<TaskInvocation> = {}): TaskInvocation {
  return {...makeTask(id, 1_700_000_000_000, 'alpha'), rootSessionId: `root-${id}`, taskSummary: `Summary ${id}`, ...over}
}

export function richTasks(): TaskInvocation[] {
  return [
    taskOf('inv-high', {status: 'completed', metrics: null, agentScore: 9.4, userScore: null, agentComment: 'Clear and accurate', userComment: null, segment: 0}),
    taskOf('inv-mid', {
      status: 'running',
      metrics: metricsOf({durationMs: 450, inputTokens: 800, outputTokens: 600}),
      agentScore: 7.0,
      userScore: 8.6,
      agentComment: null,
      userComment: 'Solid improvement',
      segment: 2,
    }),
    taskOf('inv-low', {status: 'error', tmSlug: 'beta', tmVersion: '0.9.0', metrics: metricsOf({durationMs: 65_000, inputTokens: 1_200_000, outputTokens: 50_000}), agentScore: 7.2, userScore: null}),
    taskOf('inv-none', {status: 'aborted', tmSlug: 'beta', metrics: metricsOf({durationMs: null}), agentScore: null, userScore: null}),
  ]
}

export function richHome(): HomeData {
  const a = {
    ...makeSummary('alpha'),
    title: 'Alpha Reviewer',
    summary: 'Careful code review partner',
    hue: 'celadon' as const,
    version: '1.2.0',
    tags: ['code', 'review'],
    openDraftCount: 2,
    avg: 9.2,
    ratedCount: 5,
    taskCount: 6,
  }
  const b = {
    ...makeSummary('beta'),
    title: 'Beta Writer',
    summary: 'Product docs and specs',
    hue: 'iris' as const,
    version: '0.9.0',
    tags: [] as string[],
    openDraftCount: 0,
    avg: 8.4,
    ratedCount: 2,
    taskCount: 3,
  }
  const c = {...makeSummary('gamma'), title: 'Gamma Ops', summary: 'Incident triage', hue: 'ochre' as const, version: '2.0.1', tags: ['ops'], openDraftCount: 1, avg: null, ratedCount: 0, taskCount: 1}
  const d1 = {
    ...makeDraftSummary('d1', 'alpha'),
    kind: 'train' as const,
    title: 'Sharpen review checklist',
    memberTitle: 'Alpha Reviewer',
    baseVersion: '1.1.0',
    added: 3,
    removed: 1,
    updatedAt: Date.now() - 5_000,
  }
  const d2 = {
    ...makeDraftSummary('d2', 'beta'),
    kind: 'create' as const,
    title: 'Initial bootstrap',
    memberTitle: 'Beta Writer',
    memberHue: 'iris' as const,
    baseVersion: null,
    added: 5,
    removed: 0,
    updatedAt: Date.now() - 120_000,
  }
  const top = [
    taskOf('top-1', {tmSlug: 'alpha', agentScore: 7, userScore: 9.6, taskSummary: 'Review auth flow'}),
    taskOf('top-2', {tmSlug: 'beta', agentScore: 8.5, userScore: null, taskSummary: 'Draft release notes'}),
    taskOf('top-3', {tmSlug: 'beta', agentScore: 6.4, userScore: null, taskSummary: 'Triage flaky test'}),
    taskOf('top-4', {tmSlug: 'gamma', agentScore: null, userScore: null, taskSummary: 'Unrated smoke check'}),
  ]
  return {
    teammates: [a, b, c],
    stats: {teammateCount: 3, draftBatchCount: 3, draftItemCount: 8, totalTaskCount: 10, ratedTaskCount: 7, weightedAvg: 8.86, sparkScores: [7.4, 8.1, 8.6, 9.2]},
    recentDrafts: [d1, d2],
    topTasks: top,
    boardRows: [
      boardRowOf('alpha', 'celadon', 9.2, 0.6, '1.2.0'),
      boardRowOf('beta', 'iris', 8.4, -0.4, '0.9.0'),
      boardRowOf('gamma', 'ochre', null, null, '2.0.1'),
      boardRowOf('delta-zero', 'moss', 8, 0),
    ],
  }
}

export function taskResultWith(items: TaskInvocation[], total = items.length, avg: number | null = 8.5, spark: number[] = [7.5, 8.5, 9]) {
  return {items, total, stats: {taskCount: total, ratedCount: Math.min(total, 3), avg, sparkScores: spark, versions: ['1.2.0', '1.1.0']}}
}

export interface MountHandle {
  host: HTMLElement
  root: Root
}

export function createHarness() {
  const mounts: MountHandle[] = []
  const mount = async (node: ReactElement): Promise<MountHandle> => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(node)
      await flush()
    })
    const handle = {host, root}
    mounts.push(handle)
    return handle
  }
  const renderInto = async (handle: MountHandle, node: ReactElement): Promise<void> => {
    await act(async () => {
      handle.root.render(node)
      await flush()
    })
  }
  const cleanup = async (): Promise<void> => {
    while (mounts.length > 0) {
      const entry = mounts.pop()
      if (entry !== undefined) {
        await act(async () => {
          entry.root.unmount()
        })
        entry.host.remove()
      }
    }
    for (const menu of [...document.querySelectorAll('[role="menu"]')]) menu.remove()
  }
  return {mount, renderInto, cleanup}
}

export async function clickNode(el: Element | null | undefined): Promise<void> {
  assert.ok(el instanceof HTMLElement, 'expected clickable element')
  await act(async () => {
    el.click()
    await flush()
  })
}

export async function setInputValue(input: Element | null | undefined, value: string): Promise<void> {
  assert.ok(input instanceof HTMLInputElement, 'expected input element')
  const view = input.ownerDocument.defaultView
  assert.ok(view !== null, 'expected window view')
  const desc = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')
  const setter: unknown = desc === undefined ? undefined : Reflect.get(desc, 'set')
  if (typeof setter !== 'function') throw new Error('expected value setter')
  await act(async () => {
    Reflect.apply(setter, input, [value])
    input.dispatchEvent(new view.Event('input', {bubbles: true}))
    await flush()
  })
}

export async function pressKey(key: string): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true}))
    await flush()
  })
}

export function findButtonByText(scope: ParentNode, label: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.trim() === label)
  assert.ok(found !== undefined, `missing button: ${label}`)
  return found
}
