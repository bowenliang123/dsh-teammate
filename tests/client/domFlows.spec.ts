// @vitest-environment jsdom
import {mock, spyOn} from 'bun:test'
import {afterEach, describe, expect, test} from 'vitest'
import {copyText, downloadFile, safeReadStorage, safeWriteStorage, sendSessionPrompt} from '../../src/client/dom'
import type {SessionRefLike, SessionsClientFace} from '../../src/client/services'
import {pickSessionCreateTarget, startChatFlow, startGuidedCreateFlow, startTrainingFlow, type FlowDeps} from '../../src/client/sessionFlows'
import type {SessionBindingDto, SessionModeDto} from '../../src/shared/types'

const clipDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
const lsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const ownExecDesc = Object.getOwnPropertyDescriptor(document, 'execCommand')

const setNavigatorClipboard = (desc: PropertyDescriptor): void => {
  Object.defineProperty(globalThis.navigator, 'clipboard', {configurable: true, ...desc})
}

const setLocalStorageDesc = (desc: PropertyDescriptor): void => {
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, ...desc})
}

const setExecCommand = (value: unknown): void => {
  Object.defineProperty(document, 'execCommand', {configurable: true, writable: true, value})
}

afterEach(() => {
  if (clipDesc) Object.defineProperty(globalThis.navigator, 'clipboard', clipDesc)
  else Reflect.deleteProperty(globalThis.navigator, 'clipboard')
  if (lsDesc) Object.defineProperty(globalThis, 'localStorage', lsDesc)
  if (ownExecDesc) Object.defineProperty(document, 'execCommand', ownExecDesc)
  else Reflect.deleteProperty(document, 'execCommand')
  document.body.innerHTML = ''
  mock.restore()
})

describe('copyText', () => {
  test('uses navigator.clipboard.writeText and returns true on success', async () => {
    const writeText = mock(async (_text: string) => {})
    setNavigatorClipboard({value: {writeText}})
    setExecCommand(() => {
      throw new Error('should not use execCommand')
    })
    const ok = await copyText('hello clip')
    expect(ok).toBe(true)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toBe('hello clip')
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })
  test('falls back to execCommand when clipboard writeText rejects and cleans textarea', async () => {
    setNavigatorClipboard({value: {writeText: async () => Promise.reject(new Error('denied'))}})
    const seenValues: string[] = []
    setExecCommand((cmd: string) => {
      const ta = document.querySelector('textarea')
      if (ta instanceof HTMLTextAreaElement) seenValues.push(ta.value)
      return cmd === 'copy'
    })
    const ok = await copyText('fallback text')
    expect(ok).toBe(true)
    expect(seenValues).toEqual(['fallback text'])
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
    setExecCommand(() => false)
    expect(await copyText('returns false')).toBe(false)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })
  test('falls back when clipboard missing or writeText not function', async () => {
    setExecCommand(() => true)
    setNavigatorClipboard({value: undefined})
    expect(await copyText('no clip')).toBe(true)
    setNavigatorClipboard({value: {}})
    expect(await copyText('no wt')).toBe(true)
    setNavigatorClipboard({value: {writeText: 'not-fn'}})
    expect(await copyText('wt string')).toBe(true)
  })
  test('handles throwing clipboard getter via fallback', async () => {
    setNavigatorClipboard({
      get() {
        throw new Error('clipboard getter blocked')
      },
    })
    setExecCommand(() => true)
    expect(await copyText('after getter throw')).toBe(true)
  })
  test('returns false and removes textarea when execCommand absent or throwing', async () => {
    setNavigatorClipboard({value: undefined})
    setExecCommand(undefined)
    expect(await copyText('exec missing')).toBe(false)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
    setExecCommand('not a function')
    expect(await copyText('exec non-fn')).toBe(false)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
    setExecCommand(() => {
      throw new Error('exec threw')
    })
    expect(await copyText('exec throws')).toBe(false)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })
})

describe('copyText execCommand getter failure', () => {
  test('handles throwing execCommand getter and removes textarea', async () => {
    setNavigatorClipboard({value: undefined})
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      get() {
        throw new Error('exec getter denied')
      },
    })
    expect(await copyText('exec getter')).toBe(false)
    expect(document.querySelectorAll('textarea')).toHaveLength(0)
  })
})

describe('downloadFile', () => {
  test('creates detached anchor with href and download and clicks it', () => {
    const seen: Array<{href: string | null; download: string; connected: boolean}> = []
    const spy = spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      seen.push({href: this.getAttribute('href'), download: this.download, connected: this.isConnected})
    })
    try {
      downloadFile('api/dsh-teammate/export?slug=a')
      expect(spy).toHaveBeenCalledTimes(1)
      expect(seen).toEqual([{href: 'api/dsh-teammate/export?slug=a', download: '', connected: false}])
      expect(document.querySelectorAll('a')).toHaveLength(0)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('safeReadStorage and safeWriteStorage', () => {
  test('works with real localStorage and fake storage objects', () => {
    if (lsDesc) Object.defineProperty(globalThis, 'localStorage', lsDesc)
    safeWriteStorage('dsh-tm-test-key', 'value-1')
    expect(safeReadStorage('dsh-tm-test-key')).toBe('value-1')
    localStorage.removeItem('dsh-tm-test-key')
    expect(safeReadStorage('dsh-tm-test-key')).toBeNull()

    const map = new Map<string, string>()
    const fake = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v)
      },
    }
    setLocalStorageDesc({value: fake})
    safeWriteStorage('a', 'b')
    expect(safeReadStorage('a')).toBe('b')
    expect(safeReadStorage('missing')).toBeNull()
  })
  test('handles null/non-object storage and non-function methods', () => {
    setLocalStorageDesc({value: undefined})
    expect(safeReadStorage('x')).toBeNull()
    expect(() => {
      safeWriteStorage('x', 'y')
    }).not.toThrow()
    setLocalStorageDesc({value: null})
    expect(safeReadStorage('x')).toBeNull()
    setLocalStorageDesc({value: {getItem: 'no', setItem: () => {}}})
    expect(safeReadStorage('x')).toBeNull()
    expect(() => {
      safeWriteStorage('x', 'y')
    }).not.toThrow()
    setLocalStorageDesc({value: {getItem: () => 'v', setItem: 123}})
    expect(safeReadStorage('x')).toBeNull()
    expect(() => {
      safeWriteStorage('x', 'y')
    }).not.toThrow()
  })
  test('handles throwing localStorage getter and throwing getItem/setItem', () => {
    setLocalStorageDesc({
      get() {
        throw new Error('security error')
      },
    })
    expect(safeReadStorage('x')).toBeNull()
    expect(() => {
      safeWriteStorage('x', 'y')
    }).not.toThrow()

    setLocalStorageDesc({
      value: {
        getItem: () => {
          throw new Error('get blocked')
        },
        setItem: () => {
          throw new Error('set blocked')
        },
      },
    })
    expect(safeReadStorage('x')).toBeNull()
    expect(() => {
      safeWriteStorage('x', 'y')
    }).not.toThrow()
  })
})

interface PromptFakeOptions {
  readyReject?: unknown
  result?: {ok: true} | {ok: false; error: {message: string}}
  reject?: unknown
}

function makePromptSessions(opts: PromptFakeOptions) {
  const retainCalls: Array<{id: string; options: {source: 'controllerOperation'}}> = []
  const promptCalls: Array<{content: unknown; mode: string}> = []
  let releases = 0
  const binding = {
    session: {
      prompt: async (content: unknown, mode: 'queue' | 'steer') => {
        promptCalls.push({content, mode})
        if (opts.reject !== undefined) throw opts.reject
        return opts.result ?? {ok: true as const}
      },
      rename: async () => ({ok: true as const}),
    },
  }
  const ref: SessionRefLike = {
    sessionId: 'sess-1',
    binding,
    ready: opts.readyReject !== undefined ? Promise.reject(opts.readyReject) : Promise.resolve(binding),
    release: () => {
      releases += 1
    },
  }
  const sessions: SessionsClientFace = {
    create: async () => 'sess-1',
    retain: (id, options) => {
      retainCalls.push({id, options})
      return ref
    },
  }
  return {sessions, retainCalls, promptCalls, releasesCount: () => releases, binding}
}

describe('sendSessionPrompt', () => {
  test('sends queued text prompt and releases session ref', async () => {
    const f = makePromptSessions({result: {ok: true}})
    await sendSessionPrompt(f.sessions, 'sess-1', 'Fix the tests')
    expect(f.retainCalls).toEqual([{id: 'sess-1', options: {source: 'controllerOperation'}}])
    expect(f.promptCalls).toEqual([{content: [{type: 'text', text: 'Fix the tests'}], mode: 'queue'}])
    expect(f.releasesCount()).toBe(1)
  })
  test('throws error.message when result not ok and still releases', async () => {
    const f = makePromptSessions({result: {ok: false, error: {message: 'busy session'}}})
    const err = await sendSessionPrompt(f.sessions, 'sess-1', 'hi').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toBe('busy session')
    expect(f.releasesCount()).toBe(1)
  })
  test('rethrows prompt rejection and releases ref', async () => {
    const boom = new Error('prompt transport failed')
    const f = makePromptSessions({reject: boom})
    await expect(sendSessionPrompt(f.sessions, 'sess-1', 'hi')).rejects.toBe(boom)
    expect(f.releasesCount()).toBe(1)
  })
  test('rethrows ready rejection, skips prompt and releases ref', async () => {
    const boom = new Error('session init failed')
    const f = makePromptSessions({readyReject: boom})
    await expect(sendSessionPrompt(f.sessions, 'sess-1', 'hi')).rejects.toBe(boom)
    expect(f.promptCalls).toEqual([])
    expect(f.releasesCount()).toBe(1)
  })
})

describe('pickSessionCreateTarget', () => {
  test('handles undefined, empty, workspaceId, path fallback and empty items', () => {
    expect(pickSessionCreateTarget(undefined)).toEqual({})
    expect(pickSessionCreateTarget({items: []})).toEqual({})
    expect(
      pickSessionCreateTarget({
        items: [
          {workspaceId: 'ws-1', path: '/a'},
          {workspaceId: 'ws-2', path: '/b'},
        ],
      }),
    ).toEqual({workspaceId: 'ws-1'})
    expect(pickSessionCreateTarget({items: [{workspaceId: '', path: '/fallback'}]})).toEqual({cwd: '/fallback'})
    expect(pickSessionCreateTarget({items: [{workspaceId: '', path: ''}, {workspaceId: ''}, {workspaceId: '', path: '/second'}]})).toEqual({cwd: '/second'})
    expect(pickSessionCreateTarget({items: [{workspaceId: ''}]})).toEqual({})
    expect(pickSessionCreateTarget({items: [{workspaceId: 'ws-9'}]})).toEqual({workspaceId: 'ws-9'})
  })
})

function makeFlowDeps(opts: {withWorkspaces?: boolean; includeUi?: boolean; conversationStatus?: string | (() => string); omitConversation?: boolean} = {}) {
  const createCalls: unknown[] = []
  const registerCalls: unknown[] = []
  const modeCalls: unknown[] = []
  const openCalls: string[] = []
  const retainIds: string[] = []
  const draftCalls: Array<{binding: unknown; opts: unknown}> = []
  let releases = 0
  const refBinding = {session: {prompt: async () => ({ok: true as const}), rename: async () => ({ok: true as const})}}
  let nextNum = 0
  const makeBindingDto = (sessionId: string, tmSlug: string, kind: 'training' | 'chat', title: string): SessionBindingDto => ({
    sessionId,
    tmSlug,
    kind,
    purpose: 'train',
    title,
    activeDraftId: null,
    acceptedVersions: [],
    createdAt: 1,
    lastActivityAt: 1,
    live: true,
    memberDeleted: false,
  })
  const deps: FlowDeps = {
    sessions: {
      create: async createOpts => {
        createCalls.push(createOpts)
        nextNum += 1
        return `flow-s${String(nextNum)}`
      },
      retain: id => {
        retainIds.push(id)
        return {
          sessionId: id,
          binding: refBinding,
          ready: Promise.resolve(refBinding),
          release: () => {
            releases += 1
          },
        }
      },
    },
    api: {
      setSessionMode: async req => {
        modeCalls.push(req)
        return {mode: req.mode, locked: false, roleKind: 'normal'} satisfies SessionModeDto
      },
      registerSession: async req => {
        registerCalls.push(req)
        return {binding: makeBindingDto(req.sessionId, req.tmSlug, req.kind, req.title)}
      },
    },
  }
  if (opts.withWorkspaces) {
    deps.workspaces = {list: {getSnapshot: () => ({items: [{workspaceId: 'ws-flow', path: 'C:/ws', title: 'WS'}]})}}
  }
  if (opts.includeUi !== false) {
    deps.uiWorkspace = {
      openSession: id => {
        openCalls.push(id)
      },
      listDirectory: async () => ({path: '/', home: '/', crumbs: [], entries: []}),
    }
  }
  if (!opts.omitConversation) {
    deps.conversation = {
      input: {
        requestDraftInitialization: (_b, o) => {
          draftCalls.push({binding: _b, opts: o})
          if (typeof opts.conversationStatus === 'function') return opts.conversationStatus()
          return opts.conversationStatus ?? 'applied'
        },
      },
    }
  }
  return {deps, createCalls, registerCalls, modeCalls, openCalls, retainIds, draftCalls, releasesCount: () => releases, bindingObj: refBinding}
}

describe('startTrainingFlow and startGuidedCreateFlow', () => {
  test('startTrainingFlow creates session, registers training/train and returns sessionId without native navigation', async () => {
    const f = makeFlowDeps()
    const id = await startTrainingFlow(f.deps, {tmSlug: 'alpha', title: 'Alpha Training'})
    expect(id).toBe('flow-s1')
    expect(f.createCalls).toEqual([{}])
    expect(f.registerCalls).toEqual([{sessionId: 'flow-s1', tmSlug: 'alpha', kind: 'training', purpose: 'train', title: 'Alpha Training'}])
    expect(f.openCalls).toEqual([])
    expect(f.retainIds).toEqual([])
  })
  test('startTrainingFlow passes workspace target from deps.workspaces snapshot', async () => {
    const f = makeFlowDeps({withWorkspaces: true})
    const id = await startTrainingFlow(f.deps, {tmSlug: 'beta', title: 'Beta'})
    expect(id).toBe('flow-s1')
    expect(f.createCalls).toEqual([{workspaceId: 'ws-flow'}])
  })
  test('startTrainingFlow propagates create and register errors', async () => {
    const f1 = makeFlowDeps()
    const createErr = new Error('create failed')
    f1.deps.sessions = {...f1.deps.sessions, create: async () => Promise.reject(createErr)}
    await expect(startTrainingFlow(f1.deps, {tmSlug: 'a', title: 't'})).rejects.toBe(createErr)
    expect(f1.registerCalls).toEqual([])

    const f2 = makeFlowDeps()
    const regErr = new Error('register failed')
    f2.deps.api = {...f2.deps.api, registerSession: async () => Promise.reject(regErr)}
    await expect(startTrainingFlow(f2.deps, {tmSlug: 'a', title: 't'})).rejects.toBe(regErr)
  })
  test('startGuidedCreateFlow registers create-purpose training with empty tmSlug', async () => {
    const f = makeFlowDeps({withWorkspaces: true})
    const id = await startGuidedCreateFlow(f.deps, 'New Teammate Guide')
    expect(id).toBe('flow-s1')
    expect(f.createCalls).toEqual([{workspaceId: 'ws-flow'}])
    expect(f.registerCalls).toEqual([{sessionId: 'flow-s1', tmSlug: '', kind: 'training', purpose: 'create', title: 'New Teammate Guide'}])
    expect(f.openCalls).toEqual([])
  })
})

describe('startChatFlow', () => {
  test('throws Chat workspace service unavailable when uiWorkspace missing', async () => {
    const f = makeFlowDeps({includeUi: false})
    await expect(startChatFlow(f.deps, {tmSlug: 'a', title: 't', prefillText: 'hi'})).rejects.toThrow('Chat workspace service unavailable')
    expect(f.createCalls).toEqual([])
  })
  test('empty tmSlug maps to auto mode, opens session and returns ok for applied and preserved prefill', async () => {
    for (const status of ['applied', 'preserved']) {
      const f = makeFlowDeps({conversationStatus: status})
      const res = await startChatFlow(f.deps, {tmSlug: '', title: 'Chat Title', prefillText: 'Greet me'})
      expect(res).toBe('ok')
      expect(f.modeCalls).toEqual([{sessionId: 'flow-s1', mode: 'auto'}])
      expect(f.registerCalls).toEqual([{sessionId: 'flow-s1', tmSlug: '', kind: 'chat', title: 'Chat Title'}])
      expect(f.openCalls).toEqual(['flow-s1'])
      expect(f.draftCalls).toEqual([{binding: f.bindingObj, opts: {prompt: 'Greet me', whenDraftExists: 'keep'}}])
      expect(f.releasesCount()).toBe(1)
    }
  })
  test('non-empty tmSlug used as session mode and returns no-prefill when status blocked', async () => {
    const f = makeFlowDeps({withWorkspaces: true, conversationStatus: 'blocked'})
    const res = await startChatFlow(f.deps, {tmSlug: 'alpha', title: 'Alpha Chat', prefillText: 'Help'})
    expect(res).toBe('no-prefill')
    expect(f.createCalls).toEqual([{workspaceId: 'ws-flow'}])
    expect(f.modeCalls).toEqual([{sessionId: 'flow-s1', mode: 'alpha'}])
    expect(f.openCalls).toEqual(['flow-s1'])
    expect(f.releasesCount()).toBe(1)
  })
  test('returns no-prefill when conversation service absent without retaining session', async () => {
    const f = makeFlowDeps({omitConversation: true})
    const res = await startChatFlow(f.deps, {tmSlug: 'alpha', title: 'Alpha', prefillText: 'Hello'})
    expect(res).toBe('no-prefill')
    expect(f.openCalls).toEqual(['flow-s1'])
    expect(f.retainIds).toEqual([])
  })
  test('returns no-prefill when requestDraftInitialization throws or is missing at runtime, still releasing ref', async () => {
    const f1 = makeFlowDeps({
      conversationStatus: () => {
        throw new Error('prefill exploded')
      },
    })
    const r1 = await startChatFlow(f1.deps, {tmSlug: 'alpha', title: 'Alpha', prefillText: 'Hello'})
    expect(r1).toBe('no-prefill')
    expect(f1.openCalls).toEqual(['flow-s1'])
    expect(f1.releasesCount()).toBe(1)

    const f2 = makeFlowDeps()
    f2.deps.conversation = {input: {}} as unknown as FlowDeps['conversation']
    const r2 = await startChatFlow(f2.deps, {tmSlug: 'alpha', title: 'Alpha', prefillText: 'Hello'})
    expect(r2).toBe('no-prefill')
    expect(f2.releasesCount()).toBe(1)
  })
})
