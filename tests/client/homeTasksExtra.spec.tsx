// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act} from 'react'
import {afterEach, describe, expect, test} from 'vitest'
import {buildSparkline, scoreTier} from '../../src/client/format'
import {HomeView, formatSignedDelta, homeRelTime} from '../../src/client/views/HomeView'
import {TaskBoard, deltaBarWidth} from '../../src/client/views/TaskBoard'
import type {HomeData} from '../../src/shared/types'
import {clickNode, createHarness, findButtonByText, makeFlows, noop, portal, richHome, taskOf, t} from './homeTaskFixtures'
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

function buttonContaining(scope: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(scope.querySelectorAll('button')).find(b => b.textContent?.includes(text))
  assert.ok(found !== undefined, `missing button containing ${text}`)
  return found
}

function homeProps(store: Parameters<typeof HomeView>[0]['store'], extra: Partial<Parameters<typeof HomeView>[0]> = {}): Parameters<typeof HomeView>[0] {
  return {store, t, portal, flows: makeFlows(), onOpenCreate: noop, onOpenMember: noop, onOpenDraft: noop, ...extra}
}

describe('HomeView pure helpers and sparkline/scoreTier edges', () => {
  test('formatSignedDelta, homeRelTime and deltaBarWidth cover null/positive/negative/zero and all time units', () => {
    expect(formatSignedDelta(null)).toBe('—')
    expect(formatSignedDelta(0.65)).toBe('+0.7')
    expect(formatSignedDelta(-0.34)).toBe('-0.3')
    expect(formatSignedDelta(0)).toBe('0.0')
    expect(homeRelTime(t, 1000, 1010)).toBe(t('time.now'))
    expect(homeRelTime(t, 1000, 61_000)).toBe('1m ago')
    expect(homeRelTime(t, 1000, 1000 + 3_600_000)).toBe('1h ago')
    expect(homeRelTime(t, 1000, 1000 + 86_400_000 * 2)).toBe('2d ago')
    expect(deltaBarWidth(null)).toBe('0%')
    expect(deltaBarWidth(0.4)).toBe('10%')
    expect(deltaBarWidth(9)).toBe('100%')
    expect(deltaBarWidth(-2)).toBe('50%')
  })

  test('buildSparkline empty, single-point and many-point paths have no NaN and scoreTier tiers', () => {
    const empty = buildSparkline([], 120, 36)
    expect(empty.linePath).toBe('')
    const single = buildSparkline([8.5], 120, 36)
    expect(single.linePath.length).toBeGreaterThan(0)
    expect(single.linePath.includes('NaN')).toBe(false)
    const many = buildSparkline([6, 9.5, 7.2, 8.8, 10], 120, 36)
    expect(many.linePath.includes('NaN')).toBe(false)
    expect(many.areaPath.includes('NaN')).toBe(false)
    expect(many.linePath.startsWith('M ')).toBe(true)
    expect(scoreTier(9.2)).toBe('high')
    expect(scoreTier(8.4)).toBe('mid')
    expect(scoreTier(6.1)).toBe('low')
    expect(scoreTier(null)).toBe('none')
  })
})

describe('HomeView states, filters, and navigation callbacks', () => {
  test('loading overview renders skeletons without error banner and hero skeleton markers', async () => {
    const pending = Promise.withResolvers<HomeData>()
    const {store, calls} = setup({getOverview: () => pending.promise})
    const {host} = await harness.mount(<HomeView {...homeProps(store)} />)
    assert.notEqual(host.querySelector('[aria-busy="true"]'), null)
    assert.equal(host.querySelector('[role="alert"]'), null)
    assert.ok(host.textContent?.includes(t('home.heroTitle')))
    assert.ok(host.textContent?.includes('—'))
    assert.ok(countOf(calls, 'getOverview') >= 1)
    assert.ok(countOf(calls, 'listDrafts') >= 1)
    await act(async () => {
      pending.resolve(richHome())
      await flush()
    })
    assert.equal(host.querySelector('[aria-busy="true"]'), null)
  })

  test('error overview renders alert with retry that reloads overview', async () => {
    let fail = true
    const {store} = setup({getOverview: () => (fail ? Promise.reject(new Error('ov-down')) : Promise.resolve(richHome()))})
    const {host} = await harness.mount(<HomeView {...homeProps(store)} />)
    assert.ok(mustQuery(host, '[role="alert"]').textContent?.includes('ov-down'))
    assert.notEqual(host.querySelector('[aria-busy="true"]'), null)
    fail = false
    await clickNode(mustQuery(host, '[data-testid="home-retry"]'))
    assert.equal(host.querySelector('[role="alert"]'), null)
    assert.ok(host.textContent?.includes('8.9'))
  })

  test('empty overview renders dash avg, spark placeholder, and all empty section messages', async () => {
    const empty: HomeData = {
      teammates: [],
      stats: {teammateCount: 0, draftBatchCount: 0, draftItemCount: 0, totalTaskCount: 0, ratedTaskCount: 0, weightedAvg: null, sparkScores: []},
      recentDrafts: [],
      topTasks: [],
      boardRows: [],
    }
    const {store} = setup({getOverview: () => Promise.resolve(empty)})
    const {host} = await harness.mount(<HomeView {...homeProps(store)} />)
    assert.equal(mustQuery(host, '[aria-label="Recent trend"]').tagName, 'DIV')
    assert.ok(host.textContent?.includes(t('home.noRosterMatch')))
    assert.ok(host.textContent?.includes(t('home.allDraftsReviewed')))
    assert.ok(host.textContent?.includes(t('task.empty')))
  })

  test('weightedAvg null and single-point sparkScores render dash and svg path respectively', async () => {
    const home = richHome()
    home.stats.weightedAvg = null
    home.stats.sparkScores = [8.2]
    const {store} = setup({getOverview: () => Promise.resolve(home)})
    const {host} = await harness.mount(<HomeView {...homeProps(store)} />)
    const svg = mustQuery<SVGSVGElement>(host, 'svg[aria-label="Recent trend"]')
    assert.equal(svg.tagName.toLowerCase(), 'svg')
    assert.ok(svg.querySelectorAll('path').length >= 1)
  })

  test('loaded overview renders stats, roster filters, drafts, top tasks and invokes callbacks/selections', async () => {
    const {store} = setup({getOverview: () => Promise.resolve(richHome())})
    const created: string[] = []
    const members: string[] = []
    const drafts: string[] = []
    const boardOpens: string[] = []
    const {host} = await harness.mount(
      <HomeView
        store={store}
        t={t}
        portal={portal}
        flows={makeFlows()}
        onOpenCreate={tab => {
          created.push(tab)
        }}
        onOpenMember={slug => {
          members.push(slug)
        }}
        onOpenDraft={id => {
          drafts.push(id)
        }}
        onOpenBoard={() => {
          boardOpens.push('board')
        }}
      />,
    )
    assert.ok(host.textContent?.includes('8.9'))
    assert.equal(mustQuery(host, '[aria-label="Recent trend"]').tagName.toLowerCase(), 'svg')

    await clickNode(mustQuery(host, '[data-testid="home-hero-guide"]'))
    await clickNode(mustQuery(host, '[data-testid="home-hero-import"]'))
    await clickNode(mustQuery(document, '[data-testid="home-import-host-item"]'))
    assert.deepEqual(created, ['guide', 'import'])

    await clickNode(mustQuery(host, '[data-testid="home-open-board"]'))
    assert.deepEqual(boardOpens, ['board'])
    assert.equal(store.getSnapshot().selection.view, 'board')

    const group = mustQuery(host, '[role="group"]')
    const rosterGrid = mustQuery(host, '[data-testid="home-roster-grid"]')
    await clickNode(findButtonByText(group, t('home.filterDraft')))
    assert.equal(buttonsMatching(rosterGrid, 'Alpha Reviewer').length, 1)
    assert.equal(buttonsMatching(rosterGrid, 'Beta Writer').length, 0)
    await clickNode(findButtonByText(group, t('home.filterHigh')))
    assert.equal(buttonsMatching(rosterGrid, 'Alpha Reviewer').length, 1)
    assert.equal(buttonsMatching(rosterGrid, 'Gamma Ops').length, 0)
    await clickNode(findButtonByText(group, t('common.all')))
    assert.equal(buttonsMatching(rosterGrid, 'Beta Writer').length, 1)

    await clickNode(buttonContaining(host, 'Alpha Reviewer'))
    assert.deepEqual(members, ['alpha'])
    await clickNode(buttonContaining(host, 'beta title'))
    assert.deepEqual(members, ['alpha', 'beta'])

    await clickNode(buttonContaining(host, 'Sharpen review checklist'))
    assert.deepEqual(drafts, ['d1'])
    await clickNode(mustQuery(host, '[data-testid="home-go-inbox"]'))
    assert.equal(store.getSnapshot().selection.view, 'drafts')

    await clickNode(buttonContaining(host, 'Review auth flow'))
    const sel = store.getSnapshot().selection
    assert.equal(sel.view, 'member')
    assert.equal(sel.memberId, 'alpha')
    assert.equal(sel.tab, 'tasks')
  })

  test('roster high/draft filters yield empty state when no members match and board button works without onOpenBoard', async () => {
    const home = richHome()
    for (const m of home.teammates) {
      m.avg = 7.5
      m.openDraftCount = 0
    }
    const {store} = setup({getOverview: () => Promise.resolve(home)})
    const {host} = await harness.mount(<HomeView {...homeProps(store)} />)
    const group = mustQuery(host, '[role="group"]')
    await clickNode(findButtonByText(group, t('home.filterHigh')))
    assert.ok(host.textContent?.includes(t('home.noRosterMatch')))
    await clickNode(findButtonByText(group, t('home.filterDraft')))
    assert.ok(host.textContent?.includes(t('home.noRosterMatch')))
    await clickNode(mustQuery(host, '[data-testid="home-open-board"]'))
    assert.equal(store.getSnapshot().selection.view, 'board')
  })
})

function buttonsMatching(scope: ParentNode, text: string): HTMLButtonElement[] {
  return Array.from(scope.querySelectorAll('button')).filter(b => b.textContent?.includes(text))
}

describe('TaskBoard matrix, filters, and states', () => {
  test('loading skeleton and error overview with retry then loaded board rows and delta branches', async () => {
    const first = Promise.withResolvers<HomeData>()
    let mode: 'pending' | 'fail' | 'ok' = 'pending'
    const {store} = setup({
      getOverview: () => {
        if (mode === 'pending') return first.promise
        if (mode === 'fail') return Promise.reject(new Error('board-ov-fail'))
        return Promise.resolve(richHome())
      },
    })
    const openedSessions: string[] = []
    const onOpenSession = (id: string): void => {
      openedSessions.push(id)
    }
    const {host} = await harness.mount(<TaskBoard store={store} t={t} portal={portal} onOpenSession={onOpenSession} />)
    assert.notEqual(host.querySelector('[aria-busy="true"]'), null)
    assert.equal(host.querySelector('[role="alert"]'), null)

    mode = 'fail'
    first.reject(new Error('board-ov-fail'))
    await act(async () => {
      await flush()
    })
    assert.ok(mustQuery(host, '[role="alert"]').textContent?.includes('board-ov-fail'))

    mode = 'ok'
    await clickNode(findButtonByText(mustQuery(host, '[role="alert"]'), t('common.retry')))
    assert.equal(host.querySelector('[role="alert"]'), null)
    assert.ok(host.textContent?.includes('+0.6'))
    assert.ok(host.textContent?.includes('-0.4'))
    assert.ok(host.textContent?.includes('—'))
    assert.ok(host.textContent?.includes('0.0'))
  })

  test('board row click dispatches member training selection without onOpenMember and calls prop when given', async () => {
    const {store} = setup({
      getOverview: () => Promise.resolve(richHome()),
      listTasks: () => Promise.resolve({items: [taskOf('board-t1', {rootSessionId: 'sess-b1'})], total: 1, stats: {taskCount: 1, ratedCount: 1, avg: 9, sparkScores: [9], versions: ['1.2.0']}}),
    })
    const view1 = await harness.mount(<TaskBoard store={store} t={t} portal={portal} onOpenSession={noop} />)
    await clickNode(buttonContaining(view1.host, 'beta title'))
    const sel = store.getSnapshot().selection
    assert.equal(sel.view, 'member')
    assert.equal(sel.memberId, 'beta')
    assert.equal(sel.tab, 'training')

    const memberCalls: string[] = []
    const view2 = await harness.mount(
      <TaskBoard
        store={store}
        t={t}
        portal={portal}
        onOpenSession={noop}
        onOpenMember={slug => {
          memberCalls.push(slug)
        }}
      />,
    )
    await clickNode(buttonContaining(view2.host, 'alpha title'))
    assert.deepEqual(memberCalls, ['alpha'])
  })

  test('member filter pills reload tasks with tmSlug queryKey and TaskList session callback fires', async () => {
    const {store, calls} = setup({
      getOverview: () => Promise.resolve(richHome()),
      listTasks: req => {
        const slug = req.tmSlug ?? 'alpha'
        const items = [taskOf(`bt-${slug}`, {tmSlug: slug, rootSessionId: `rs-${req.tmSlug ?? 'all'}`})]
        const stats = {taskCount: 1, ratedCount: 0, avg: null, sparkScores: [], versions: []}
        return Promise.resolve({items, total: 1, stats})
      },
    })
    const sessions: string[] = []
    const onOpenSession = (id: string): void => {
      sessions.push(id)
    }
    const {host} = await harness.mount(<TaskBoard store={store} t={t} portal={portal} onOpenSession={onOpenSession} />)
    assert.deepEqual(lastArg(calls, 'listTasks'), {limit: 50})
    const group = mustQuery(host, '[role="group"]')
    await clickNode(findButtonByText(group, 'Beta Writer'))
    assert.deepEqual(lastArg(calls, 'listTasks'), {tmSlug: 'beta', limit: 50})
    assert.notEqual(store.getSnapshot().taskLists['board:beta'], undefined)
    await clickNode(findButtonByText(group, t('common.all')))

    await clickNode(findButtonByText(host, t('task.openSession')))
    assert.deepEqual(sessions, ['rs-all'])
  })

  test('empty boardRows renders empty placeholder row', async () => {
    const home = richHome()
    home.boardRows = []
    const {store} = setup({getOverview: () => Promise.resolve(home)})
    const {host} = await harness.mount(<TaskBoard store={store} t={t} portal={portal} onOpenSession={noop} />)
    assert.ok(host.textContent?.includes(t('task.empty')))
  })
})
