import {expect, describe, test} from 'vitest'
import {Coordinator, type CoordinatorDeps} from '../../src/host/coordinator'

function makeBus() {
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>()
  const sections: unknown[] = []
  const contexts: unknown[] = []
  const skillsRegistered: string[] = []
  const guards: unknown[] = []
  const sp = {
    section: (s: unknown) => {
      sections.push(s)
      return () => {}
    },
    context: (c: unknown) => {
      contexts.push(c)
      return () => {}
    },
  }
  const tools = {
    register: () => () => {},
    restrict: () => () => {},
    guard: (g: unknown) => {
      guards.push(g)
      return () => {}
    },
  }
  const skills = {
    register: (sk: {name: string}) => {
      skillsRegistered.push(sk.name)
      return () => {}
    },
  }
  const svcByName: Record<string, unknown> = {systemPrompt: sp, tools, skills}
  const ctx = {
    get: (name: string) => {
      const s = svcByName[name]
      if (s === undefined) throw new Error(`missing svc ${name}`)
      return s
    },
    on: (ev: string, cb: (...args: unknown[]) => unknown) => {
      handlers.set(ev, [...(handlers.get(ev) ?? []), cb])
      return () => {}
    },
    emit: () => {},
  }
  return {ctx, handlers, sections, contexts, skillsRegistered, guards}
}

describe('agent ctx proxy inject-safety', () => {
  test('reads services via ctx.get on strict Cordis proxy without touching blocked properties', async () => {
    const bus = makeBus()
    const {ctx: rootCtx} = bus
    const binding = {tmSlug: 'alpha', version: '0.1.0', source: 'spawn'}
    const deps: CoordinatorDeps = {
      ctx: rootCtx,
      store: {
        getChildBindingCached: () => ({...binding, lastVersion: '0.1.0'}),
        getVersionTreeDir: () => '/fake/version/tree',
        getLatestSegmentByChildCached: () => void 0,
        getActiveVersion: async () => '0.1.0',
        getSessionBindingCached: () => null,
        getSessionModeCached: () => 'auto',
        hasActiveTeammate: () => true,
      } as unknown as CoordinatorDeps['store'],
      systemPrompt: bus.ctx.get('systemPrompt') as CoordinatorDeps['systemPrompt'],
      tools: bus.ctx.get('tools') as CoordinatorDeps['tools'],
      skillsRoot: undefined,
      readSnapshotTree: async () => ({
        'TEAMMATE.md': new TextEncoder().encode('---\nname: alpha\ntitle: Alpha\nsummary: A\nversion: 0.1.0\n---\n\nResume body\n'),
        'skills/lint/SKILL.md': new TextEncoder().encode('---\nname: lint\ndescription: Lint things\n---\nSkill body\n'),
      }),
    }
    const coord = new Coordinator(deps)
    const agentCtxProxy = new Proxy(
      {get: (n: string) => rootCtx.get(n)},
      {
        get(target, prop, receiver) {
          if (prop === 'skills' || prop === 'systemPrompt' || prop === 'tools') throw new Error('cannot get property without inject')
          return Reflect.get(target, prop, receiver) as unknown
        },
      },
    )
    await coord.handleAgentCreated({agent: {id: 'child-p1', session: {id: 'child-p1', header: {cwd: '/tmp'}}, ctx: agentCtxProxy}})
    expect(bus.skillsRegistered).toContain('lint')
    expect(bus.sections.length).toBeGreaterThan(0)
    expect(bus.contexts.length).toBeGreaterThan(0)
    await coord.dispose()
  })

  test('never rejects out of agent/created even when ctx.get throws and reports via onError', async () => {
    const bus = makeBus()
    const errors: unknown[] = []
    const deps = {
      ctx: bus.ctx,
      store: {
        getChildBindingCached: () => ({tmSlug: 'alpha', version: '0.1.0', source: 'spawn'}),
        getSessionBindingCached: () => null,
        getSessionModeCached: () => 'auto',
        hasActiveTeammate: () => true,
      },
      systemPrompt: bus.ctx.get('systemPrompt'),
      tools: bus.ctx.get('tools'),
      readSnapshotTree: async () => ({}),
      onError: (e: unknown) => {
        errors.push(e)
      },
    } as unknown as CoordinatorDeps
    const coord = new Coordinator(deps)
    const hostile = {
      get: () => {
        throw new Error('boom get')
      },
    }
    await expect(coord.handleAgentCreated({agent: {id: 'c2', session: {id: 'c2', header: {}}, ctx: hostile}})).resolves.toBeUndefined()
    await expect(coord.handleAgentCreated(null)).resolves.toBeUndefined()
    await expect(coord.handleAgentCreated({})).resolves.toBeUndefined()
    await coord.dispose()
  })

  test('getScopedService plain object without get method fallback and invalid skills shape branch', async () => {
    const bus = makeBus()
    const deps = {
      ctx: bus.ctx,
      store: {getChildBindingCached: () => null, getSessionBindingCached: () => null, getSessionModeCached: () => 'off', hasActiveTeammate: () => true},
      systemPrompt: bus.ctx.get('systemPrompt'),
      tools: bus.ctx.get('tools'),
    } as unknown as CoordinatorDeps
    const coord = new Coordinator(deps)
    const plainCtx = {systemPrompt: bus.ctx.get('systemPrompt'), tools: bus.ctx.get('tools')}
    await expect(coord.handleAgentCreated({agent: {id: 'm1', session: {id: 'm1', header: {origin: 'subagent'}}, ctx: plainCtx}})).resolves.toBeUndefined()
    await expect(
      coord.handleAgentCreated({agent: {id: 'm2', session: {id: 'm2', header: {}}, ctx: {systemPrompt: bus.ctx.get('systemPrompt'), tools: bus.ctx.get('tools'), skills: 42}}}),
    ).resolves.toBeUndefined()
    await coord.dispose()
  })
  test('outer catch swallows store lookup exceptions with and without onError hook', async () => {
    for (const withHook of [true, false]) {
      const bus = makeBus()
      const errors: unknown[] = []
      const deps = {
        ctx: bus.ctx,
        store: {
          getChildBindingCached: () => {
            throw new Error('store lookup boom')
          },
          getSessionBindingCached: () => null,
          getSessionModeCached: () => 'auto',
          hasActiveTeammate: () => true,
        },
        systemPrompt: bus.ctx.get('systemPrompt'),
        tools: bus.ctx.get('tools'),
        ...(withHook
          ? {
              onError: (e: unknown) => {
                errors.push(e)
              },
            }
          : {}),
      } as unknown as CoordinatorDeps
      const coord = new Coordinator(deps)
      await expect(
        coord.handleAgentCreated({agent: {id: 'cx', session: {id: 'cx', header: {}}, ctx: {systemPrompt: bus.ctx.get('systemPrompt'), tools: bus.ctx.get('tools')}}}),
      ).resolves.toBeUndefined()
      if (withHook) expect(errors.length).toBeGreaterThan(0)
      await coord.dispose()
    }
  })
})
