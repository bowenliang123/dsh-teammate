// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act} from 'react'
import {afterEach, describe, expect, test} from 'vitest'
import type {TeamStore} from '../../src/client/store'
import {MemberDetail, imagePathsForDetail, memberAvatarUrl, type MemberDetailProps} from '../../src/client/views/MemberDetail'
import type {MemberDetailDto} from '../../src/shared/types'
import {clickNode, createHarness, t} from './homeTaskFixtures'
import {docQuery, fireError, makeSessionFlows, memberSummaryFor, mustQuery, pressKeyOn, richDetail, settle} from './memberTestHelpers'
import {makeHome, setup} from './storeSpecHelpers'

const harness = createHarness()
const stores: TeamStore[] = []
const originalClip = Object.getOwnPropertyDescriptor(navigator, 'clipboard')

function restoreEnv(): void {
  if (originalClip !== undefined) Object.defineProperty(navigator, 'clipboard', originalClip)
  else Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
}

afterEach(async () => {
  await harness.cleanup()
  for (const s of stores.splice(0)) s.dispose()
  restoreEnv()
})

function trackStore<T extends {store: TeamStore}>(s: T): T {
  stores.push(s.store)
  return s
}

const fallbackApi = setup()
fallbackApi.store.dispose()

function baseProps(store: TeamStore, tmSlug = 'm1'): MemberDetailProps {
  const api = fallbackApi.api
  const flowsBundle = makeSessionFlows({api})
  return {
    store,
    t,
    tmSlug,
    flows: flowsBundle.flows,
    api,
    liveSessions: new Map([['live-1', {title: 'Live one', running: true}]]),
    onOpenMemberSessions: () => {},
    onLoadVersionDiff: () => Promise.resolve({files: []}),
  }
}

describe('MemberDetail pure helpers and skeleton states', () => {
  test('memberAvatarUrl encodes slug and imagePathsForDetail filters bundled images sorted', () => {
    expect(memberAvatarUrl('a b/中')).toBe('api/dsh-teammate/asset?slug=a%20b%2F%E4%B8%AD&path=avatar.svg')
    const d = richDetail('m1', {
      resources: [
        {name: 'B', kind: 'file', target: 'img/b.png', usage: '', mode: 'on-demand', bundled: true, exists: true, resolvedPath: null},
        {name: 'A', kind: 'file', target: 'img/a.JPG', usage: '', mode: 'on-demand', bundled: true, exists: true, resolvedPath: null},
        {name: 'C', kind: 'file', target: 'img/c.webp', usage: '', mode: 'on-demand', bundled: false, exists: true, resolvedPath: null},
        {name: 'D', kind: 'file', target: 'docs/readme.md', usage: '', mode: 'preload', bundled: true, exists: true, resolvedPath: null},
      ],
    })
    expect(imagePathsForDetail(d)).toEqual(['img/a.JPG', 'img/b.png'])
  })

  test('renders full skeleton while member detail and overview are still loading', async () => {
    const gate = Promise.withResolvers<ReturnType<typeof makeHome>>()
    const detailGate = Promise.withResolvers<MemberDetailDto>()
    const s = trackStore(setup({getOverview: () => gate.promise, getMember: () => detailGate.promise}))
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} />)
    assert.ok(mustQuery(host, '[data-testid="member-detail-skeleton"]'))
    gate.resolve(makeHome())
    detailGate.resolve(richDetail('m1'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="member-detail"]'))
  })

  test('renders hero from overview summary while detail pending and switches tasks/body skeleton branches', async () => {
    const home = makeHome()
    home.teammates = [memberSummaryFor('m1')]
    const detailGate = Promise.withResolvers<MemberDetailDto>()
    const s = trackStore(setup({getOverview: () => Promise.resolve(home), getMember: () => detailGate.promise}))
    const p = baseProps(s.store)
    const {host} = await harness.mount(<MemberDetail {...p} />)
    await settle()
    assert.ok(mustQuery(host, '[data-testid="member-detail"]'))
    assert.equal(host.querySelector('[data-testid="md-warnings"]'), null)
    assert.ok(mustQuery(host, '[data-testid="md-body-loading"]'))
    assert.ok(mustQuery(host, 'img[alt="m1 Expert"]'))
    await clickNode(mustQuery(host, '[data-testid="md-tab-training"]'))
    assert.ok(mustQuery(host, '[data-testid="md-body-loading"]'))
    await clickNode(mustQuery(host, '[data-testid="md-tab-tasks"]'))
    assert.ok(mustQuery(host, '[data-testid="tasks-tab"]'))
    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.resolve()}})
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-copy-path"]'))
    detailGate.resolve(richDetail('m1'))
    await settle()
    assert.ok(mustQuery(host, '[data-testid="tasks-tab"]'))
  })
})

describe('MemberDetail resume tab, composition, resources and permissions', () => {
  test('renders full hero, avatar error fallback, warnings, sections expand/collapse, and base fields', async () => {
    const detail = richDetail('m1')
    const s = trackStore(setup({getMember: () => Promise.resolve(detail)}))
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} />)
    await settle()
    assert.equal(mustQuery(host, '[data-testid="member-detail"]').getAttribute('data-live-sessions'), '1')
    assert.ok(mustQuery(host, '[data-testid="member-detail"]').getAttribute('data-live-sessions') === '1')
    assert.ok(host.textContent?.includes(detail.summary.title))
    assert.ok(host.textContent?.includes('9.1'))
    assert.ok(host.textContent?.includes('deepseek-v4'))
    assert.ok(mustQuery(host, '[data-testid="md-warnings"]'))
    assert.ok(mustQuery(host, '[data-testid="md-resume-pane"]'))
    assert.ok(host.textContent?.includes('Profile body text'))
    assert.ok(host.textContent?.includes('review, ts'))

    const img = mustQuery<HTMLImageElement>(host, 'img')
    assert.ok(img.getAttribute('src') === memberAvatarUrl('m1'))
    await fireError(img)
    assert.equal(host.querySelector('img'), null)
    assert.ok(mustQuery(host, 'svg[role="img"]'))

    assert.ok(mustQuery(host, '[data-testid="md-prompts-list"]'))
    assert.ok(host.textContent?.includes('You are a careful reviewer.'))
    await clickNode(mustQuery(host, '[data-testid="md-sec-prompts"]'))
    assert.equal(host.querySelector('[data-testid="md-prompts-list"]'), null)
    await clickNode(mustQuery(host, '[data-testid="md-sec-prompts"]'))
    assert.ok(mustQuery(host, '[data-testid="md-prompts-list"]'))

    assert.equal(host.querySelector('[data-testid="md-context-list"]'), null)
    await clickNode(mustQuery(host, '[data-testid="md-sec-context"]'))
    assert.ok(host.textContent?.includes('Project context body'))

    await clickNode(mustQuery(host, '[data-testid="md-sec-skills"]'))
    assert.ok(host.textContent?.includes('On every diff'))
    assert.ok(host.textContent?.includes('Lint helper'))

    assert.ok(mustQuery(host, '[data-exists="true"]'))
    assert.ok(mustQuery(host, '[data-exists="false"]'))
    assert.ok(host.textContent?.includes(t('detail.missing')))
    assert.ok(host.textContent?.includes(t('change.resourceModePreload')))
    assert.ok(host.textContent?.includes(t('change.resourceModeOnDemand')))
    assert.ok(host.textContent?.includes('read_file'))
    assert.ok(host.textContent?.includes('bash'))
  })

  test('renders empty composition, resources, permissions, tags and null model/reasoning/score fallbacks', async () => {
    const home = makeHome()
    const s0 = memberSummaryFor('m1')
    home.teammates = [{...s0, tags: [], model: null, reasoningEffort: null, avg: null, hasCustomAvatar: false}]
    const detail = richDetail('m1', {
      summary: home.teammates[0] ?? s0,
      frontMatter: {name: 'm1-pkg', title: 'm1 Expert', summary: '', version: '1.0.0', hue: 'moss', tags: []},
      prompts: [],
      contextFiles: [],
      skills: [],
      resources: [],
      permissions: {allow: [], deny: []},
      validationWarnings: [],
    })
    const s = trackStore(setup({getOverview: () => Promise.resolve(home), getMember: () => Promise.resolve(detail)}))
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} />)
    await settle()
    assert.equal(host.querySelector('img'), null)
    assert.equal(host.querySelector('[data-testid="md-warnings"]'), null)
    assert.ok(host.textContent?.includes(t('common.none')))
    await clickNode(mustQuery(host, '[data-testid="md-sec-context"]'))
    await clickNode(mustQuery(host, '[data-testid="md-sec-skills"]'))
    assert.ok(mustQuery(host, '[data-testid="md-context-list"]'))
    assert.ok(mustQuery(host, '[data-testid="md-skills-list"]'))
    assert.ok(mustQuery(host, '[data-testid="md-prompts-list"]'))
    const noneCount = host.textContent?.split(t('common.none')).length ?? 0
    assert.ok(noneCount >= 7)
  })

  test('copy package path reports copied notice and failed fallback notice, from menu and base card', async () => {
    const s = trackStore(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    let copiedText = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copiedText = text
          return Promise.resolve()
        },
      },
    })
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} />)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-base-copy-path"]'))
    assert.equal(copiedText, '/packages/m1')
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.copiedPath'))

    Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.reject(new Error('denied'))}})
    Object.defineProperty(document, 'execCommand', {configurable: true, value: () => false})
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await pressKeyOn(document.body, 'Escape')
    assert.equal(document.querySelector('[data-testid="md-menu-copy-path"]'), null)
    await clickNode(mustQuery(host, '[data-testid="md-more"]'))
    await clickNode(docQuery('[data-testid="md-menu-copy-path"]'))
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.copyFailed'))
  })
})

describe('MemberDetail tabs keyboard and hero actions', () => {
  test('tab click and all nextTabKey navigation keys update selection.tab', async () => {
    const s = trackStore(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} />)
    await settle()
    const tab = (id: string): HTMLElement => mustQuery(host, `[data-testid="md-tab-${id}"]`)
    await clickNode(tab('tasks'))
    assert.equal(s.store.getSnapshot().selection.tab, 'tasks')
    await pressKeyOn(tab('tasks'), 'ArrowRight')
    assert.equal(s.store.getSnapshot().selection.tab, 'resume')
    await pressKeyOn(tab('resume'), 'ArrowLeft')
    assert.equal(s.store.getSnapshot().selection.tab, 'tasks')
    await pressKeyOn(tab('tasks'), 'Home')
    assert.equal(s.store.getSnapshot().selection.tab, 'resume')
    await pressKeyOn(tab('resume'), 'End')
    assert.equal(s.store.getSnapshot().selection.tab, 'tasks')
    await pressKeyOn(tab('tasks'), 'a')
    assert.equal(s.store.getSnapshot().selection.tab, 'tasks')
    await clickNode(tab('resume'))
    assert.equal(s.store.getSnapshot().selection.tab, 'resume')
  })

  test('TA sessions button invokes onOpenMemberSessions with slug', async () => {
    const s = trackStore(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const opened: string[] = []
    const p = {
      ...baseProps(s.store),
      onOpenMemberSessions: (slug: string) => {
        opened.push(slug)
      },
    }
    const {host} = await harness.mount(<MemberDetail {...p} />)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-sessions"]'))
    expect(opened).toEqual(['m1'])
  })

  test('hero Train success opens session view and rejection shows Error and non-Error notices', async () => {
    const s = trackStore(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const bundle = makeSessionFlows({api: s.api, sessionIds: ['train-hero-1']})
    const p = {...baseProps(s.store), flows: bundle.flows}
    const {host} = await harness.mount(<MemberDetail {...p} />)
    await settle()
    await clickNode(mustQuery(host, '[data-testid="md-train"]'))
    assert.equal(s.store.getSnapshot().selection.view, 'session')
    assert.equal(s.store.getSnapshot().selection.sessionId, 'train-hero-1')
    assert.equal(s.store.getSnapshot().selection.memberId, 'm1')

    const failErr = makeSessionFlows({api: s.api, createError: new Error('train exploded')})
    const {host: h2} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={failErr.flows} />)
    await settle()
    await clickNode(mustQuery(h2, '[data-testid="md-train"]'))
    expect(s.store.getSnapshot().notice?.text).toBe('train exploded')

    const failStr = makeSessionFlows({api: s.api, createError: 'non-error-string'})
    const {host: h3} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={failStr.flows} />)
    await settle()
    await clickNode(mustQuery(h3, '[data-testid="md-train"]'))
    expect(s.store.getSnapshot().notice?.text).toBe(t('sessions.newTraining'))
  })

  test('hero Communicate covers ok, no-prefill from blocked and missing conversation, and error catches', async () => {
    const s = trackStore(setup({getMember: () => Promise.resolve(richDetail('m1'))}))
    const okBundle = makeSessionFlows({api: s.api, sessionIds: ['chat-ok-1'], draftInitStatus: 'applied'})
    const {host} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={okBundle.flows} />)
    await settle()
    await act(async () => {
      s.store.clearNotice()
    })
    await clickNode(mustQuery(host, '[data-testid="md-chat"]'))
    assert.equal(s.store.getSnapshot().notice, null)
    expect(okBundle.openSessionCalls).toEqual(['chat-ok-1'])
    assert.equal(okBundle.released(), 1)

    const blocked = makeSessionFlows({api: s.api, draftInitStatus: 'blocked'})
    const {host: h2} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={blocked.flows} />)
    await clickNode(mustQuery(h2, '[data-testid="md-chat"]'))
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.noPrefill'))

    const noConv = makeSessionFlows({api: s.api, withConversation: false})
    const {host: h3} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={noConv.flows} />)
    await clickNode(mustQuery(h3, '[data-testid="md-chat"]'))
    expect(s.store.getSnapshot().notice?.text).toBe(t('notice.noPrefill'))

    const noUi = makeSessionFlows({api: s.api, withUiWorkspace: false})
    const {host: h4} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={noUi.flows} />)
    await clickNode(mustQuery(h4, '[data-testid="md-chat"]'))
    expect(s.store.getSnapshot().notice?.text).toBe('Chat workspace service unavailable')

    const failStr = makeSessionFlows({api: s.api, createError: 'string-fail'})
    const {host: h5} = await harness.mount(<MemberDetail {...baseProps(s.store)} flows={failStr.flows} />)
    await clickNode(mustQuery(h5, '[data-testid="md-chat"]'))
    expect(s.store.getSnapshot().notice?.text).toBe(t('sessions.newChat'))
  })
})
