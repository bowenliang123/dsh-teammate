import {describe, expect, test} from 'vitest'
import type {ToolRunContextLike} from '../../src/host/dshTypes'
import type {ResolvedRole} from '../../src/host/role'
import type {SpawnRequest, ToolDeps, ToolStoreFace} from '../../src/host/toolExec'
import {
  createTeamToolDefinitions,
  createTeammateDraftDeleteTool,
  createTeammateDraftListTool,
  createTeammateDraftReadTool,
  createTeammateDraftWriteTool,
  createTeammateRateTool,
  createTeammateRunTool,
  isPermissionExemptTool,
  makeRoleToolGuard,
  modeRestrictDenyForRole,
  modeRestrictFilter,
  modeRestrictFilterForRole,
  policyGuardDenial,
  sanitizeRestrictDeny,
  toolGuardDenial,
} from '../../src/host/tools'
import {ALL_TM_TOOLS, DRAFT_TOOLS, NATIVE_SUBAGENT_TOOLS, PERMISSION_EXEMPT_TOOLS, RUNTIME_TM_TOOLS} from '../../src/shared/constants'
import type {SessionBinding, TaskInvocation} from '../../src/shared/types'

function makeExec(agentId: string | null = 'root-1'): ToolRunContextLike {
  const signal = new AbortController().signal
  return agentId === null ? {signal} : {agent: {id: agentId, session: {id: agentId}, ctx: {}}, signal}
}

function makeInv(partial: Partial<TaskInvocation> = {}): TaskInvocation {
  return {
    id: 'inv-settled',
    tmSlug: 'alpha',
    tmVersion: '0.1.0',
    rootSessionId: 'root-1',
    childSessionId: 'child-settled',
    childAgentName: 'agent-settled',
    segment: 1,
    startEventIndex: 0,
    endEventIndex: 3,
    taskSummary: 'did work',
    startedAt: 10,
    endedAt: 20,
    status: 'completed',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: 20,
    ...partial,
  }
}

function makeFakeDeps(mode = 'auto', training = false) {
  const inv = makeInv({status: 'completed'})
  const store: ToolStoreFace = {
    hasActiveTeammate: slug => slug === 'alpha',
    getSessionBindingCached: (sid): SessionBinding | null =>
      training ? {sessionId: sid, tmSlug: 'alpha', kind: 'training', purpose: 'train', title: 'Train', activeDraftId: 'd1', acceptedVersions: [], createdAt: 1, lastActivityAt: 1} : null,
    getSessionModeCached: () => mode,
    getTeammateSummaryCached: slug => ({
      slug,
      title: 'Alpha',
      summary: 'Alpha summary',
      hue: 'mist',
      version: '0.1.0',
      tags: [],
      model: null,
      reasoningEffort: null,
      openDraftCount: 0,
      openDraftItemCount: 0,
      hasCustomAvatar: false,
      hasLocalResources: false,
      avg: null,
      ratedCount: 0,
      taskCount: 0,
      updatedAt: 1,
    }),
    getUnratedSettledForRoot: () => [inv],
    getActiveVersion: () => Promise.resolve('0.1.0'),
    saveInvocation: () => Promise.resolve(),
    getInvocation: id => Promise.resolve(id === inv.id ? inv : null),
    rateByAgent: (_id, score) => Promise.resolve({invocation: {...inv, agentScore: score}, userScoreKept: false}),
    findInvocationsByRoot: () => Promise.resolve([inv]),
    writeDraftForSession: () => Promise.resolve({draftId: 'd1', title: 'D', tmSlug: 'alpha', changedLabels: ['L'], itemCount: 1, added: 1, removed: 0, paths: ['context/a.md']}),
    deleteDraftForSession: () => Promise.resolve({draftId: 'd1', title: 'D', tmSlug: 'alpha', changedLabels: ['L'], itemCount: 1, added: 0, removed: 1, paths: ['context/a.md']}),
    listActiveDraftForSession: () => Promise.resolve(null),
    readDraftPathForSession: (sid, rel) => Promise.resolve({path: rel, content: `content for ${sid}:${rel}`}),
  }
  const spawnRequests: SpawnRequest[] = []
  const spawnedIds: string[] = []
  const settledIds: string[] = []
  const deps: ToolDeps = {
    store,
    spawnChild: req => {
      spawnRequests.push(req)
      return Promise.resolve({childId: req.childId, name: 'agent-child-1', result: Promise.resolve({stopReason: 'completed'})})
    },
    onSpawned: childId => {
      spawnedIds.push(childId)
    },
    onSpawnSettled: childId => {
      settledIds.push(childId)
    },
    uuidFn: () => 'child-fixed-uuid',
  }
  return {deps, spawnRequests}
}

const SUPPORTED_KEYS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples'])

function assertSupportedSchemaSubset(node: unknown): void {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) throw new Error('schema node must be plain object')
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (!SUPPORTED_KEYS.has(k)) throw new Error(`Unsupported JSON schema keyword: ${k}`)
    if (k === 'properties' && v !== null && typeof v === 'object') {
      for (const sub of Object.values(v as Record<string, unknown>)) assertSupportedSchemaSubset(sub)
    }
  }
}

describe('createTeamToolDefinitions and individual factories', () => {
  test('produces exact 6 plain ToolDefinition objects with DSH-compatible parameters and output schema', () => {
    const {deps} = makeFakeDeps()
    const defs = createTeamToolDefinitions(deps)
    expect(defs.map(d => d.name)).toEqual(ALL_TM_TOOLS)
    expect(defs.map(d => d.name)).toEqual(['teammate_run', 'teammate_rate', 'teammate_draft_write', 'teammate_draft_delete', 'teammate_draft_list', 'teammate_draft_read'])
    const individuals = [
      createTeammateRunTool(deps),
      createTeammateRateTool(deps),
      createTeammateDraftWriteTool(deps),
      createTeammateDraftDeleteTool(deps),
      createTeammateDraftListTool(deps),
      createTeammateDraftReadTool(deps),
    ]
    expect(individuals.map(d => d.name)).toEqual(defs.map(d => d.name))
    for (let i = 0; i < defs.length; i += 1) {
      const def = defs[i]
      const ind = individuals[i]
      expect(def.name).toBe(ind.name)
      expect(def.host).toBe('independent')
      expect(def.description.length).toBeGreaterThan(5)
      expect(def.parameters.type).toBe('object')
      expect(Array.isArray(def.parameters.required)).toBe(true)
      assertSupportedSchemaSubset(def.parameters)
      assertSupportedSchemaSubset(def.output.schema)
      expect(def.output.schema).toEqual({type: 'string'})
      expect(def.output.render({}, 'hello output')).toEqual([{type: 'text', text: 'hello output'}])
      expect(def.output.render({}, null)).toEqual([{type: 'text', text: ''}])
      expect(ind.output.render({}, 123)).toEqual([{type: 'text', text: ''}])
    }
    const runParams = defs[0]?.parameters as {required?: unknown; properties?: Record<string, unknown>}
    expect(runParams.required).toEqual(['teammate', 'prompt'])
    const rateParams = defs[1]?.parameters as {required?: unknown}
    expect(rateParams.required).toEqual(['score'])
    expect(defs.every(d => d.name !== 'run_code')).toBe(true)
  })

  test('all 6 execute wrappers delegate to executors and propagate role errors', async () => {
    const {deps} = makeFakeDeps('auto', false)
    const defs = createTeamToolDefinitions(deps)
    const exec = makeExec('root-1')
    const byName = new Map(defs.map(d => [d.name, d] as const))
    const runDef = byName.get('teammate_run')
    const rateDef = byName.get('teammate_rate')
    const listDef = byName.get('teammate_draft_list')
    const readDef = byName.get('teammate_draft_read')
    if (runDef === undefined || rateDef === undefined || listDef === undefined || readDef === undefined) throw new Error('missing defs')
    const runOut = await runDef.execute({teammate: 'alpha', prompt: 'go'}, exec)
    expect(runOut).toContain('agent-child-1')
    const rateOut = await rateDef.execute({score: 9, invocationId: 'inv-settled'}, exec)
    expect(rateOut).toContain('inv-settled')
    await expect(listDef.execute({}, exec)).rejects.toThrow('Draft tools')
    await expect(readDef.execute({path: 'context/a.md'}, exec)).rejects.toThrow('Draft tools')

    const tDeps = makeFakeDeps('auto', true)
    const tDefs = createTeamToolDefinitions(tDeps.deps)
    const tByName = new Map(tDefs.map(d => [d.name, d] as const))
    const wDef = tByName.get('teammate_draft_write')
    const dDef = tByName.get('teammate_draft_delete')
    const lDef = tByName.get('teammate_draft_list')
    const rDef = tByName.get('teammate_draft_read')
    const runDenied = tByName.get('teammate_run')
    if (wDef === undefined || dDef === undefined || lDef === undefined || rDef === undefined || runDenied === undefined) throw new Error('missing training defs')
    await expect(wDef.execute({path: 'context/a.md', content: 'hello'}, makeExec())).resolves.toContain('context/a.md')
    await expect(dDef.execute({path: 'context/a.md'}, makeExec())).resolves.toContain('context/a.md')
    await expect(lDef.execute({}, makeExec())).resolves.toContain('No active draft')
    await expect(rDef.execute({path: 'context/a.md'}, makeExec())).resolves.toContain('content for root-1:context/a.md')
    await expect(runDenied.execute({teammate: 'alpha', prompt: 'go'}, makeExec())).rejects.toThrow('training')
  })
})

describe('guard and mode restrict helpers', () => {
  test('isPermissionExemptTool matches exact PERMISSION_EXEMPT_TOOLS list', () => {
    for (const name of PERMISSION_EXEMPT_TOOLS) expect(isPermissionExemptTool(name)).toBe(true)
    expect(isPermissionExemptTool('run_code')).toBe(true)
    expect(isPermissionExemptTool('teammate_run')).toBe(false)
    expect(isPermissionExemptTool('bash')).toBe(false)
  })

  test('sanitizeRestrictDeny and modeRestrictFilter strip run_code and exempt tools and dedupe', () => {
    expect(sanitizeRestrictDeny(['run_code', 'teammate_run', 'skill', 'send_message', 'list_agents', 'wait_agent', 'teammate_run'])).toEqual(['teammate_run'])
    expect(sanitizeRestrictDeny([])).toEqual([])
    expect(modeRestrictFilter(['run_code', 'skill'])).toBeNull()
    expect(modeRestrictFilter(['run_code', 'subagent', 'teammate_rate'])).toEqual({deny: ['subagent', 'teammate_rate']})
  })

  test('modeRestrictDenyForRole and modeRestrictFilterForRole match toolPolicyForRole sanitized deny', () => {
    const roles: ResolvedRole[] = [
      {kind: 'training', tmSlug: 'alpha', purpose: 'train'},
      {kind: 'archived-training', tmSlug: 'alpha'},
      {kind: 'normal', mode: 'off'},
      {kind: 'normal', mode: 'auto'},
      {kind: 'normal', mode: 'alpha'},
    ]
    expect(modeRestrictDenyForRole(roles[0])).toEqual([...RUNTIME_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'])
    expect(modeRestrictDenyForRole(roles[1])).toEqual([...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'])
    expect(modeRestrictDenyForRole(roles[2])).toEqual([...ALL_TM_TOOLS])
    expect(modeRestrictDenyForRole(roles[3])).toEqual([...DRAFT_TOOLS, 'plugin_manager'])
    expect(modeRestrictDenyForRole(roles[4])).toEqual([...DRAFT_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'])
    for (const role of roles) {
      for (const isSub of [false, true]) {
        const deny = modeRestrictDenyForRole(role, isSub)
        expect(deny).not.toContain('run_code')
        const filter = modeRestrictFilterForRole(role, isSub)
        expect(filter).toEqual(deny.length === 0 ? null : {deny})
      }
    }
    expect(modeRestrictDenyForRole({kind: 'normal', mode: 'auto'}, true)).toEqual([...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'])
  })

  test('policyGuardDenial and makeRoleToolGuard enforce role deny while exempting transport tools', () => {
    const training: ResolvedRole = {kind: 'training', tmSlug: 'alpha', purpose: 'train'}
    const auto: ResolvedRole = {kind: 'normal', mode: 'auto'}
    expect(policyGuardDenial('run_code', training)).toBeUndefined()
    expect(policyGuardDenial('send_message', training)).toBeUndefined()
    expect(policyGuardDenial('read', auto)).toBeUndefined()
    expect(policyGuardDenial('teammate_run', training)).toEqual(expect.stringContaining('teammate_run'))
    expect(policyGuardDenial('teammate_run', auto)).toBeUndefined()

    const guard = makeRoleToolGuard(() => training)
    expect(guard({name: 'teammate_run'})).toBeTypeOf('string')
    expect(guard({name: 'teammate_draft_write'})).toBeUndefined()
    expect(guard({name: 'run_code'})).toBeUndefined()

    const subGuard = makeRoleToolGuard(() => auto, true)
    expect(subGuard({name: 'subagent'})).toBeTypeOf('string')
    expect(subGuard({name: 'teammate_run'})).toBeTypeOf('string')
  })

  test('toolGuardDenial handles exempt, explicit deny, non-empty allow, empty allow branches', () => {
    expect(toolGuardDenial('run_code', ['run_code'], [])).toBeUndefined()
    expect(toolGuardDenial('send_message', [], ['read'])).toBeUndefined()
    expect(toolGuardDenial('bash', ['bash'], ['bash'])).toBeTypeOf('string')
    expect(toolGuardDenial('write', [], ['read'])).toBeTypeOf('string')
    expect(toolGuardDenial('read', [], ['read'])).toBeUndefined()
    expect(toolGuardDenial('read', ['bash'])).toBeUndefined()
  })
})
