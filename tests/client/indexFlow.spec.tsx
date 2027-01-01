// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {afterEach, describe, expect, test} from 'vitest'
import type {ClientApi} from '../../src/client/api'
import {DefaultPortal} from '../../src/client/popover'
import type {ConversationClientFace, RemoteResultLike, SessionsClientFace, SessionRefLike, UiWorkspaceClientFace} from '../../src/client/services'
import type {FlowDeps} from '../../src/client/sessionFlows'
import type {TeamStore} from '../../src/client/store'
import {ActiveView, renderMainView, type ActiveViewDeps} from '../../src/client/viewRegistry'
import type {SessionBindingDto} from '../../src/shared/types'
import {clickNode, createHarness, findButtonByText, richHome, t} from './homeTaskFixtures'
import {draftWithSource, mustQuery, richDetail, settle} from './memberTestHelpers'
import {makeBinding, makeTask, makeTaskResult, setup} from './storeSpecHelpers'

const harness = createHarness()
const stores: TeamStore[] = []

afterEach(async () => {
  await harness.cleanup()
  for (const s of stores.splice(0)) s.dispose()
  for (const m of [...document.querySelectorAll('[role="menu"]')]) m.remove()
})

function trackSetup(overrides: Parameters<typeof setup>[0] = {}) {
  const s = setup(overrides)
  stores.push(s.store)
  return s
}

interface DynFlowsState {
  fail: unknown
  seq: number
  draftInit: string
  opened: string[]
  prompts: string[]
  releases: number
}

function makeDynFlows(api: ClientApi, opts: {withUi?: boolean} = {}): {flows: FlowDeps; state: DynFlowsState} {
  const state: DynFlowsState = {fail: undefined, seq: 0, draftInit: 'applied', opened: [], prompts: [], releases: 0}
  const okRes: RemoteResultLike = {ok: true}
  const sessions: SessionsClientFace = {
    create: () => {
      if (state.fail !== undefined) return Promise.reject(state.fail)
      state.seq += 1
      return Promise.resolve(`dyn-sess-${state.seq}`)
    },
    retain: (id): SessionRefLike => ({
      sessionId: id,
      binding: {session: {prompt: () => Promise.resolve(okRes), rename: () => Promise.resolve(okRes)}},
      ready: Promise.resolve({}),
      release: () => {
        state.releases += 1
      },
    }),
  }
  const uiWorkspace: UiWorkspaceClientFace = {
    openSession: id => {
      state.opened.push(id)
    },
    listDirectory: path => Promise.resolve({path: path ?? '/', home: '/', crumbs: [], entries: []}),
  }
  const conversation: ConversationClientFace = {
    input: {
      requestDraftInitialization: (_b, o) => {
        state.prompts.push(o.prompt)
        return state.draftInit
      },
    },
  }
  const flows: FlowDeps = {sessions, api, ...(opts.withUi === false ? {} : {uiWorkspace}), conversation}
  return {flows, state}
}

function makeDeps(store: TeamStore, api: ClientApi, flows: FlowDeps, extra: Partial<ActiveViewDeps> = {}): ActiveViewDeps {
  return {store, t, portal: DefaultPortal, flows, api, liveSessions: new Map(), onOpenCreate: () => {}, onStartGuide: () => {}, ...extra}
}

function cleanBindings(): SessionBindingDto[] {
  return [
    {...makeBinding('sess-tr-1', 'beta'), title: 'Beta training session', acceptedVersions: ['1.0.0'], lastActivityAt: 50},
    {...makeBinding('sess-chat-1', 'beta'), kind: 'chat', title: 'Beta chat session', activeDraftId: 'd-linked', lastActivityAt: 60},
  ]
}

describe('ActiveView exhaustive registry and callbacks', () => {
  test('home case wires onOpenMember, onOpenDraft and onOpenCreate', async () => {
    const s = trackSetup({getOverview: () => Promise.resolve(richHome())})
    const dyn = makeDynFlows(s.api)
    const tabs: string[] = []
    const deps = makeDeps(s.store, s.api, dyn.flows, {
      onOpenCreate: tab => {
        tabs.push(tab)
      },
    })
    const {host} = await harness.mount(<ActiveView {...deps} view="home" />)
    await settle()

    await clickNode(mustQuery(host, '[data-testid="home-roster-grid"] button'))
    assert.equal(s.store.getSnapshot().selection.view, 'member')
    assert.equal(s.store.getSnapshot().selection.memberId, 'alpha')

    const draftBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('Sharpen review checklist'))
    assert.ok(draftBtn !== undefined)
    await clickNode(draftBtn)
    assert.equal(s.store.getSnapshot().selection.view, 'drafts')
    assert.equal(s.store.getSnapshot().selection.draftsFocusId, 'd1')

    await clickNode(mustQuery(host, '[data-testid="home-hero-guide"]'))
    expect(tabs).toEqual(['guide'])
  })

  test('board case renders TaskBoard and invokes onOpenMember and onOpenSession', async () => {
    const task = {...makeTask('tk1', 100, 'alpha'), rootSessionId: 'board-root-session'}
    const s = trackSetup({getOverview: () => Promise.resolve(richHome()), listTasks: () => Promise.resolve(makeTaskResult([task], 1))})
    const dyn = makeDynFlows(s.api)
    s.store.dispatchSelection({type: 'navFeature', view: 'board'})
    const {host} = await harness.mount(<ActiveView {...makeDeps(s.store, s.api, dyn.flows)} view="board" />)
    await settle()

    const rowBtn = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes('alpha title') && b.textContent.includes('1.2.0'))
    assert.ok(rowBtn !== undefined)
    await clickNode(rowBtn)
    assert.equal(s.store.getSnapshot().selection.view, 'member')
    assert.equal(s.store.getSnapshot().selection.memberId, 'alpha')

    const taskBtn = findButtonByText(host, t('task.openSession'))
    await clickNode(taskBtn)
    assert.deepEqual(dyn.state.opened, ['board-root-session'])
    assert.equal(s.store.getSnapshot().selection.view, 'member')
  })

  test('drafts and session cases render via renderMainView and wire source session open', async () => {
    const draft = draftWithSource('d1', 'alpha', 'sess-src-alpha')
    const s = trackSetup({listDrafts: () => Promise.resolve({items: [draft], stats: {draftCount: 1, teammateCount: 1, itemCount: 2}})})
    const dyn = makeDynFlows(s.api)
    s.store.dispatchSelection({type: 'openDraftFocus', draftId: 'd1'})
    const node = renderMainView({...makeDeps(s.store, s.api, dyn.flows), view: 'drafts'})
    const {host} = await harness.mount(node)
    await settle()
    assert.ok(mustQuery(host, '[data-role="source-session"]'))
    await clickNode(mustQuery(host, '[data-role="source-session"]'))
    assert.deepEqual(dyn.state.opened, [])
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'sess-src-alpha')

    s.store.dispatchSelection({type: 'openSessionView', sessionId: 'wb-direct-1', memberId: 'alpha'})
    const wbNode = renderMainView({...makeDeps(s.store, s.api, dyn.flows), view: 'session'})
    const {host: h2} = await harness.mount(wbNode)
    await settle()
    assert.ok(mustQuery(h2, '[data-testid="wb-root"]'))
  })

  test('member case wires onOpenMemberSessions and onLoadVersionDiff via api.diffVersion', async () => {
    const s = trackSetup({getMember: req => Promise.resolve(richDetail(req.slug))})
    const dyn = makeDynFlows(s.api)
    s.store.dispatchSelection({type: 'selectMember', memberId: 'beta', tab: 'resume', hasDrafts: false})
    const {host} = await harness.mount(<ActiveView {...makeDeps(s.store, s.api, dyn.flows)} view="member" />)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-sessions"]'))
    assert.equal(s.store.getSnapshot().selection.view, 'memberSessions')
    assert.equal(s.store.getSnapshot().selection.memberId, 'beta')

    s.store.dispatchSelection({type: 'selectMember', memberId: 'beta', tab: 'training', hasDrafts: false})
    const {host: h2} = await harness.mount(<ActiveView {...makeDeps(s.store, s.api, dyn.flows)} view="member" />)
    await settle()
    await clickNode(mustQuery(h2, '[data-role="compare-version"][data-version="0.9.0"]'))
    const diffCall = s.calls.find(c => c.method === 'diffVersion')
    assert.ok(diffCall !== undefined)
    expect(diffCall.args.at(0)).toEqual({tmSlug: 'beta', fromVersion: '0.9.0'})
  })

  test('memberSessions case covers all callbacks, flow outcomes, native fallback and navigation callbacks', async () => {
    const draft = draftWithSource('d-linked', 'beta', 'sess-chat-1')
    const s = trackSetup({
      getMember: req => Promise.resolve(richDetail(req.slug)),
      listDrafts: () => Promise.resolve({items: [draft], stats: {draftCount: 1, teammateCount: 1, itemCount: 1}}),
      getSessionBindings: () => Promise.resolve({bindings: cleanBindings()}),
    })
    const dyn = makeDynFlows(s.api)
    s.store.dispatchSelection({type: 'openMemberSessions', memberId: 'beta'})
    const {host} = await harness.mount(<ActiveView {...makeDeps(s.store, s.api, dyn.flows)} view="memberSessions" />)
    await settle()
    assert.ok(mustQuery(host, '[data-testid="member-sessions"]'))

    await clickNode(findButtonByText(host, t('sessions.newTraining')))
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'dyn-sess-1')

    dyn.state.fail = new Error('ms-train-err')
    await clickNode(findButtonByText(host, t('sessions.newTraining')))
    expect(s.store.getSnapshot().notice?.text).toBe('ms-train-err')
    dyn.state.fail = 'ms-train-str'
    await clickNode(findButtonByText(host, t('sessions.newTraining')))
    expect(s.store.getSnapshot().notice?.text).toBe(t('sessions.newTraining'))
    dyn.state.fail = undefined

    await clickNode(findButtonByText(host, t('sessions.newChat')))
    expect(dyn.state.opened).toEqual(['dyn-sess-2'])
    expect(dyn.state.prompts.length).toBe(1)

    dyn.state.draftInit = 'blocked'
    await clickNode(findButtonByText(host, t('sessions.newChat')))
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.noPrefill'))

    dyn.state.fail = new Error('ms-chat-err')
    await clickNode(findButtonByText(host, t('sessions.newChat')))
    expect(s.store.getSnapshot().notice?.text).toBe('ms-chat-err')
    dyn.state.fail = 'ms-chat-str'
    await clickNode(findButtonByText(host, t('sessions.newChat')))
    expect(s.store.getSnapshot().notice?.text).toBe(t('sessions.newChat'))
    dyn.state.fail = undefined

    await clickNode(findButtonByText(host, t('sessions.continue')))
    assert.equal(s.store.getSnapshot().selection.sessionId, 'sess-tr-1')

    await clickNode(findButtonByText(host, t('sessions.openNative')))
    expect(dyn.state.opened.at(-1)).toBe('sess-chat-1')

    await clickNode(findButtonByText(host, t('sessions.linkedDraft')))
    assert.equal(s.store.getSnapshot().selection.draftsFocusId, 'd-linked')

    await clickNode(findButtonByText(host, '1.0.0'))
    assert.equal(s.store.getSnapshot().selection.view, 'member')
    assert.equal(s.store.getSnapshot().selection.tab, 'training')

    await clickNode(findButtonByText(host, t('common.back')))
    assert.equal(s.store.getSnapshot().selection.view, 'member')
  })

  test('memberSessions onOpenNative without uiWorkspace pushes noWorkspace notice', async () => {
    const s = trackSetup({getSessionBindings: () => Promise.resolve({bindings: cleanBindings()})})
    const dyn = makeDynFlows(s.api, {withUi: false})
    s.store.dispatchSelection({type: 'openMemberSessions', memberId: 'beta'})
    const {host} = await harness.mount(<ActiveView {...makeDeps(s.store, s.api, dyn.flows)} view="memberSessions" />)
    await settle()
    await clickNode(findButtonByText(host, t('sessions.openNative')))
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.noWorkspace'))
  })
})
