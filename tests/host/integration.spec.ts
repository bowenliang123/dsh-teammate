import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import {afterEach, describe, expect, test} from 'vitest'
import type {SessionEventLike} from '../../src/host/dshTypes'
import {apply, name} from '../../src/host/index'
import {parseTeammateMd} from '../../src/host/spec'
import {RPC_ENDPOINTS} from '../../src/shared/api'
import {HOST_ROUTES, RPC_CHANNEL} from '../../src/shared/constants'
import type {MemberDetailDto, SessionBindingDto, TranscriptPage} from '../../src/shared/types'
import {createTempTracker, makeFakeAgent, makeFakeHost, preserveDshHome, runWithGreetingCapture, SseCollector, waitUntil} from './integrationFixtures'

const unwrap = <T>(env: {ok: true; value: unknown} | {ok: false; error: {code: string; message: string}}): T => {
  if (!env.ok) throw new Error(`RPC failed: ${env.error.code} ${env.error.message}`)
  return env.value as T
}

describe('host integration with real store, coordinator, watcher and transport routes', () => {
  const tracker = createTempTracker()

  afterEach(async () => {
    await tracker.cleanup()
  })

  test('end-to-end apply wires RPC, fetch routes, SSE bridge, token URL, live/running callbacks and external watcher with clean teardown', async () => {
    const home = await tracker.make('e2e-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = join(home, 'decoy-home')
    const customBase = join(home, 'custom-dsh-root')
    const host = makeFakeHost({dshPath: (...segments: string[]) => join(customBase, ...segments)})
    const rootDir = join(customBase, 'data', 'dsh-teammate')
    expect(name).toBe('dsh-teammate')

    let collector: SseCollector | null = null
    let dispose: (() => void | Promise<void>) | undefined
    try {
      const logs = await runWithGreetingCapture(() => apply(host.ctx as unknown as Context))
      expect(logs).toEqual([['hello dsh-teamate']])
      expect(host.effectDisposers.length).toBe(1)
      dispose = host.effectDisposers.at(0)

      expect(host.defaults.toolsMap.size).toBe(6)
      expect(host.rpcHandlers.has(RPC_CHANNEL)).toBe(true)
      expect(host.routes.size).toBe(4)

      const created = unwrap<{slug: string; version: string}>(await host.callRpc(RPC_ENDPOINTS.createQuick, {title: 'Alpha Agent', summary: 'Alpha summary'}))
      const slug = created.slug
      expect(created.version).toBe('0.1.0')

      await writeFile(join(rootDir, 'teammates', slug, 'avatar.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')
      const assetOk = await host.callRoute(`${HOST_ROUTES.asset}?slug=${slug}&path=avatar.svg`, {method: 'GET'})
      expect(assetOk.status).toBe(200)
      expect(assetOk.headers.get('content-type')).toContain('image/svg+xml')
      const assetMissing = await host.callRoute(`${HOST_ROUTES.asset}?slug=${slug}&path=missing.svg`, {method: 'GET'})
      expect(assetMissing.status).toBe(404)

      const sessId = 'session-live-1'
      host.defaults.liveSessions.set(sessId, {id: sessId, events: []})
      const runningAgent = makeFakeAgent(sessId, {status: 'running'})
      host.defaults.liveAgents.set(sessId, runningAgent)
      const evs: SessionEventLike[] = [{seq: 1, time: 1000, type: 'user/message', data: {role: 'user', content: [{type: 'text', text: 'Hi'}], source: {kind: 'user'}}}]
      host.defaults.sessionEvents.set(sessId, evs)

      const modeSet = unwrap<{mode: string}>(await host.callRpc(RPC_ENDPOINTS.setSessionMode, {sessionId: sessId, mode: slug}))
      expect(modeSet.mode).toBe(slug)
      await waitUntil(() => runningAgent.tools.guardCalls.length >= 1)

      const reg = unwrap<{binding: SessionBindingDto}>(await host.callRpc(RPC_ENDPOINTS.registerSession, {sessionId: sessId, tmSlug: slug, kind: 'chat', title: 'Chat with Alpha'}))
      expect(reg.binding.live).toBe(true)
      const bindings = unwrap<{bindings: SessionBindingDto[]}>(await host.callRpc(RPC_ENDPOINTS.getSessionBindings, {}))
      expect(bindings.bindings.find(b => b.sessionId === sessId)?.live).toBe(true)

      const page = unwrap<TranscriptPage>(await host.callRpc(RPC_ENDPOINTS.readTranscript, {sessionId: sessId, limit: 10}))
      expect(page.running).toBe(true)

      const subAgent = makeFakeAgent('child-agent-1', {origin: 'subagent', status: 'running'})
      await host.fire('agent/created', {agent: subAgent, source: 'spawn'})
      expect(subAgent.tools.guardCalls.length).toBe(1)
      await host.fire('agent/disposed', {agent: subAgent})

      const eventsRes = await host.callRoute(HOST_ROUTES.events, {method: 'GET'})
      expect(eventsRes.status).toBe(200)
      if (eventsRes.body === null) throw new Error('Missing SSE stream body')
      collector = new SseCollector(eventsRes.body)
      await collector.waitForCount(1)
      expect(collector.messages.at(0)).toEqual({type: 'ready'})

      await writeFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'Externally edited identity prompt for Alpha\n', 'utf8')
      await waitUntil(() => collector?.messages.some(m => m.type === 'change' && m.id === slug) ?? false)

      const member = unwrap<MemberDetailDto>(await host.callRpc(RPC_ENDPOINTS.getMember, {slug}))
      expect(member.summary.version).toBe('0.1.1')
      expect(member.versions.at(0)?.origin).toBe('external')
      expect(member.versions.at(0)?.current).toBe(true)
      expect(member.prompts.some(p => p.text.includes('Externally edited identity prompt for Alpha'))).toBe(true)
      expect(member.validationWarnings).toEqual([])

      const metaRaw = JSON.parse(await readFile(join(rootDir, 'versions', slug, '0.1.1', 'meta.json'), 'utf8')) as {origin: string; version: string}
      expect(metaRaw).toMatchObject({origin: 'external', version: '0.1.1'})
      const workingTm = parseTeammateMd(await readFile(join(rootDir, 'teammates', slug, 'TEAMMATE.md'), 'utf8'))
      expect(workingTm.front.version).toBe('0.1.1')

      const exportGet = await host.callRoute(`${HOST_ROUTES.export}?slug=${slug}&mode=archive`, {method: 'GET'})
      expect(exportGet.status).toBe(200)
      expect(exportGet.headers.get('content-type')).toBe('application/zip')
      const zipBytes = new Uint8Array(await exportGet.arrayBuffer())
      expect(zipBytes.byteLength).toBeGreaterThan(0)

      const exportHead = await host.callRoute(`${HOST_ROUTES.export}?slug=${slug}`, {method: 'HEAD'})
      expect(exportHead.status).toBe(200)

      const importRes = await host.callRoute(`${HOST_ROUTES.import}?conflictPolicy=rename`, {method: 'POST', headers: {'content-type': 'application/zip'}, body: zipBytes})
      expect(importRes.status).toBe(200)
      const importJson = (await importRes.json()) as {ok: boolean; value: {slug: string}}
      expect(importJson.ok).toBe(true)
      expect(typeof importJson.value.slug).toBe('string')

      await new Promise(resolve => {
        setTimeout(resolve, 600)
      })
      const afterEcho = unwrap<MemberDetailDto>(await host.callRpc(RPC_ENDPOINTS.getMember, {slug}))
      expect(afterEcho.summary.version).toBe('0.1.1')
      expect(afterEcho.versions.length).toBe(2)

      if (dispose === undefined) throw new Error('Effect disposer missing')
      await dispose()
      await dispose()
      dispose = undefined
      await collector.close()
      collector = null

      expect(host.defaults.toolsMap.size).toBe(0)
      expect(host.defaults.sections.size).toBe(0)
      expect(host.defaults.contexts.size).toBe(0)
      expect(host.defaults.activeGuards.size).toBe(0)
      expect(host.routes.size).toBe(0)
      expect(host.rpcHandlers.size).toBe(0)
      let remainingListeners = 0
      for (const set of host.listeners.values()) remainingListeners += set.size
      expect(remainingListeners).toBe(0)

      await writeFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'Post-dispose edit must not publish\n', 'utf8')
      await new Promise(resolve => {
        setTimeout(resolve, 700)
      })
      const tmAfterClose = parseTeammateMd(await readFile(join(rootDir, 'teammates', slug, 'TEAMMATE.md'), 'utf8'))
      expect(tmAfterClose.front.version).toBe('0.1.1')
      expect(await readFile(join(rootDir, 'teammates', slug, 'prompts', '10-identity.md'), 'utf8')).toBe('Post-dispose edit must not publish\n')
    } finally {
      if (collector !== null) await collector.close()
      if (dispose !== undefined) await dispose()
      restoreEnv()
    }
  })
})
