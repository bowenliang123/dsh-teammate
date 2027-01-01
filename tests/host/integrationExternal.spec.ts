import {readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import type {Context} from '@deepseek-ai/cordis'
import {afterEach, describe, expect, test} from 'vitest'
import {apply} from '../../src/host/index'
import {RPC_ENDPOINTS} from '../../src/shared/api'
import {HOST_ROUTES} from '../../src/shared/constants'
import type {MemberDetailDto} from '../../src/shared/types'
import {createTempTracker, delay, makeFakeHost, preserveDshHome, runWithGreetingCapture, SseCollector, waitUntil} from './integrationFixtures'

const getVersionsOnDisk = async (rootDir: string, slug: string): Promise<string[]> => {
  try {
    return (await readdir(join(rootDir, 'versions', slug))).sort()
  } catch {
    return []
  }
}

const unwrap = <T>(env: {ok: true; value: unknown} | {ok: false; error: {code: string; message: string}}): T => {
  if (!env.ok) throw new Error(`RPC failed: ${env.error.code} ${env.error.message}`)
  return env.value as T
}

describe('host integration external working-tree flow', () => {
  const tracker = createTempTracker()

  afterEach(async () => {
    await tracker.cleanup()
  })

  test('DSH_HOME root resolution, invalid external YAML warnings via SSE without version, recovery publish, and touch hash-skip', async () => {
    const home = await tracker.make('ext-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    const host = makeFakeHost()
    const rootDir = join(home, 'data', 'dsh-teammate')
    let collector: SseCollector | null = null
    let dispose: (() => void | Promise<void>) | undefined
    try {
      const logs = await runWithGreetingCapture(() => apply(host.ctx as unknown as Context))
      expect(logs).toEqual([['hello dsh-teamate']])
      dispose = host.effectDisposers.at(0)
      expect(dispose).toBeDefined()

      const created = unwrap<{slug: string; version: string}>(await host.callRpc(RPC_ENDPOINTS.createQuick, {title: 'Ext Flow', summary: 'External flow teammate'}))
      const slug = created.slug
      expect(created.version).toBe('0.1.0')

      const eventsRes = await host.callRoute(HOST_ROUTES.events, {method: 'GET'})
      if (eventsRes.body === null) throw new Error('Missing SSE body')
      collector = new SseCollector(eventsRes.body)
      await collector.waitForCount(1)

      const dir = join(rootDir, 'teammates', slug)
      await writeFile(join(dir, 'permissions.yaml'), 'version: 1\ntools:\n  deny:\n    - run_code\n', 'utf8')
      await waitUntil(() => {
        const c = collector
        if (c === null) return false
        return c.messages.some(m => {
          const topics = Array.isArray(m.topics) ? (m.topics as string[]) : []
          return m.type === 'change' && m.id === slug && topics.length === 1 && topics.at(0) === 'teammates'
        })
      })
      expect(await getVersionsOnDisk(rootDir, slug)).toEqual(['0.1.0'])

      const beforeFixCount = collector.messages.length
      await writeFile(join(dir, 'permissions.yaml'), '', 'utf8')
      await writeFile(join(dir, 'prompts', '10-identity.md'), 'External recovery prompt after permissions fix\n', 'utf8')
      await waitUntil(() => {
        const c = collector
        if (c === null || c.messages.length <= beforeFixCount) return false
        return c.messages.slice(beforeFixCount).some(m => {
          const topics = Array.isArray(m.topics) ? (m.topics as string[]) : []
          return m.type === 'change' && m.id === slug && topics.includes('versions')
        })
      })
      const recovered = unwrap<MemberDetailDto>(await host.callRpc(RPC_ENDPOINTS.getMember, {slug}))
      expect(recovered.summary.version).toBe('0.1.1')
      expect(recovered.versions.at(0)?.origin).toBe('external')
      expect(recovered.permissions).toEqual({allow: [], deny: []})
      expect(await getVersionsOnDisk(rootDir, slug)).toEqual(['0.1.0', '0.1.1'])

      await delay(500)
      const currentPrompt = await readFile(join(dir, 'prompts', '10-identity.md'), 'utf8')
      const beforeTouchCount = collector.messages.filter(m => m.type === 'change').length
      await writeFile(join(dir, 'prompts', '10-identity.md'), currentPrompt, 'utf8')
      await delay(900)
      expect(await getVersionsOnDisk(rootDir, slug)).toEqual(['0.1.0', '0.1.1'])
      expect(collector.messages.filter(m => m.type === 'change').length).toBe(beforeTouchCount)

      await rm(dir, {recursive: true, force: true})
      await delay(600)
      const overview = unwrap<{stats: {teammateCount: number}}>(await host.callRpc(RPC_ENDPOINTS.getOverview, {}))
      expect(typeof overview.stats.teammateCount).toBe('number')
    } finally {
      if (collector !== null) await collector.close()
      if (dispose !== undefined) await dispose()
      restoreEnv()
    }
  })

  test('missing webServer still registers RPC and fetch routes when connection is present', async () => {
    const home = await tracker.make('no-web-home')
    const restoreEnv = preserveDshHome()
    process.env.DSH_HOME = home
    const host = makeFakeHost({services: {webServer: undefined}})
    let dispose: (() => void | Promise<void>) | undefined
    try {
      await runWithGreetingCapture(() => apply(host.ctx as unknown as Context))
      dispose = host.effectDisposers.at(0)
      expect(host.routes.size).toBe(4)
      expect(host.rpcHandlers.size).toBe(1)
      expect(host.defaults.toolsMap.size).toBe(6)
    } finally {
      if (dispose !== undefined) await dispose()
      restoreEnv()
    }
    expect(host.defaults.toolsMap.size).toBe(0)
  })
})
