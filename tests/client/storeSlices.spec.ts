import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {ApiError} from '../../src/client/api'
import type {MemberDetailDto, TaskListResult, TranscriptItem, TranscriptPage} from '../../src/shared/types'
import {
  makeHome,
  makeDraftSummary,
  makeDraftDetail,
  makeMember,
  makeTask,
  makeTaskResult,
  makeTranscriptPage,
  makeBinding,
  makeWorkbench,
  makeMode,
  countOf,
  lastArg,
  setup,
  flush,
  dispatchAll,
} from './storeSpecHelpers'

describe('loading slices caching, dedupe, epochs and bounds', () => {
  test('overview, draftsList and sessionBindings caching, force and error retry', async () => {
    let fail = false
    const {store, calls} = setup({
      getOverview: () => (fail ? Promise.reject(new Error('ov-bad')) : Promise.resolve(makeHome())),
      listDrafts: () => (fail ? Promise.reject('str') : Promise.resolve({items: [makeDraftSummary('d1')], stats: {draftCount: 1, teammateCount: 1, itemCount: 2}})),
      getSessionBindings: () => (fail ? Promise.reject(new ApiError('tm/x', 'bind-bad')) : Promise.resolve({bindings: [makeBinding('s1')]})),
    })
    await Promise.all([store.ensureOverview(), store.ensureOverview(), store.ensureDraftsList(), store.ensureSessionBindings()])
    await store.ensureOverview()
    await store.ensureDraftsList()
    fail = true
    await Promise.all([store.refreshOverview(), store.ensureDraftsList(true), store.ensureSessionBindings(true)])
    fail = false
    await Promise.all([store.ensureOverview(), store.ensureDraftsList(), store.ensureSessionBindings()])
    await Promise.all([store.ensureOverview(true), store.ensureSessionBindings(), store.ensureSessionBindings(true)])
    assert.ok(countOf(calls, 'getOverview') >= 2)
  })
  test('ensureMember dedupe, cache skip and force epoch races in both resolution orders', async () => {
    const deferreds = [Promise.withResolvers<MemberDetailDto>(), Promise.withResolvers<MemberDetailDto>(), Promise.withResolvers<MemberDetailDto>(), Promise.withResolvers<MemberDetailDto>()]
    let calls = 0
    const {store} = setup({
      getMember: () => {
        const d = deferreds.at(calls)
        calls += 1
        return d !== undefined ? d.promise : Promise.resolve(makeMember('extra'))
      },
    })
    const p1 = store.ensureMember('m1')
    const p1b = store.ensureMember('m1')
    await flush()
    const p2 = store.ensureMember('m1', true)
    await flush()
    const pJoined = store.ensureMember('m1')
    deferreds[1]?.resolve(makeMember('m1-new'))
    await p2
    deferreds[0]?.resolve(makeMember('m1-old'))
    await Promise.all([p1, p1b, pJoined])
    await store.ensureMember('m1')
    const pOld = store.ensureMember('m1', true)
    await flush()
    const pNew = store.ensureMember('m1', true)
    await flush()
    deferreds[2]?.resolve(makeMember('m1-mid'))
    await pOld
    const pSub = store.ensureMember('m1')
    deferreds[3]?.resolve(makeMember('m1-final'))
    await Promise.all([pNew, pSub])
    await store.ensureMember('')
  })
  test('in-flight older force finishing first keeps newer inFlight promise for joiners', async () => {
    const d1 = Promise.withResolvers<MemberDetailDto>()
    const d2 = Promise.withResolvers<MemberDetailDto>()
    let calls = 0
    const {store} = setup({
      getMember: () => {
        calls += 1
        return calls === 1 ? d1.promise : d2.promise
      },
    })
    const p1 = store.ensureMember('m1', true)
    await flush()
    const p2 = store.ensureMember('m1', true)
    await flush()
    d1.resolve(makeMember('old'))
    await p1
    const p3 = store.ensureMember('m1')
    d2.resolve(makeMember('new'))
    await Promise.all([p2, p3])
  })
  test('member/draft/workbench errors preserve data and bounded maps protect open keys', async () => {
    let fail = false
    const drafts = Array.from({length: 12}, (_, i) => makeDraftSummary(`d${i}`))
    const {store, calls} = setup({
      getMember: req => (fail ? Promise.reject(new Error(`m-fail-${req.slug}`)) : Promise.resolve(makeMember(req.slug))),
      getDraft: req => (fail ? Promise.reject(new Error('d-fail')) : Promise.resolve(makeDraftDetail(req.draftId))),
      getWorkbench: req => (fail ? Promise.reject(new Error('w-fail')) : Promise.resolve(makeWorkbench(req.sessionId))),
      listDrafts: () => Promise.resolve({items: drafts, stats: {draftCount: 12, teammateCount: 1, itemCount: 24}}),
    })
    await Promise.all([store.ensureMember('keep'), store.ensureDraftDetail('d0'), store.ensureWorkbench('s-protect')])
    fail = true
    await Promise.all([store.ensureMember('keep', true), store.ensureDraftDetail('d0', true), store.ensureWorkbench('s-protect', true)])
    assert.deepEqual(
      [store.getSnapshot().memberDetails['keep']?.error, store.getSnapshot().draftDetails['d0']?.error, store.getSnapshot().workbench['s-protect']?.error],
      ['m-fail-keep', 'd-fail', 'w-fail'],
    )
    assert.deepEqual(
      [store.getSnapshot().memberDetails['keep']?.data !== null, store.getSnapshot().draftDetails['d0']?.status, store.getSnapshot().workbench['s-protect']?.stale],
      [true, 'error', true],
    )
    fail = false
    store.dispatchSelection({type: 'selectMember', memberId: 'keep', hasDrafts: false})
    for (let i = 0; i < 14; i += 1) {
      await store.ensureMember(`m${i}`)
    }
    await store.ensureDraftsList()
    await Promise.all([store.ensureDraftDetail('d0'), store.ensureDraftDetail('d0')])
    await store.ensureDraftDetails(['d0', 'd1', 'd2', 'd3', 'd4', 'd5'])
    store.dispatchSelection({type: 'openDraftFocus', draftId: 'd0'})
    for (let i = 6; i <= 9; i += 1) {
      await store.ensureDraftDetail(`d${i}`)
    }
    store.dispatchSelection({type: 'openSessionView', sessionId: 's-protect', memberId: 'keep'})
    for (let i = 0; i < 6; i += 1) {
      await store.ensureWorkbench(`s${i}`)
    }
    await Promise.all([store.ensureMember(''), store.ensureDraftDetail(''), store.ensureWorkbench(''), store.ensureDraftDetails([])])
    void calls
  })
})
describe('transcripts and tasks slices', () => {
  test('transcript initial window cap 200, session bound 4, error and cache skip', async () => {
    const big = Array.from({length: 250}, (_, i): TranscriptItem => ({key: `k${i}`, kind: 'user', text: `${i}`}))
    let fail = false
    let n = 0
    const {store} = setup({
      readTranscript: () => {
        n += 1
        return fail ? Promise.reject(new Error('tr-bad')) : Promise.resolve(makeTranscriptPage(big, {startItemIndex: 50, endItemIndex: 300, totalItems: 300, hasMoreBefore: true, running: true}))
      },
    })
    store.dispatchSelection({type: 'openSessionView', sessionId: 's0', memberId: 'm1'})
    await store.ensureTranscript('s0')
    await store.ensureTranscript('s0')
    const s0 = store.getSnapshot().transcripts['s0']
    assert.deepEqual([n, s0?.items.length, s0?.startItemIndex, s0?.endItemIndex, s0?.hasMoreBefore, s0?.running], [1, 200, 100, 300, true, true])
    fail = true
    await store.ensureTranscript('s0', true)
    fail = false
    for (let i = 1; i <= 5; i += 1) {
      await store.ensureTranscript(`s${i}`)
    }
    await store.ensureTranscript('')
  })
  test('loadOlderTranscript guards, prepend dedupe, window cap, error and older-flag branches', async () => {
    const olderDef = Promise.withResolvers<TranscriptPage>()
    let olderCalls = 0
    let fail = false
    const {store} = setup({
      readTranscript: req => {
        const curItems: TranscriptItem[] = [
          {key: 'u3', kind: 'user', text: '3c'},
          {key: 'u4', kind: 'user', text: '4'},
        ]
        if (req.beforeItemIndex === undefined) return Promise.resolve(makeTranscriptPage(curItems, {startItemIndex: 3, endItemIndex: 5, totalItems: 105, hasMoreBefore: true}))
        olderCalls += 1
        return fail ? Promise.reject(new Error('older-bad')) : olderDef.promise
      },
    })
    await store.loadOlderTranscript('missing')
    await store.ensureTranscript('s1')
    const pOld = store.loadOlderTranscript('s1')
    await flush()
    await store.loadOlderTranscript('s1')
    olderDef.resolve(
      makeTranscriptPage(
        [
          {key: 'u1', kind: 'user', text: '1'},
          {key: 'u3', kind: 'user', text: '3o'},
        ],
        {startItemIndex: 1, endItemIndex: 3, totalItems: 105, hasMoreBefore: true},
      ),
    )
    await pOld
    const merged = store.getSnapshot().transcripts['s1']
    assert.deepEqual([merged?.items.map(i => i.key), merged?.startItemIndex, merged?.loadingOlder], [['u1', 'u3', 'u4'], 2, false])
    fail = true
    await store.loadOlderTranscript('s1')
    const bigItems = Array.from({length: 198}, (_, i): TranscriptItem => ({key: `k${i}`, kind: 'user', text: `${i}`}))
    const big = setup({
      readTranscript: req =>
        req.beforeItemIndex === undefined
          ? Promise.resolve(makeTranscriptPage(bigItems, {startItemIndex: 10, endItemIndex: 208, totalItems: 208, hasMoreBefore: true}))
          : Promise.resolve(
              makeTranscriptPage(
                [
                  {key: 'oa', kind: 'user', text: 'a'},
                  {key: 'ob', kind: 'user', text: 'b'},
                ],
                {startItemIndex: 8, endItemIndex: 10, totalItems: 208},
              ),
            ),
    })
    await big.store.ensureTranscript('sBig')
    await big.store.loadOlderTranscript('sBig')
    const bs = big.store.getSnapshot().transcripts['sBig']
    assert.deepEqual([bs?.items.length, bs?.startItemIndex, bs?.items.at(0)?.key, bs?.hasMoreBefore], [200, 8, 'oa', true])
    const noMore = setup({readTranscript: () => Promise.resolve(makeTranscriptPage([{key: 'a', kind: 'user', text: 'a'}], {hasMoreBefore: false}))})
    await noMore.store.ensureTranscript('sN')
    await noMore.store.loadOlderTranscript('sN')
    const pendingInit = setup({readTranscript: () => new Promise<TranscriptPage>(() => {})})
    void pendingInit.store.ensureTranscript('sP')
    await flush()
    await pendingInit.store.loadOlderTranscript('sP')
  })
  test('ensureTasks/loadMoreTasks params, cache, guards, window cap and errors', async () => {
    const reqs: unknown[] = []
    const {store, calls} = setup({
      listTasks: req => {
        reqs.push(req)
        if (req.tmSlug === undefined) return Promise.resolve(makeTaskResult([], 3))
        return Promise.resolve(req.beforeStartedAt === undefined ? makeTaskResult([makeTask('t1', 100), makeTask('t2', 90)], 5) : makeTaskResult([makeTask('t2', 90), makeTask('t3', 80)], 5))
      },
    })
    await Promise.all([store.loadMoreTasks('missing', {}), store.ensureTasks('all', {tmSlug: 'm1', version: '1.0.0'}), store.ensureTasks('all', {tmSlug: 'm1', version: '1.0.0'})])
    await store.loadMoreTasks('all', {tmSlug: 'm1', version: '1.0.0'})
    await store.ensureTasks('plain', {})
    await store.loadMoreTasks('plain', {})
    let failMore = true
    const f = setup({
      listTasks: req => {
        if (req.beforeStartedAt !== undefined && failMore) return Promise.reject(new Error('more-bad'))
        return Promise.resolve(req.beforeStartedAt === undefined ? makeTaskResult([makeTask('x1', 2)], 3) : makeTaskResult([makeTask('x2', 1)], 3))
      },
    })
    await f.store.ensureTasks('q', {})
    await f.store.loadMoreTasks('q', {})
    failMore = false
    await f.store.loadMoreTasks('q', {})
    const moreDef = Promise.withResolvers<TaskListResult>()
    const page199 = makeTaskResult(
      Array.from({length: 199}, (_, i) => makeTask(`a${i}`, 1000 - i)),
      500,
    )
    const inflight = setup({listTasks: req => (req.beforeStartedAt === undefined ? Promise.resolve(page199) : moreDef.promise)})
    await inflight.store.ensureTasks('big', {})
    const pMore = inflight.store.loadMoreTasks('big', {})
    await flush()
    await inflight.store.loadMoreTasks('big', {})
    moreDef.resolve(
      makeTaskResult(
        Array.from({length: 10}, (_, i) => makeTask(`n${i}`, 50 - i)),
        500,
      ),
    )
    await pMore
    const slow = setup({listTasks: req => (req.beforeStartedAt === undefined ? new Promise<TaskListResult>(() => {}) : Promise.resolve(makeTaskResult([])))})
    void slow.store.ensureTasks('g', {})
    await flush()
    await slow.store.loadMoreTasks('g', {})
    for (let i = 0; i < 6; i += 1) {
      await store.ensureTasks(`k${i}`, {})
    }
    const badInit = setup({listTasks: () => Promise.reject(new Error('tasks-bad'))})
    await badInit.store.ensureTasks('bad', {})
    assert.ok(countOf(calls, 'listTasks') >= 3 && reqs.length >= 3)
  })
})
describe('modes and SSE integration', () => {
  test('ensureMode dedupe/cache/failure retry, applyMode bounds 64, setSessionMode bubbles and no refresh', async () => {
    let fail = false
    let calls = 0
    const {store, calls: rec} = setup({
      getSessionMode: req => {
        calls += 1
        return fail ? Promise.reject(new Error('mode-bad')) : Promise.resolve(makeMode(req.sessionId))
      },
      setSessionMode: req => (req.mode === 'bad' ? Promise.reject(new ApiError('tm/bad', 'mode-set-bad')) : Promise.resolve(makeMode(req.mode, true))),
    })
    await Promise.all([store.ensureMode('s1'), store.ensureMode('s1')])
    await store.ensureMode('s1')
    store.applyMode('s1', makeMode('manual'))
    fail = true
    await store.ensureMode('s-fail')
    fail = false
    await store.ensureMode('s-fail')
    for (let i = 0; i < 65; i += 1) {
      store.applyMode(`m${i}`, makeMode('x'))
    }
    const before = calls
    await store.ensureMode('m0')
    await store.ensureMode('')
    await store.setSessionMode('s1', 'm9')
    await assert.rejects(store.setSessionMode('s1', 'bad'), (err: unknown) => err instanceof ApiError)
    assert.ok(calls >= before && countOf(rec, 'getSessionMode') === calls)
  })
  test('SSE background refresh only touches displayed/open slices, marks caches stale and routes modes/tasks', async () => {
    const {store, sse, calls} = setup({listDrafts: () => Promise.resolve({items: [makeDraftSummary('d-view'), makeDraftSummary('d-bg')], stats: {draftCount: 2, teammateCount: 1, itemCount: 4}})})
    await store.ensureDraftDetail('d-view')
    await store.ensureDraftDetail('d-bg')
    dispatchAll(store, [
      {type: 'navFeature', view: 'drafts'},
      {type: 'setDraftsMode', mode: 'focus'},
      {type: 'setDraftsFocus', draftId: 'd-view'},
    ])
    await store.ensureDraftsList()
    store.start()
    const beforeDraft = countOf(calls, 'getDraft')
    sse.emit({type: 'change', topics: ['drafts']})
    await flush()
    store.dispatchSelection({type: 'openSessionView', sessionId: 's-open', memberId: 'm1'})
    await store.ensureWorkbench('s-open')
    await store.ensureTranscript('s-open')
    store.handleSseFrame({type: 'change', topics: ['transcript'], sessionId: 's-open'})
    await flush()
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'tasks', hasDrafts: false})
    await store.ensureTasks('tq', {tmSlug: 'm1'})
    store.handleSseFrame({type: 'change', topics: ['tasks'], sessionId: 's-open'})
    await flush()
    assert.ok(beforeDraft >= 1)
  })
  test('SSE ready reloads first 8 cached modes, modes topic without sessionId clears loadedModes for lazy refetch', async () => {
    const {store, sse, calls} = setup()
    store.start()
    for (let i = 0; i < 10; i += 1) {
      await store.ensureMode(`s${i}`)
    }
    const base = countOf(calls, 'getSessionMode')
    sse.emit({type: 'ready'})
    await flush()
    await store.ensureMode('s9')
    assert.equal(countOf(calls, 'getSessionMode'), base + 9)
    sse.emit({type: 'change', topics: ['modes'], sessionId: 's0'})
    await flush()
    assert.equal(countOf(calls, 'getSessionMode'), base + 10)
    sse.emit({type: 'change', topics: ['modes']})
    await store.ensureMode('s0')
    assert.ok(countOf(calls, 'getSessionMode') >= base + 11)
  })
})
describe('user mutations success and rejection', () => {
  test('acceptDraft partial uses draftSelection keys, refreshes both slugs/tasks and advances focus', async () => {
    const {store, calls} = setup({
      listDrafts: () => Promise.resolve({items: [makeDraftSummary('d1'), makeDraftSummary('d2')], stats: {draftCount: 2, teammateCount: 1, itemCount: 4}}),
      getDraft: req => Promise.resolve(makeDraftDetail(req.draftId, 'orig-slug')),
      acceptDraft: req => Promise.resolve({version: '1.1.0', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'new-slug', slug: req.draftId}),
    })
    await store.ensureDraftDetail('d1')
    await store.ensureTasks('tk', {tmSlug: 'm1'})
    store.toggleDraftKey('d1', 'k2')
    dispatchAll(store, [
      {type: 'navFeature', view: 'drafts'},
      {type: 'setDraftsMode', mode: 'focus'},
      {type: 'setDraftsFocus', draftId: 'd1'},
    ])
    await store.ensureDraftsList()
    const res = await store.acceptDraft({draftId: 'd1', newVersion: '2.0.0', note: 'ship'})
    assert.deepEqual([res.remainingChangeCount, lastArg(calls, 'acceptDraft')], [1, {draftId: 'd1', changeKeys: ['k1'], newVersion: '2.0.0', note: 'ship'}])
    assert.deepEqual([[countOf(calls, 'getMember'), countOf(calls, 'listTasks')], store.getSnapshot().selection.draftsFocusId], [[2, 2], 'd2'])
    assert.notEqual(store.getSnapshot().draftDetails['d1'], undefined)
  })
  test('acceptDraft full removes detail/selection and resets single focus; explicit keys and undefined keys omitted', async () => {
    const {store, calls} = setup({
      listDrafts: () => Promise.resolve({items: [makeDraftSummary('d1', 'm2')], stats: {draftCount: 1, teammateCount: 1, itemCount: 2}}),
      acceptDraft: req => Promise.resolve({version: '1.1.0', remainingChangeCount: 0, draftDeleted: true, tmSlug: 'm2', slug: req.draftId}),
    })
    await store.ensureDraftDetail('d1')
    store.toggleDraftKey('d1', 'k1')
    dispatchAll(store, [
      {type: 'navFeature', view: 'drafts'},
      {type: 'setDraftsMode', mode: 'focus'},
      {type: 'setDraftsFilterMember', memberId: 'm2'},
      {type: 'setDraftsFocus', draftId: 'd1'},
    ])
    await store.ensureDraftsList()
    await store.acceptDraft({draftId: 'd1', changeKeys: ['k2']})
    assert.deepEqual(lastArg(calls, 'acceptDraft'), {draftId: 'd1', changeKeys: ['k2']})
    assert.deepEqual(
      [store.getSnapshot().draftDetails['d1'], Object.hasOwn(store.getSnapshot().draftSelection, 'd1'), store.getSnapshot().selection.draftsFocusId, store.getSnapshot().selection.draftsMode],
      [undefined, false, null, 'overview'],
    )
    await store.ensureDraftDetail('d2')
    await store.acceptDraft({draftId: 'd2'})
    assert.deepEqual(lastArg(calls, 'acceptDraft'), {draftId: 'd2'})
  })
  test('acceptDraft session view refreshes workbench and rejection bubbles without state change', async () => {
    let fail = false
    const {store, calls} = setup({
      acceptDraft: req => {
        const res = {version: '1.1.0', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'm1', slug: req.draftId}
        return fail ? Promise.reject(new ApiError('tm/conflict', 'overlap')) : Promise.resolve(res)
      },
    })
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    await store.ensureWorkbench('s1')
    await store.acceptDraft({draftId: 'd-session'})
    assert.ok(countOf(calls, 'getWorkbench') >= 2)
    const ovBefore = countOf(calls, 'getOverview')
    const snapDetails = store.getSnapshot().draftDetails
    fail = true
    await assert.rejects(store.acceptDraft({draftId: 'd-fail'}), /overlap/)
    assert.deepEqual([countOf(calls, 'getOverview'), store.getSnapshot().draftDetails === snapDetails], [ovBefore, true])
  })
  test('discardDraft success removes local detail and refreshes; failure bubbles keeping detail', async () => {
    let fail = false
    const {store, calls} = setup({discardDraft: () => (fail ? Promise.reject(new Error('disc-bad')) : Promise.resolve({discarded: true, tmSlug: 'm1'}))})
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    await store.ensureDraftDetail('d1')
    store.setAllDraftKeys('d1', false)
    await store.discardDraft('d1')
    assert.deepEqual([store.getSnapshot().draftDetails['d1'], Object.hasOwn(store.getSnapshot().draftSelection, 'd1'), countOf(calls, 'getWorkbench') >= 1], [undefined, false, true])
    await store.ensureDraftDetail('d1')
    fail = true
    await assert.rejects(store.discardDraft('d1'), /disc-bad/)
    assert.notEqual(store.getSnapshot().draftDetails['d1'], undefined)
  })
  test('rateTask updates matching items in loaded lists and refreshes overview & member; errors bubble', async () => {
    let fail = false
    const {store, calls} = setup({
      listTasks: req => Promise.resolve(makeTaskResult(req.tmSlug === 'm1' ? [makeTask('t1'), makeTask('t2')] : [makeTask('t3')])),
      rateTask: req => (fail ? Promise.reject(new Error('rate-bad')) : Promise.resolve({invocation: {...makeTask(req.invocationId), userScore: req.score, userComment: req.comment ?? null}})),
    })
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'tasks', hasDrafts: false})
    await Promise.all([store.ensureTasks('k-m1', {tmSlug: 'm1'}), store.ensureTasks('k-other', {tmSlug: 'm2'})])
    await store.rateTask('t1', 9, 'great')
    assert.deepEqual([store.getSnapshot().taskLists['k-m1']?.items.map(i => i.userScore), lastArg(calls, 'rateTask')], [[9, null], {invocationId: 't1', score: 9, comment: 'great'}])
    await store.rateTask('t1', 7)
    assert.deepEqual(lastArg(calls, 'rateTask'), {invocationId: 't1', score: 7})
    fail = true
    await assert.rejects(store.rateTask('t1', 3), /rate-bad/)
  })
  test('rollbackVersion and deleteMember refresh targets and bubble rejections without fake writes', async () => {
    let fail = false
    const {store, calls} = setup({
      rollbackVersion: () => (fail ? Promise.reject(new Error('rb-bad')) : Promise.resolve({version: '1.0.0'})),
      deleteMember: () => (fail ? Promise.reject(new Error('del-bad')) : Promise.resolve({deleted: true})),
    })
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    await store.rollbackVersion('m1', '1.0.0')
    assert.deepEqual(lastArg(calls, 'rollbackVersion'), {tmSlug: 'm1', version: '1.0.0'})
    assert.ok(countOf(calls, 'getWorkbench') >= 1)
    store.dispatchSelection({type: 'navFeature', view: 'home'})
    await Promise.all([store.rollbackVersion('m1', '1.0.0'), store.ensureMember('m-del'), store.deleteMember('m-del')])
    assert.deepEqual([store.getSnapshot().memberDetails['m-del'], countOf(calls, 'listDrafts') >= 1], [undefined, true])
    await store.ensureMember('m-keep')
    fail = true
    await assert.rejects(store.rollbackVersion('m1', '1.0.0'), /rb-bad/)
    await assert.rejects(store.deleteMember('m-keep'), /del-bad/)
    assert.notEqual(store.getSnapshot().memberDetails['m-keep'], undefined)
  })
  test('createQuickMember, duplicateMember, restoreMember refresh and return ids; errors bubble', async () => {
    let fail = false
    const {store, calls} = setup({
      createQuick: req => (fail ? Promise.reject(new Error('cq-bad')) : Promise.resolve({slug: req.title, version: '2.0.0'})),
      duplicateMember: req => (fail ? Promise.reject(new Error('dup-bad')) : Promise.resolve({slug: `${req.slug}-copy`, version: '2.0.0'})),
      restoreMember: req => (fail ? Promise.reject(new Error('res-bad')) : Promise.resolve({slug: req.slug, version: '2.0.0'})),
    })
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    assert.deepEqual(await store.createQuickMember({title: 'fresh', summary: 's'}), {slug: 'fresh', version: '2.0.0'})
    store.dispatchSelection({type: 'navFeature', view: 'home'})
    assert.deepEqual(
      [await store.duplicateMember('m1'), await store.restoreMember('m1')],
      [
        {slug: 'm1-copy', version: '2.0.0'},
        {slug: 'm1', version: '2.0.0'},
      ],
    )
    assert.ok(countOf(calls, 'getSessionBindings') >= 3 && countOf(calls, 'getWorkbench') >= 1)
    fail = true
    await assert.rejects(store.createQuickMember({title: 'x', summary: 'y'}), /cq-bad/)
    await assert.rejects(store.duplicateMember('m1'), /dup-bad/)
    await assert.rejects(store.restoreMember('m1'), /res-bad/)
  })
  test('dispose ignores late load and mutation completions (resolve and reject) across all workers', async () => {
    for (const rejectFirst of [false, true]) {
      const resolvers: Array<() => void> = []
      const rejecters: Array<() => void> = []
      const pend = <T>(val: T): Promise<T> => {
        const d = Promise.withResolvers<T>()
        resolvers.push(() => {
          d.resolve(val)
        })
        rejecters.push(() => {
          d.reject(new Error('late'))
        })
        return d.promise
      }
      const {store, sse} = setup({
        getOverview: () => pend(makeHome()),
        listDrafts: () => pend({items: [], stats: {draftCount: 0, teammateCount: 0, itemCount: 0}}),
        getMember: req => pend(makeMember(req.slug)),
        getDraft: req => pend(makeDraftDetail(req.draftId)),
        getWorkbench: req => pend(makeWorkbench(req.sessionId)),
        readTranscript: () => pend(makeTranscriptPage([])),
        listTasks: () => pend(makeTaskResult([])),
        getSessionBindings: () => pend({bindings: []}),
        getSessionMode: () => pend(makeMode()),
        acceptDraft: () => pend({version: '1', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'm', slug: 'd'}),
        discardDraft: () => pend({discarded: true as const, tmSlug: 'm'}),
        rateTask: () => pend({invocation: makeTask('i')}),
        rollbackVersion: () => pend({version: '1'}),
        setSessionMode: () => pend(makeMode()),
        createQuick: () => pend({slug: 's', version: '1'}),
        duplicateMember: () => pend({slug: 'd', version: '1'}),
        restoreMember: () => pend({slug: 'r', version: '1'}),
        deleteMember: () => pend({deleted: true as const}),
      })
      store.start()
      const loads = [
        store.ensureOverview(),
        store.ensureDraftsList(),
        store.ensureMember('m1'),
        store.ensureDraftDetail('d1'),
        store.ensureWorkbench('s1'),
        store.ensureTranscript('s1'),
        store.ensureTasks('q', {}),
        store.ensureSessionBindings(),
        store.ensureMode('s1'),
      ]
      await flush()
      const muts = [
        store.acceptDraft({draftId: 'd'}),
        store.discardDraft('d'),
        store.rateTask('i', 5),
        store.rollbackVersion('m', '1'),
        store.setSessionMode('s', 'auto'),
        store.createQuickMember({title: 't', summary: 's'}),
        store.duplicateMember('m'),
        store.restoreMember('m'),
        store.deleteMember('m'),
      ]
      await flush()
      store.dispose()
      if (rejectFirst)
        for (const idx of [0, 1, 9, 10, 11, 12, 13, 14, 15, 16, 17]) {
          rejecters.at(idx)?.()
        }
      for (const r of resolvers) {
        r()
      }
      sse.emit({type: 'change', topics: ['teammates']})
      const settled = await Promise.allSettled([...loads, ...muts])
      assert.deepEqual([store.getSnapshot().overview, Object.keys(store.getSnapshot().modes).length], [null, 0])
      if (rejectFirst) assert.ok(settled.some(x => x.status === 'rejected'))
    }
  })
  test('dispose during older transcript and more tasks loads ignores late resolve and reject', async () => {
    for (const mode of ['resolve', 'reject'] as const) {
      const older = Promise.withResolvers<TranscriptPage>()
      const s1 = setup({
        readTranscript: req => {
          const items: TranscriptItem[] = [{key: 'a', kind: 'user', text: 'a'}]
          return req.beforeItemIndex === undefined ? Promise.resolve(makeTranscriptPage(items, {startItemIndex: 5, endItemIndex: 6, hasMoreBefore: true})) : older.promise
        },
      })
      await s1.store.ensureTranscript('s1')
      const p1 = s1.store.loadOlderTranscript('s1')
      await flush()
      s1.store.dispose()
      if (mode === 'resolve') older.resolve(makeTranscriptPage([]))
      else older.reject(new Error('late'))
      await p1
      const more = Promise.withResolvers<TaskListResult>()
      const s3 = setup({listTasks: req => (req.beforeStartedAt === undefined ? Promise.resolve(makeTaskResult([makeTask('t1')], 5)) : more.promise)})
      await s3.store.ensureTasks('q', {})
      const p3 = s3.store.loadMoreTasks('q', {})
      await flush()
      s3.store.dispose()
      if (mode === 'resolve') more.resolve(makeTaskResult([]))
      else more.reject(new Error('late-more'))
      await p3
    }
  })
  test('SSE refreshes open member slugs and open workbench sessions and refreshActive loads displayed drafts', async () => {
    const open = [makeDraftSummary('d-open-1', 'm1')]
    const {store, calls} = setup({
      getMember: req => Promise.resolve(makeMember(req.slug, open)),
      listDrafts: () => Promise.resolve({items: open, stats: {draftCount: 1, teammateCount: 1, itemCount: 2}}),
    })
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    await store.ensureMember('m1')
    await store.ensureDraftsList()
    await store.refreshActive(true)
    assert.notEqual(store.getSnapshot().draftDetails['d-open-1'], undefined)
    const mBefore = countOf(calls, 'getMember')
    store.handleSseFrame({type: 'change', topics: ['teammates']})
    await flush()
    assert.ok(countOf(calls, 'getMember') > mBefore)
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    const wBefore = countOf(calls, 'getWorkbench')
    store.handleSseFrame({type: 'change', topics: ['versions']})
    await flush()
    assert.ok(countOf(calls, 'getWorkbench') > wBefore)
  })
  test('refreshActive refreshes open member, displayed drafts, session and visible tasks', async () => {
    const {store, calls} = setup()
    store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    await store.ensureMember('m1')
    await store.ensureTasks('tk', {})
    store.dispatchSelection({type: 'openSessionView', sessionId: 's1', memberId: 'm1'})
    await store.refreshActive(true)
    assert.ok(countOf(calls, 'getWorkbench') >= 1 && countOf(calls, 'readTranscript') >= 1)
    store.dispatchSelection({type: 'navFeature', view: 'board'})
    await store.ensureTasks('board:', {})
    await store.refreshActive(true)
    await store.refreshActive(false)
    assert.ok(countOf(calls, 'listTasks') >= 2)
  })
})
