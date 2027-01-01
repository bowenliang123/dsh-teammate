// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, describe, expect, test} from 'vitest'
import {DICTS, createDictTranslate} from '../../src/client/i18n'
import {activeTaskQueryKeys, appendTaskItems, computeMoreTasksWindow, computeOlderWindow, mergeOlderItems} from '../../src/client/pagination'
import {Popover} from '../../src/client/popover'
import {openSessionByKind} from '../../src/client/sessionFlows'
import {TmMarkdown} from '../../src/client/uiAtoms'
import type {SessionBindingDto, TaskInvocation, TranscriptItem} from '../../src/shared/types'
import {setup} from './storeSpecHelpers'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c()
})
const zhT = createDictTranslate(DICTS.zh)

function mountEl(el: ReturnType<typeof createElement>): {host: HTMLElement; unmount: () => Promise<void>} {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  act(() => {
    root.render(el)
  })
  const unmount = async (): Promise<void> => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
  cleanups.push(unmount)
  return {host, unmount}
}

const trItem = (key: string): TranscriptItem => ({key, kind: 'user', text: key})
const inv = (id: string): TaskInvocation => ({
  id,
  tmSlug: 'm1',
  tmVersion: '0.1.0',
  rootSessionId: 'r1',
  childSessionId: 'c1',
  childAgentName: null,
  segment: 1,
  startEventIndex: 0,
  endEventIndex: null,
  taskSummary: 't',
  startedAt: 10,
  endedAt: 20,
  status: 'completed',
  metrics: null,
  agentScore: null,
  agentComment: null,
  userScore: null,
  userComment: null,
  updatedAt: 20,
})

describe('review fix pure pagination helpers', () => {
  test('computeOlderWindow handles empty page, bottom-kept merge, cap-zero and bottom-trimmed sliding window', () => {
    const cur = {items: [trItem('b'), trItem('c')], startItemIndex: 1, endItemIndex: 3}
    const emptyPage = {items: [], startItemIndex: 1, totalItems: 3, hasMoreBefore: true, running: true}
    const r0 = computeOlderWindow(cur, emptyPage)
    assert.equal(r0.startItemIndex, 1)
    assert.equal(r0.hasMoreBefore, true)
    const r1 = computeOlderWindow(cur, {items: [trItem('a'), trItem('b')], startItemIndex: 0, totalItems: 4, hasMoreBefore: false, running: false})
    assert.deepEqual(
      r1.items.map(i => i.key),
      ['a', 'b', 'c'],
    )
    assert.deepEqual([r1.startItemIndex, r1.endItemIndex, r1.hasMoreBefore], [0, 3, false])
    const rZero = computeOlderWindow(cur, {items: [trItem('a')], startItemIndex: 0, totalItems: 4, hasMoreBefore: true, running: false}, 0)
    assert.equal(rZero.items.length, 0)
    assert.equal(rZero.hasMoreBefore, true)
    const curMany = {items: [trItem('c'), trItem('d'), trItem('e')], startItemIndex: 2, endItemIndex: 5}
    const rCap = computeOlderWindow(curMany, {items: [trItem('a'), trItem('b')], startItemIndex: 0, totalItems: 6, hasMoreBefore: false, running: false}, 3)
    assert.deepEqual(
      rCap.items.map(i => i.key),
      ['a', 'b', 'c'],
    )
    assert.equal(rCap.endItemIndex, rCap.startItemIndex + 3)
  })

  test('computeMoreTasksWindow and appendTaskItems slide bottom and track fetchedCount/hasMore', () => {
    const cur = {items: [inv('i1'), inv('i2')]}
    const w1 = computeMoreTasksWindow(cur, [inv('i2'), inv('i3')], 5, 10)
    assert.deepEqual(
      w1.items.map(i => i.id),
      ['i1', 'i2', 'i3'],
    )
    assert.deepEqual([w1.fetchedCount, w1.hasMore], [3, true])
    const w2 = computeMoreTasksWindow({items: w1.items, fetchedCount: w1.fetchedCount}, [inv('i4'), inv('i5')], 5, 3)
    assert.deepEqual(
      w2.items.map(i => i.id),
      ['i3', 'i4', 'i5'],
    )
    assert.deepEqual([w2.fetchedCount, w2.hasMore], [5, false])
    const w3 = computeMoreTasksWindow(cur, [], 5, 3)
    assert.equal(w3.hasMore, false)
    assert.deepEqual(appendTaskItems(cur.items, [inv('i9')], 0), [])
    assert.deepEqual(mergeOlderItems([trItem('a')], [trItem('z')], 0), [])
  })

  test('activeTaskQueryKeys selects board keys on board and member keys only on member tasks', () => {
    const taskLists = {'board:': {}, 'board:v1': {}, 'm1:': {}, 'm1:1.0.0': {}, 'm2:': {}}
    assert.deepEqual(activeTaskQueryKeys({selection: {view: 'board'}, taskLists}).sort(), ['board:', 'board:v1'])
    assert.deepEqual(activeTaskQueryKeys({selection: {view: 'member', tab: 'tasks', memberId: 'm1'}, taskLists}).sort(), ['m1:', 'm1:1.0.0'])
    assert.deepEqual(activeTaskQueryKeys({selection: {view: 'member', tab: 'resume', memberId: 'm1'}, taskLists}), [])
    assert.deepEqual(activeTaskQueryKeys({selection: {view: 'member', tab: 'tasks', memberId: ''}, taskLists}), [])
    assert.deepEqual(activeTaskQueryKeys({selection: {view: 'home'}, taskLists}), [])
  })
})

describe('openSessionByKind routing branches', () => {
  const mkStore = (kind: 'training' | 'chat' | undefined, tmSlug: string) => {
    const actions: unknown[] = []
    const b: SessionBindingDto | undefined =
      kind === undefined
        ? undefined
        : {sessionId: 's1', tmSlug, kind, purpose: 'train', title: 't', activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 1, live: true, memberDeleted: false}
    return {
      actions,
      store: {
        getSnapshot: () => ({sessionBindings: b === undefined ? [] : [b]}),
        dispatchSelection: (a: unknown): void => {
          actions.push(a)
        },
      },
    }
  }

  test('routes training to workbench, chat with uiWorkspace to native, without uiWorkspace falls back to workbench', () => {
    const opened: string[] = []
    const ui = {
      openSession: (id: string) => {
        opened.push(id)
      },
    } as never
    const t1 = mkStore('training', 'm-train')
    expect(openSessionByKind(t1.store, ui, 's1', 'fb')).toBe('workbench')
    expect((t1.actions[0] as {memberId: string}).memberId).toBe('m-train')
    const t2 = mkStore('training', '')
    openSessionByKind(t2.store, ui, 's1', 'fb-slug')
    expect((t2.actions[0] as {memberId: string}).memberId).toBe('fb-slug')
    const c1 = mkStore('chat', 'm-chat')
    expect(openSessionByKind(c1.store, ui, 's1', 'fb')).toBe('native')
    expect(opened).toEqual(['s1'])
    expect(c1.actions.length).toBe(0)
    expect(openSessionByKind(c1.store, undefined, 's1', 'fb')).toBe('workbench')
    expect((c1.actions[0] as {memberId: string}).memberId).toBe('m-chat')
    const u1 = mkStore(undefined, '')
    expect(openSessionByKind(u1.store, undefined, 's1', 'fb-unk')).toBe('workbench')
    expect((u1.actions[0] as {memberId: string}).memberId).toBe('fb-unk')
  })
})

describe('Popover focus restore, resize reposition and TmMarkdown localized labels', () => {
  test('Escape closes and focuses anchor, resize listener updates position style, unmount cleans listeners', async () => {
    const btn = document.createElement('button')
    document.body.appendChild(btn)
    let topVal = 100
    btn.getBoundingClientRect = () => ({top: topVal, bottom: topVal + 30, left: 20, right: 60, width: 40, height: 30, x: 20, y: topVal, toJSON: () => ({})})
    let closed = 0
    const m = mountEl(
      createElement(Popover, {
        open: true,
        onClose: () => {
          closed += 1
        },
        anchorEl: btn,
        children: createElement('div', null, 'menu-body'),
      } as never),
    )
    expect(document.querySelector('[role="menu"]')).not.toBeNull()
    const beforeTop = (document.querySelector('[role="menu"]') as HTMLElement).style.top
    topVal = 300
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    const afterTop = (document.querySelector('[role="menu"]') as HTMLElement).style.top
    expect(afterTop).not.toBe(beforeTop)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}))
    })
    expect(closed).toBe(0)
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))
    })
    expect(closed).toBe(1)
    expect(document.activeElement).toBe(btn)
    await m.unmount()
    topVal = 500
    window.dispatchEvent(new Event('resize'))
    btn.remove()
  })

  test('TmMarkdown uses localized labels and compact variant when t and variant given, default otherwise', () => {
    const m1 = mountEl(createElement(TmMarkdown, {text: 'hi', t: zhT, variant: 'compact'}))
    const el1 = m1.host.querySelector('[data-primitive="markdown"]')
    assert.ok(el1 !== null)
    assert.equal(el1.getAttribute('data-variant'), 'compact')
    const m2 = mountEl(createElement(TmMarkdown, {text: 'hi2'}))
    const el2 = m2.host.querySelector('[data-primitive="markdown"]')
    assert.equal(el2?.getAttribute('data-variant'), 'body')
  })
})

describe('store pagination epoch invalidation on fresh loads', () => {
  test('fresh ensureTranscript during loadOlderTranscript drops stale older page', async () => {
    let resolveOlder: ((v: unknown) => void) | undefined
    const olderGate = new Promise(r => {
      resolveOlder = r
    })
    const {store} = setup({
      readTranscript: (req: {beforeItemIndex?: number}) =>
        req.beforeItemIndex !== undefined ? (olderGate as never) : Promise.resolve({items: [trItem('n1')], totalItems: 10, startItemIndex: 9, endItemIndex: 10, hasMoreBefore: true, running: false}),
    })
    await store.ensureTranscript('s1')
    const pOld = store.loadOlderTranscript('s1')
    await Promise.resolve()
    await store.ensureTranscript('s1', true)
    if (resolveOlder !== undefined) resolveOlder({items: [trItem('stale-old')], totalItems: 10, startItemIndex: 0, endItemIndex: 1, hasMoreBefore: false, running: false})
    await pOld
    assert.deepEqual(
      store.getSnapshot().transcripts['s1']?.items.map(i => i.key),
      ['n1'],
    )
    store.dispose()
  })

  test('fresh ensureTasks during loadMoreTasks drops stale more page and beforeId is sent', async () => {
    const seen: unknown[] = []
    let resolveMore: ((v: unknown) => void) | undefined
    const moreGate = new Promise(r => {
      resolveMore = r
    })
    const {store} = setup({
      listTasks: (req: {beforeStartedAt?: number}) => {
        seen.push(req)
        return req.beforeStartedAt !== undefined ? (moreGate as never) : Promise.resolve({items: [inv('i1')], total: 5, stats: {taskCount: 5, ratedCount: 0, avg: null, sparkScores: [], versions: []}})
      },
    })
    await store.ensureTasks('q1', {})
    const pMore = store.loadMoreTasks('q1', {})
    await Promise.resolve()
    await store.ensureTasks('q1', {}, true)
    if (resolveMore !== undefined) resolveMore({items: [inv('stale')], total: 5, stats: {taskCount: 5, ratedCount: 0, avg: null, sparkScores: [], versions: []}})
    await pMore
    assert.deepEqual(
      store.getSnapshot().taskLists['q1']?.items.map(i => i.id),
      ['i1'],
    )
    const moreReq = seen[1] as {beforeId?: string}
    assert.equal(moreReq.beforeId, 'i1')
    store.dispose()
  })
})

test('store handleSseFrame refreshes board task keys on tasks SSE frame', async () => {
  let taskCalls = 0
  const {store} = setup({
    listTasks: () => {
      taskCalls += 1
      return Promise.resolve({items: [], total: 0, stats: {taskCount: 0, ratedCount: 0, avg: null, sparkScores: [], versions: []}})
    },
  })
  store.dispatchSelection({type: 'navFeature', view: 'board'})
  await store.ensureTasks('board:', {})
  const before = taskCalls
  store.handleSseFrame({type: 'change', topics: ['tasks']})
  await new Promise(r => setTimeout(r, 25))
  assert.ok(taskCalls > before, 'expected task refresh after SSE tasks frame')
  store.dispose()
})
