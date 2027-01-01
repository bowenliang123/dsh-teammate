// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, useSyncExternalStore, type ReactElement} from 'react'
import {afterEach, describe, expect, test} from 'vitest'
import type {TeamStore} from '../../src/client/store'
import {
  TaskList,
  buildTaskReq,
  deltaTone,
  effectiveTaskScore,
  errorMessage,
  formatDelta,
  formatDurationMs,
  formatTokens,
  relativeTimeText,
  shouldLoadMore,
  taskQueryKey,
} from '../../src/client/views/TaskList'
import {TasksTab} from '../../src/client/views/TasksTab'
import type {TaskListResult} from '../../src/shared/types'
import {clickNode, createHarness, findButtonByText, noop, portal, pressKey, richHome, richTasks, setInputValue, t, taskOf, taskResultWith} from './homeTaskFixtures'
import {countOf, flush, lastArg, setup} from './storeSpecHelpers'

const harness = createHarness()

afterEach(async () => {
  await harness.cleanup()
})

function mustQuery<T extends Element = HTMLElement>(scope: ParentNode, selector: string): T {
  const el = scope.querySelector<T>(selector)
  assert.ok(el !== null, `missing selector ${selector}`)
  return el
}

function inTask(host: HTMLElement, id: string): HTMLElement {
  return mustQuery(host, `[data-task-id="${id}"]`)
}

function openMenu(): HTMLElement {
  return mustQuery(document, '[role="menu"]')
}

function findButtonOrNull(scope: ParentNode, label: string): HTMLButtonElement | null {
  return Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.trim() === label) ?? null
}

function noMenu(): void {
  assert.equal(document.querySelector('[role="menu"]'), null)
}

async function fireScroll(el: HTMLElement, top: number, clientH: number, scrollH: number): Promise<void> {
  await act(async () => {
    Object.defineProperty(el, 'scrollTop', {value: top, configurable: true})
    Object.defineProperty(el, 'clientHeight', {value: clientH, configurable: true})
    Object.defineProperty(el, 'scrollHeight', {value: scrollH, configurable: true})
    el.dispatchEvent(new Event('scroll', {bubbles: true}))
    await flush()
  })
}

function ConnectedList(props: {store: TeamStore; queryKey: string; tmSlug?: string; version?: string}): ReactElement {
  const snap = useSyncExternalStore(props.store.subscribe, props.store.getSnapshot)
  const slice = snap.taskLists[props.queryKey]

  return (
    <TaskList
      store={props.store}
      t={t}
      items={slice?.items ?? []}
      total={slice?.total ?? 0}
      queryKey={props.queryKey}
      {...(props.tmSlug !== undefined ? {tmSlug: props.tmSlug} : {})}
      {...(props.version !== undefined ? {version: props.version} : {})}
      portal={portal}
      onOpenSession={noop}
    />
  )
}

describe('TaskList pure helpers', () => {
  test('shouldLoadMore covers near-bottom, far, boundary, and hasMore false', () => {
    expect(shouldLoadMore(800, 1200, 300, true)).toBe(true)
    expect(shouldLoadMore(100, 1200, 300, true)).toBe(false)
    expect(shouldLoadMore(900, 1200, 300, false)).toBe(false)
    expect(shouldLoadMore(780, 1200, 300, true)).toBe(false)
  })

  test('taskQueryKey and buildTaskReq handle all optional combinations', () => {
    expect(taskQueryKey('m1', '1.2.0')).toBe('m1:1.2.0')
    expect(taskQueryKey('m1', null)).toBe('m1:')
    expect(taskQueryKey('m1', undefined)).toBe('m1:')
    expect(taskQueryKey('board')).toBe('board:')
    expect(buildTaskReq()).toEqual({})
    expect(buildTaskReq('m1')).toEqual({tmSlug: 'm1'})
    expect(buildTaskReq(undefined, '2.0.0')).toEqual({version: '2.0.0'})
    expect(buildTaskReq('m1', '2.0.0')).toEqual({tmSlug: 'm1', version: '2.0.0'})
  })

  test('formatting, score precedence, delta tone, error message, and relative time helpers', () => {
    expect(effectiveTaskScore({agentScore: 7, userScore: 9})).toBe(9)
    expect(effectiveTaskScore({agentScore: 7, userScore: null})).toBe(7)
    expect(effectiveTaskScore({agentScore: null, userScore: null})).toBe(null)
    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(1500)).toBe('1.5k')
    expect(formatTokens(1_500_000)).toBe('1.50M')
    expect(formatDurationMs(null)).toBe('—')
    expect(formatDurationMs(420)).toBe('420ms')
    expect(formatDurationMs(2_500)).toBe('2.5s')
    expect(formatDurationMs(65_000)).toBe('1m 5s')
    expect(formatDelta(null)).toBe('—')
    expect(formatDelta(0.64)).toBe('+0.6')
    expect(formatDelta(-0.42)).toBe('-0.4')
    expect(formatDelta(0)).toBe('0.0')
    expect(deltaTone(null)).toBe('none')
    expect(deltaTone(0)).toBe('none')
    expect(deltaTone(0.5)).toBe('pos')
    expect(deltaTone(-0.5)).toBe('neg')
    expect(errorMessage(new Error('boom'), 'fb')).toBe('boom')
    expect(errorMessage('str-fail', 'fb')).toBe('str-fail')
    expect(errorMessage({code: 1}, 'fb')).toBe('fb')
    expect(relativeTimeText(t, 1000, 1010)).toBe('Just now')
    expect(relativeTimeText(t, 1000, 121_000)).toBe('2m ago')
    expect(relativeTimeText(t, 1000, 1000 + 7_200_000)).toBe('2h ago')
    expect(relativeTimeText(t, 1000, 1000 + 259_200_000)).toBe('3d ago')
  })
})

describe('TaskList component rendering and scroll', () => {
  test('renders all score tiers, precedence labels, metrics null/populated, statuses, comments and session button', async () => {
    const {store} = setup({getOverview: () => Promise.resolve(richHome())})
    await act(async () => {
      await store.ensureOverview()
      await flush()
    })
    const items = [...richTasks(), taskOf('inv-foreign', {tmSlug: 'not-in-roster', status: 'completed'})]
    const opened: string[] = []
    const onOpenSession = (id: string): void => {
      opened.push(id)
    }
    const {host} = await harness.mount(<TaskList store={store} t={t} items={items} total={items.length} queryKey="tl-rich" portal={portal} onOpenSession={onOpenSession} />)
    assert.equal(host.querySelectorAll('article[data-task-id]').length, 5)

    const high = inTask(host, 'inv-high')
    assert.equal(mustQuery(high, '[data-tier]').getAttribute('data-tier'), 'high')
    assert.ok(high.textContent?.includes('9.4'))
    assert.ok(high.textContent?.includes(t('task.scoreByMain')))
    assert.ok(high.textContent?.includes(t('task.rate')))
    assert.ok(high.textContent?.includes('Clear and accurate'))
    assert.ok(high.textContent?.includes('—'))
    assert.ok(high.textContent?.includes(t('task.openSession')))

    const mid = inTask(host, 'inv-mid')
    assert.equal(mustQuery(mid, '[data-tier]').getAttribute('data-tier'), 'mid')
    assert.ok(mid.textContent?.includes('8.6'))
    assert.ok(mid.textContent?.includes(t('task.scoreByUser')))
    assert.ok(mid.textContent?.includes(t('task.reRate')))
    assert.ok(mid.textContent?.includes('running'))
    assert.ok(mid.textContent?.includes('1.4k'))
    assert.ok(mid.textContent?.includes('450ms'))
    assert.ok(mid.textContent?.includes('Solid improvement'))
    assert.ok(mid.textContent?.includes('#2'))

    const low = inTask(host, 'inv-low')
    assert.equal(mustQuery(low, '[data-tier]').getAttribute('data-tier'), 'low')
    assert.ok(low.textContent?.includes('1.25M'))
    assert.ok(low.textContent?.includes('1m 5s'))
    assert.ok(low.textContent?.includes('error'))

    const none = inTask(host, 'inv-none')
    assert.equal(mustQuery(none, '[data-tier]').getAttribute('data-tier'), 'none')
    assert.ok(none.textContent?.includes('aborted'))
    assert.ok(none.textContent?.includes(t('task.unrated')))

    const foreign = inTask(host, 'inv-foreign')
    assert.ok(foreign.textContent?.includes('not-in-roster'))
    assert.ok(host.textContent?.includes(`5 / 5 ${t('task.tasksUnit')}`))

    await clickNode(findButtonByText(foreign, t('task.openSession')))
    assert.deepEqual(opened, ['root-inv-foreign'])
  })

  test('empty state, loading skeletons, loading-scroll guard, and slice error banner', async () => {
    const {store, calls} = setup()
    const emptyView = await harness.mount(<TaskList store={store} t={t} items={[]} total={0} queryKey="q-empty" portal={portal} onOpenSession={noop} />)
    assert.ok(emptyView.host.textContent?.includes(t('task.empty')))
    assert.equal(emptyView.host.querySelector('[aria-busy="true"]'), null)

    const pending = Promise.withResolvers<TaskListResult>()
    const {store: loadStore, calls: loadCalls} = setup({listTasks: () => pending.promise})
    await act(async () => {
      void loadStore.ensureTasks('q-load', {})
      await flush()
    })
    const loadingView = await harness.mount(<TaskList store={loadStore} t={t} items={[]} total={0} queryKey="q-load" portal={portal} onOpenSession={noop} />)
    assert.notEqual(loadingView.host.querySelector('[aria-busy="true"]'), null)
    await fireScroll(mustQuery(loadingView.host, '[data-testid="task-scroll"]'), 900, 200, 1100)
    assert.equal(countOf(loadCalls, 'listTasks'), 1)
    await act(async () => {
      pending.reject(new Error('tasks-boom'))
      await flush()
    })
    assert.ok(mustQuery(loadingView.host, '[role="alert"]').textContent?.includes('tasks-boom'))
    assert.equal(countOf(calls, 'listTasks'), 0)
  })

  test('scroll near-bottom loads more, near-top/all-loaded skip, loadingMore guards and spinner, load-more button', async () => {
    let blockMore = false
    const pendingMore = Promise.withResolvers<TaskListResult>()
    let page = 0
    const {store, calls} = setup({
      listTasks: () => {
        page += 1
        if (blockMore) return pendingMore.promise
        if (page === 1) return Promise.resolve(taskResultWith([taskOf('p1', {startedAt: 1000})], 4))
        if (page === 2) return Promise.resolve(taskResultWith([taskOf('p2', {startedAt: 900})], 4))
        return Promise.resolve(taskResultWith([taskOf('p3', {startedAt: 800})], 4))
      },
    })
    await act(async () => {
      await store.ensureTasks('q-more', {tmSlug: 'm1', version: '1.2.0'})
      await flush()
    })
    const {host} = await harness.mount(<ConnectedList store={store} queryKey="q-more" tmSlug="m1" version="1.2.0" />)
    const scroller = mustQuery(host, '[data-testid="task-scroll"]')

    await fireScroll(scroller, 0, 300, 1000)
    assert.equal(countOf(calls, 'listTasks'), 1)

    await fireScroll(scroller, 700, 300, 1000)
    assert.equal(countOf(calls, 'listTasks'), 2)
    const moreArg = lastArg(calls, 'listTasks') as Record<string, unknown>
    assert.deepEqual([moreArg.tmSlug, moreArg.version, moreArg.limit, moreArg.beforeStartedAt, typeof moreArg.beforeId], ['m1', '1.2.0', 50, 1000, 'string'])

    blockMore = true
    await act(async () => {
      void store.loadMoreTasks('q-more', {tmSlug: 'm1', version: '1.2.0'})
      await flush()
    })
    assert.ok(host.textContent?.includes(t('common.loadingMore')))
    assert.equal(findButtonOrNull(host, t('common.loadMore')), null)
    await fireScroll(scroller, 980, 300, 1000)
    assert.equal(countOf(calls, 'listTasks'), 3)

    await act(async () => {
      pendingMore.resolve(taskResultWith([taskOf('p3', {startedAt: 800})], 3))
      await flush()
    })
    assert.ok(!host.textContent?.includes(t('common.loadingMore')))
    assert.ok(host.textContent?.includes(`3 / 3 ${t('task.tasksUnit')}`))
    await fireScroll(scroller, 990, 300, 1000)
    assert.equal(countOf(calls, 'listTasks'), 3)

    const plainPending = Promise.withResolvers<TaskListResult>()
    let plainCalls = 0
    const {store: plainStore, calls: plainApiCalls} = setup({
      listTasks: () => {
        plainCalls += 1
        if (plainCalls === 1) return Promise.resolve(taskResultWith([taskOf('only-1', {startedAt: 555})], 10))
        if (plainCalls === 2) return plainPending.promise
        return Promise.resolve(taskResultWith([taskOf('only-3', {startedAt: 300})], 10))
      },
    })
    await act(async () => {
      await plainStore.ensureTasks('plain-q', {})
      await flush()
    })
    const plainView = await harness.mount(<ConnectedList store={plainStore} queryKey="plain-q" />)
    await fireScroll(mustQuery(plainView.host, '[data-testid="task-scroll"]'), 900, 100, 1000)
    assert.equal(plainCalls, 2)
    assert.deepEqual(lastArg(plainApiCalls, 'listTasks'), {limit: 50, beforeStartedAt: 555, beforeId: 'only-1'})
    await act(async () => {
      plainPending.resolve(taskResultWith([taskOf('only-2', {startedAt: 400})], 10))
      await flush()
    })
    await fireScroll(mustQuery(plainView.host, '[data-testid="task-scroll"]'), 950, 100, 1000)
    assert.equal(plainCalls, 3)
  })
})
describe('TaskList rating popover and TasksTab', () => {
  test('rating popover opens, toggles, submits with and without comment, and closes on success', async () => {
    const {store, calls} = setup()
    const {host} = await harness.mount(<TaskList store={store} t={t} items={richTasks()} total={4} queryKey="q-rate" portal={portal} onOpenSession={noop} />)
    noMenu()
    const rateBtn = findButtonByText(inTask(host, 'inv-high'), t('task.rate'))

    await clickNode(rateBtn)
    assert.notEqual(document.querySelector('[role="menu"]'), null)
    assert.equal(openMenu().querySelectorAll('[data-score]').length, 10)
    await clickNode(rateBtn)
    noMenu()

    await clickNode(rateBtn)
    await setInputValue(mustQuery(openMenu(), 'input'), '  Looks great  ')
    assert.equal(mustQuery<HTMLInputElement>(openMenu(), 'input').value, '  Looks great  ')
    await clickNode(mustQuery(openMenu(), '[data-score="7"]'))
    await act(async () => {
      await flush()
    })
    noMenu()
    assert.deepEqual(lastArg(calls, 'rateTask'), {invocationId: 'inv-high', score: 7, comment: 'Looks great'})

    await clickNode(rateBtn)
    await clickNode(mustQuery(openMenu(), '[data-score="3"]'))
    await act(async () => {
      await flush()
    })
    noMenu()
    assert.deepEqual(lastArg(calls, 'rateTask'), {invocationId: 'inv-high', score: 3})
  })

  test('rating rejection pushes notice for Error/string/object and popover closes via cancel, Escape, outside', async () => {
    let mode: 'ok' | 'error' | 'str' | 'obj' = 'error'
    const {store} = setup({
      rateTask: req => {
        if (mode === 'error') return Promise.reject(new Error('rate denied'))
        if (mode === 'str') return Promise.reject('str-fail')
        if (mode === 'obj') return Promise.reject({code: 9})
        return Promise.resolve({invocation: taskOf(req.invocationId, {userScore: req.score})})
      },
    })
    const {host} = await harness.mount(<TaskList store={store} t={t} items={richTasks()} total={4} queryKey="q-rate-err" portal={portal} onOpenSession={noop} />)
    await clickNode(findButtonByText(inTask(host, 'inv-mid'), t('task.reRate')))

    await clickNode(mustQuery(openMenu(), '[data-score="4"]'))
    assert.equal(store.getSnapshot().notice?.text, 'rate denied')
    mode = 'str'
    await clickNode(mustQuery(openMenu(), '[data-score="5"]'))
    assert.equal(store.getSnapshot().notice?.text, 'str-fail')
    mode = 'obj'
    await clickNode(mustQuery(openMenu(), '[data-score="6"]'))
    assert.equal(store.getSnapshot().notice?.text, t('task.rate'))
    assert.notEqual(document.querySelector('[role="menu"]'), null)

    await clickNode(findButtonByText(openMenu(), t('common.cancel')))
    noMenu()

    await clickNode(findButtonByText(inTask(host, 'inv-mid'), t('task.reRate')))
    await pressKey('Escape')
    noMenu()

    await clickNode(findButtonByText(inTask(host, 'inv-mid'), t('task.reRate')))
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    await act(async () => {
      outside.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}))
      await flush()
    })
    noMenu()
    outside.remove()
  })

  test('TasksTab loads on mount, switches version filter queryKey, toggles sparkline and avg states, reloads on tmSlug change', async () => {
    const {store, calls} = setup({
      listTasks: req => {
        if (req.version === '1.2.0') return Promise.resolve(taskResultWith(richTasks(), 4, 9.1, [8, 8.8, 9.4]))
        return Promise.resolve(taskResultWith(richTasks().slice(0, 2), 2, null, []))
      },
    })
    const openedIds: string[] = []
    const onOpenSession = (id: string): void => {
      openedIds.push(id)
    }
    const {host, renderInto} = await harness
      .mount(<TasksTab store={store} t={t} portal={portal} tmSlug="alpha" currentVersion="1.2.0" onOpenSession={onOpenSession} />)
      .then(h => ({host: h.host, renderInto: (node: ReactElement) => harness.renderInto(h, node)}))
    assert.equal(mustQuery(host, '[data-testid="tasks-spark-empty"]').tagName, 'DIV')
    assert.deepEqual(lastArg(calls, 'listTasks'), {tmSlug: 'alpha', limit: 50})
    assert.ok(host.textContent?.includes(`${t('version.current')} 1.2.0`))

    const group = mustQuery(host, '[role="group"]')
    await clickNode(findButtonByText(group, '1.2.0'))
    assert.deepEqual(lastArg(calls, 'listTasks'), {tmSlug: 'alpha', version: '1.2.0', limit: 50})
    assert.notEqual(host.querySelector('[data-testid="tasks-spark-svg"]'), null)
    assert.equal(host.querySelector('[data-testid="tasks-spark-empty"]'), null)
    assert.ok(mustQuery(host, '[data-testid="tasks-tab"]').textContent?.includes('9.1'))

    await clickNode(findButtonByText(group, t('common.all')))
    assert.notEqual(host.querySelector('[data-testid="tasks-spark-empty"]'), null)

    await renderInto(<TasksTab store={store} t={t} portal={portal} tmSlug="beta" currentVersion="0.9.0" onOpenSession={onOpenSession} />)
    assert.deepEqual(lastArg(calls, 'listTasks'), {tmSlug: 'beta', limit: 50})
    assert.ok(host.textContent?.includes(`${t('version.current')} 0.9.0`))
  })

  test('TasksTab reflects rated score from store slice after rateTask resolves', async () => {
    const {store} = setup({listTasks: () => Promise.resolve(taskResultWith(richTasks(), 4))})
    const {host} = await harness.mount(<TasksTab store={store} t={t} portal={portal} tmSlug="alpha" currentVersion="1.2.0" onOpenSession={noop} />)
    const cardBefore = inTask(host, 'inv-high')
    assert.ok(cardBefore.textContent?.includes(t('task.scoreByMain')))
    await clickNode(findButtonByText(cardBefore, t('task.rate')))
    await clickNode(mustQuery(openMenu(), '[data-score="6"]'))
    await act(async () => {
      await flush()
    })
    const cardAfter = inTask(host, 'inv-high')
    assert.ok(cardAfter.textContent?.includes('6.0'))
    assert.ok(cardAfter.textContent?.includes(t('task.scoreByUser')))
  })
})
