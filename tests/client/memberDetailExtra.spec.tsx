// @vitest-environment jsdom
import {spyOn} from 'bun:test'
import assert from 'node:assert/strict'
import {afterEach, describe, expect, test} from 'vitest'
import type {ClientApi} from '../../src/client/api'
import type {TeamStore} from '../../src/client/store'
import {MemberDetail, type MemberDetailProps} from '../../src/client/views/MemberDetail'
import type {FileDiffDto} from '../../src/shared/types'
import {clickNode, createHarness, findButtonByText, t} from './homeTaskFixtures'
import {docQuery, draftWithSource, makeSessionFlows, mustQuery, richDetail, settle} from './memberTestHelpers'
import {makeTask, makeTaskResult, setup} from './storeSpecHelpers'

const harness = createHarness()
const stores: TeamStore[] = []
const restorers: Array<() => void> = []

afterEach(async () => {
  await harness.cleanup()
  for (const s of stores.splice(0)) s.dispose()
  while (restorers.length > 0) {
    const fn = restorers.pop()
    if (fn !== undefined) fn()
  }
})

function track(s: {store: TeamStore; api: ClientApi}): {store: TeamStore; api: ClientApi} {
  stores.push(s.store)
  return s
}

function renderDetail(s: {store: TeamStore; api: ClientApi}, extra: Partial<MemberDetailProps> = {}, over: Parameters<typeof richDetail>[1] = {}) {
  void over
  const flowsBundle = makeSessionFlows({api: s.api, sessionIds: ['tr-child-1', 'tr-child-2']})
  const p: MemberDetailProps = {
    store: s.store,
    t,
    tmSlug: 'm1',
    flows: flowsBundle.flows,
    api: s.api,
    liveSessions: new Map(),
    onOpenMemberSessions: () => {},
    onLoadVersionDiff: () => Promise.resolve({files: []}),
    ...extra,
  }
  return (async () => {
    const handle = await harness.mount(<MemberDetail {...p} />)
    await settle()
    return handle
  })()
}

const SAMPLE_DIFF: FileDiffDto = {path: 'prompts/10-role.md', oldText: 'old', newText: 'new', added: 1, removed: 1, lines: [{kind: 'pair', on: 1, nn: 1, text: 'new', oldText: 'old', newText: 'new'}]}

describe('MemberDetail overflow menu: export, duplicate, delete', () => {
  test('export modal opens, downloads archive with resources, and closes via download and cancel', async () => {
    const anchorSpy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    restorers.push(() => {
      anchorSpy.mockRestore()
    })
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const {host} = await renderDetail(s)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-export"]'))
    let dialog = docQuery('[role="dialog"]')
    const archiveRadio = Array.from(dialog.querySelectorAll('input[type="radio"]')).find(r => r.getAttribute('value') === 'archive')
    assert.ok(archiveRadio !== undefined)
    await clickNode(archiveRadio)
    const checkbox = dialog.querySelector('input[type="checkbox"]')
    assert.ok(checkbox !== null)
    await clickNode(checkbox)
    await clickNode(findButtonByText(dialog, t('modal.download')))
    assert.equal(document.querySelector('[role="dialog"]'), null)
    assert.ok(anchorSpy.mock.calls.length >= 1)

    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-export"]'))
    dialog = docQuery('[role="dialog"]')
    await clickNode(findButtonByText(dialog, t('modal.cancel')))
    assert.equal(document.querySelector('[role="dialog"]'), null)
  })

  test('duplicate success selects copy member and failure pushes Error and fallback notices', async () => {
    const s = track(setup({getMember: req => Promise.resolve(richDetail(req.slug))}))
    const {host} = await renderDetail(s)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-duplicate"]'))
    assert.equal(s.store.getSnapshot().selection.view, 'member')
    assert.equal(s.store.getSnapshot().selection.memberId, 'm1-copy')

    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', hasDrafts: false})
    const sErr = track(setup({getMember: req => Promise.resolve(richDetail(req.slug)), duplicateMember: () => Promise.reject(new Error('dup failed'))}))
    sErr.store.dispatchSelection({type: 'selectMember', memberId: 'm1', hasDrafts: false})
    const {host: h2} = await renderDetail(sErr)
    await clickNode(mustQuery(h2, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-duplicate"]'))
    expect(sErr.store.getSnapshot().notice?.text).toBe('dup failed')
    expect(sErr.store.getSnapshot().selection.memberId).toBe('m1')

    const sStr = track(setup({getMember: req => Promise.resolve(richDetail(req.slug)), duplicateMember: () => Promise.reject('dup-non-error')}))
    const {host: h3} = await renderDetail(sStr)
    await settle()
    await clickNode(mustQuery(h3, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-duplicate"]'))
    expect(sStr.store.getSnapshot().notice?.text).toBe(t('action.duplicate'))
  })

  test('delete confirm success navigates home and closes modal; failure keeps modal with alert then cancel closes', async () => {
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', hasDrafts: false})
    const {host} = await renderDetail(s)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-delete"]'))
    let dialog = docQuery('[role="dialog"]')
    await clickNode(findButtonByText(dialog, t('action.delete')))
    assert.equal(s.store.getSnapshot().selection.view, 'home')
    assert.equal(document.querySelector('[role="dialog"]'), null)

    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', hasDrafts: false})
    const sFail = track(setup({getMember: () => Promise.resolve(richDetail('m1')), deleteMember: () => Promise.reject(new Error('delete boom'))}))
    sFail.store.dispatchSelection({type: 'selectMember', memberId: 'm1', hasDrafts: false})
    const {host: h2} = await renderDetail(sFail)
    await settle()
    await clickNode(mustQuery(h2, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-delete"]'))
    dialog = docQuery('[role="dialog"]')
    await clickNode(findButtonByText(dialog, t('action.delete')))
    assert.equal(sFail.store.getSnapshot().selection.view, 'member')
    assert.ok(dialog.textContent?.includes('delete boom'))
    assert.ok(mustQuery(dialog, '[role="alert"]'))
    await clickNode(findButtonByText(dialog, t('common.cancel')))
    assert.equal(document.querySelector('[role="dialog"]'), null)
  })
})

describe('MemberDetail child tab callbacks wired into TrainingRecords and TasksTab', () => {
  test('TrainingRecords empty New Training button triggers training flow and navigates session view', async () => {
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1', {openDrafts: []}))}))
    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: false})
    const {host} = await renderDetail(s)
    await settle()
    assert.ok(mustQuery(host, '[data-role="training-records"]'))
    await clickNode(mustQuery(host, '[data-role="start-training"]'))
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'tr-child-1')
    assert.equal(s.store.getSnapshot().selection.memberId, 'm1')
  })

  test('TrainingRecords DraftCard source session native route and continue to training session or focus', async () => {
    const draft = draftWithSource('d1', 'm1', 'src-session-55')
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1', {openDrafts: [draft]}))}))
    const fb = makeSessionFlows({api: s.api, sessionIds: ['src-session-55']})
    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    const {host} = await renderDetail(s, {flows: fb.flows})
    await settle()
    assert.ok(host.querySelector('[data-role="source-session"]'))
    await clickNode(mustQuery(host, '[data-role="source-session"]'))
    assert.deepEqual(fb.openSessionCalls, [])
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'src-session-55')

    await clickNode(mustQuery(host, '[data-role="continue-draft"]'))
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'src-session-55')

    const draftNoSrc = {...draftWithSource('d2', 'm1', 'tmp-src'), sourceSessionId: null}
    const s2 = track(setup({getMember: () => Promise.resolve(richDetail('m1', {openDrafts: [draftNoSrc]}))}))
    s2.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: true})
    const v2 = await renderDetail(s2)
    await settle()
    await clickNode(mustQuery(v2.host, '[data-role="continue-draft"]'))
    assert.equal(s2.store.getSnapshot().selection.view, 'drafts')
    assert.equal(s2.store.getSnapshot().selection.draftsMode, 'focus')
    assert.equal(s2.store.getSnapshot().selection.draftsFocusId, 'd2')
  })

  test('TrainingRecords version compare invokes onLoadVersionDiff resolve and reject paths', async () => {
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const seen: string[] = []
    const onLoadVersionDiff = (fromVersion: string): Promise<{files: FileDiffDto[]}> => {
      seen.push(fromVersion)
      return Promise.resolve({files: [SAMPLE_DIFF]})
    }
    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: false})
    const {host} = await renderDetail(s, {onLoadVersionDiff})
    await settle()
    await clickNode(mustQuery(host, '[data-role="compare-version"][data-version="0.9.0"]'))
    expect(seen).toEqual(['0.9.0'])
    assert.ok(mustQuery(host, '[data-role="version-diff"]'))

    const s2 = track(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const failDiff = (): Promise<{files: FileDiffDto[]}> => Promise.reject(new Error('diff boom'))
    s2.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'training', hasDrafts: false})
    const {host: h2} = await renderDetail(s2, {onLoadVersionDiff: failDiff})
    await settle()
    await clickNode(mustQuery(h2, '[data-role="compare-version"][data-version="0.9.0"]'))
    assert.ok(h2.textContent?.includes('diff boom'))
    assert.ok(mustQuery(h2, '[data-role="diff-error"]'))
  })

  test('TasksTab session open button routes task root session to native window', async () => {
    const task = {...makeTask('task-1', 1000, 'm1'), rootSessionId: 'root-session-9'}
    const s = track(setup({getMember: () => Promise.resolve(richDetail('m1')), listTasks: () => Promise.resolve(makeTaskResult([task], 1))}))
    const fb = makeSessionFlows({api: s.api, sessionIds: ['root-session-9']})
    s.store.dispatchSelection({type: 'selectMember', memberId: 'm1', tab: 'tasks', hasDrafts: false})
    const {host} = await renderDetail(s, {flows: fb.flows})
    await settle()
    const card = mustQuery(host, '[data-task-id="task-1"]')
    await clickNode(findButtonByText(card, t('task.openSession')))
    assert.deepEqual(fb.openSessionCalls, ['root-session-9'])
    assert.equal(s.store.getSnapshot().selection.view, 'member')
  })
})
