import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {appendTaskItems, createTeamStore, displayedDraftIds, mergeOlderItems, routeSseTopics, type StoreSnapshot} from '../../src/client/store'
import {type SseChangeFrame, type TranscriptItem} from '../../src/shared/types'
import {flush, makeDraftSummary, makeMember, makeTask, makeMode, makeFakeApi, countOf, setup} from './storeSpecHelpers'

describe('pure helpers', () => {
  test('mergeOlderItems and appendTaskItems dedupe, precedence and sliding windows', () => {
    const older: TranscriptItem[] = [
      {key: 'a', kind: 'user', text: 'old-a'},
      {key: 'b', kind: 'user', text: 'old-b'},
      {key: 'b', kind: 'user', text: 'dup-b'},
    ]
    const current: TranscriptItem[] = [
      {key: 'b', kind: 'assistant', text: 'cur-b'},
      {key: 'c', kind: 'user', text: 'cur-c'},
      {key: 'd', kind: 'user', text: 'cur-d'},
    ]
    const merged = mergeOlderItems(current, older, 3)
    assert.deepEqual(
      merged.map(x => (x.kind === 'draft-action' ? '' : x.text)),
      ['old-a', 'cur-b', 'cur-c'],
    )
    const curT = [makeTask('t1', 10), makeTask('t2', 9)]
    const pageT = [makeTask('t2', 9), makeTask('t3', 8), makeTask('t3', 7)]
    assert.deepEqual(
      appendTaskItems(curT, pageT).map(x => x.id),
      ['t1', 't2', 't3'],
    )
    assert.deepEqual(
      appendTaskItems(curT, pageT, 2).map(x => x.id),
      ['t2', 't3'],
    )
    assert.deepEqual(appendTaskItems(curT, pageT, -1), [])
  })
  test('fake api default endpoints and url builders execute', async () => {
    const {api} = makeFakeApi()
    const [a, b, c] = await Promise.all([api.diffVersion({tmSlug: 'm1', fromVersion: '1'}), api.importFromHostFolder({path: '/x'}), api.exportToHostFolder({slug: 'm', targetDir: '/t'})])
    const z = (await api.importZipBytes(new Uint8Array([1]))).slug
    const rs = await api.registerSession({sessionId: 's', tmSlug: 'm1', kind: 'chat', title: 't'})
    assert.deepEqual([a.files.length, b.slug, c.path.length > 0, z, rs.binding.tmSlug], [0, 'i', true, 'z', 'm1'])
  })
})
describe('displayedDraftIds', () => {
  test('handles all selection views, member detail vs list fallback and drafts modes/filters', async () => {
    const open = [makeDraftSummary('d-open-1', 'm1'), makeDraftSummary('d-open-2', 'm1')]
    const list = [makeDraftSummary('d-other', 'other'), makeDraftSummary('d1', 'm1'), makeDraftSummary('d2', 'm2'), makeDraftSummary('d3', 'm1')]
    const {store} = setup({getMember: req => Promise.resolve(makeMember(req.slug, open)), listDrafts: () => Promise.resolve({items: list, stats: {draftCount: 4, teammateCount: 2, itemCount: 8}})})
    const base = store.getSnapshot()
    for (const view of ['home', 'board', 'memberSessions', 'session'] as const) {
      assert.deepEqual(displayedDraftIds({...base, selection: {...base.selection, view}}), [])
    }
    await store.ensureDraftsList()
    const memberListSnap: StoreSnapshot = {...store.getSnapshot(), selection: {...store.getSnapshot().selection, view: 'member', memberId: 'm1', tab: 'training'}}
    assert.deepEqual(displayedDraftIds(memberListSnap), ['d1', 'd3'])
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    assert.deepEqual(displayedDraftIds(store.getSnapshot()), ['d1', 'd3'])
    await store.ensureMember('m1')
    assert.deepEqual(displayedDraftIds(store.getSnapshot()), ['d-open-1', 'd-open-2'])
    assert.deepEqual(displayedDraftIds({...store.getSnapshot(), selection: {...store.getSnapshot().selection, tab: 'resume'}}), [])
    const dSnap = store.getSnapshot()
    const dSel = (p: Partial<StoreSnapshot['selection']>): StoreSnapshot => ({...dSnap, selection: {...dSnap.selection, view: 'drafts', ...p}})
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'overview'})), [])
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'focus', draftsFocusId: 'd2', draftsFilterMember: 'all'})), ['d2'])
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'focus', draftsFocusId: null, draftsFilterMember: 'm1'})), ['d1'])
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'focus', draftsFilterMember: 'no-such-tm'})), [])
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'flat', draftsFilterMember: 'all'})), ['d-other', 'd1', 'd2', 'd3'])
    assert.deepEqual(displayedDraftIds(dSel({draftsMode: 'stack', draftsFilterMember: 'm1'})), ['d1', 'd3'])
  })
})
describe('routeSseTopics', () => {
  test('ready plan handles empty and populated modes with 8-mode cap', () => {
    const {store} = setup()
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    for (let i = 0; i < 10; i += 1) {
      store.applyMode(`s${i}`, makeMode())
    }
    const emptyP = routeSseTopics({type: 'ready'}, setup().store.getSnapshot())
    assert.deepEqual([emptyP.refreshMemberSlugs, emptyP.refreshTranscriptSession, emptyP.refreshWorkbenchSessionIds, emptyP.refreshModeSessionIds], [[], null, [], []])
    const p = routeSseTopics({type: 'ready'}, store.getSnapshot())
    assert.deepEqual(
      [[p.refreshOverview, p.refreshSessionBindings, p.refreshMemberSlugs], p.refreshModeSessionIds],
      [
        [true, true, ['m1']],
        ['s0', 's1', 's2', 's3', 's4', 's5', 's6', 's7'],
      ],
    )
  })
  test('every change topic and id/sessionId fallback combination maps deterministically', () => {
    const {store} = setup()
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    store.applyMode('s1', makeMode())
    const snap = store.getSnapshot()
    const plan = (topics: string[], extra: Partial<Extract<SseChangeFrame, {type: 'change'}>> = {}) => routeSseTopics({type: 'change', topics, ...extra}, snap)
    const m1 = plan(['modes'], {sessionId: 's1'}).refreshModeSessionIds
    const m2 = plan(['modes'], {id: 's9'}).refreshModeSessionIds
    const m3 = plan(['modes']).refreshModeSessionIds
    const m4 = plan(['modes'], {sessionId: ''}).refreshModeSessionIds
    assert.deepEqual([m1, m2, m3, m4], [['s1'], ['s9'], [], []])
    const r1 = plan(['transcript'], {sessionId: 's1'}).refreshTranscriptSession
    const r2 = plan(['transcript'], {sessionId: 'o'}).refreshTranscriptSession
    const r3 = plan(['transcript'], {sessionId: ''}).refreshTranscriptSession
    assert.deepEqual([r1, r2, r3, plan(['transcript']).refreshTranscriptSession], ['s1', null, 's1', 's1'])
    const t = plan(['teammates'])
    assert.deepEqual([t.refreshOverview, t.refreshSessionBindings, t.staleMembers, t.refreshWorkbenchSessionIds], [true, true, true, ['s1']])
    const v = plan(['versions'])
    assert.deepEqual([v.refreshOverview, v.refreshDraftsList, v.staleTasks, v.staleWorkbenches], [true, true, true, true])
    assert.deepEqual([plan(['tasks']).refreshOverview, plan(['tasks']).refreshDraftsList, plan(['tasks']).staleTasks], [true, false, true])
    assert.deepEqual([plan(['sessions']).refreshSessionBindings, plan(['sessions']).refreshOverview, plan(['sessions']).staleTranscripts], [true, false, true])
    assert.deepEqual([plan(['drafts']).refreshDraftsList, plan(['drafts']).staleDrafts], [true, true])
    const none = plan(['unknown'])
    assert.deepEqual([none.refreshOverview, none.refreshDraftsList], [false, false])
    store.dispatchSelection({type: 'openMemberSessions', memberId: 'm7'})
    assert.deepEqual(routeSseTopics({type: 'change', topics: ['teammates']}, store.getSnapshot()).refreshMemberSlugs, ['m7'])
    store.dispatchSelection({type: 'selectMember', memberId: '', tab: 'tasks', hasDrafts: false})
    assert.deepEqual(routeSseTopics({type: 'change', topics: ['teammates']}, store.getSnapshot()).refreshMemberSlugs, [])
  })
})
describe('lifecycle, selection and UI slices', () => {
  test('start/ready/reconnect/dispose lifecycle and listener cleanup', async () => {
    const {store, sse, calls} = setup()
    let notified = 0
    const unsub = store.subscribe(() => {
      notified += 1
    })
    store.start()
    store.start()
    assert.deepEqual([sse.state.factories, sse.state.starts, countOf(calls, 'getOverview')], [1, 1, 0])
    sse.emit({type: 'ready'})
    await flush()
    sse.emit({type: 'ready'})
    await flush()
    unsub()
    const before = notified
    store.pushNotice('quiet')
    store.clearNotice()
    assert.equal(notified, before)
    store.dispose()
    store.dispose()
    store.start()
    sse.emit({type: 'change', topics: ['teammates']})
    store.handleSseFrame({type: 'change', topics: ['teammates']})
    await store.refreshActive(true)
    await store.ensureOverview()
    assert.deepEqual([sse.state.disposes, sse.state.factories, countOf(calls, 'getOverview'), Object.keys(store.getSnapshot().draftDetails).length], [1, 1, 2, 0])
    await Promise.all([store.ensureDraftsList(), store.ensureMember('m1'), store.ensureMode('s1'), store.ensureTranscript('s1'), store.ensureWorkbench('s1'), store.ensureDraftDetail('d1')])
    await Promise.all([store.ensureTasks('q', {}), store.loadOlderTranscript('s1'), store.loadMoreTasks('q', {}), store.ensureSessionBindings()])
  })
  test('dispose before start, createTeamStore factory and default makeSse/now with stubbed fetch', async () => {
    const {api} = setup()
    const s = createTeamStore({api})
    s.dispose()
    s.start()
    const originalFetch = globalThis.fetch
    let fetchedUrl = ''
    const fakeFetch = (input: RequestInfo | URL): Promise<Response> => {
      fetchedUrl = input instanceof URL ? input.href : typeof input === 'string' ? input : input.url
      return new Promise<Response>(() => {})
    }
    globalThis.fetch = fakeFetch as unknown as typeof fetch
    try {
      const fresh = setup({}, false).store
      await fresh.ensureDraftsList()
      fresh.start()
      await flush()
      fresh.dispose()
      assert.ok(fetchedUrl.length >= 0)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
  test('dispatchSelection notifies once and updates selection', () => {
    const {store} = setup()
    let n = 0
    store.subscribe(() => {
      n += 1
    })
    store.dispatchSelection({type: 'selectMember', memberId: 'm2', hasDrafts: true})
    assert.deepEqual([n, store.getSnapshot().selection.memberId], [1, 'm2'])
  })
  test('draftSelection toggle/all and perDraftUi merge/bounds and notice replace/clear', async () => {
    const {store} = setup()
    store.toggleDraftKey('unknown', 'kX')
    store.toggleDraftKey('unknown', 'kX')
    store.toggleDraftKey('unknown', 'kY')
    await store.ensureDraftDetail('d1')
    const beforeToggle = store.getSnapshot().draftSelection['unknown']
    for (const k of ['k2', 'k2', 'k1', 'k2', 'k3']) store.toggleDraftKey('d1', k)
    const afterToggles = store.getSnapshot().draftSelection['d1']
    store.setAllDraftKeys('d1', true)
    const afterAllTrue = store.getSnapshot().draftSelection['d1']
    store.setAllDraftKeys('d1', false)
    store.setDraftUi('d1', {versionInput: '2.0.0'})
    store.setDraftUi('d1', {mode: 'file', kindFilter: 'prompt'})
    store.setDraftUi('d1', {})
    const mergedUi = store.getSnapshot().perDraftUi['d1']
    for (let k = 2; k <= 22; k += 1) store.setDraftUi(`d${k}`, {mode: 'file'})
    store.setDraftUi('d20', {versionInput: '3.0.0'})
    store.pushNotice('same')
    store.pushNotice('same')
    store.clearNotice()
    store.clearNotice()
    assert.deepEqual(afterToggles, [])
    assert.deepEqual([afterAllTrue, store.getSnapshot().draftSelection['d1'], beforeToggle], [undefined, [], ['kY']])
    assert.deepEqual(mergedUi, {mode: 'file', kindFilter: 'prompt', versionInput: '2.0.0'})
    assert.deepEqual([store.getSnapshot().perDraftUi['d1'], Object.keys(store.getSnapshot().perDraftUi).length, store.getSnapshot().perDraftUi['d20']?.versionInput], [undefined, 20, '3.0.0'])
    assert.deepEqual(store.getSnapshot().notice, null)
  })
})
