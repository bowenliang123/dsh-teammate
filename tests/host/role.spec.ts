import {describe, expect, test} from 'vitest'
import {resolveEffectiveMode, resolveSessionRole, toolPolicyForRole, type ResolvedRole} from '../../src/host/role'
import {ALL_TM_TOOLS, DRAFT_TOOLS, NATIVE_SUBAGENT_TOOLS, RUNTIME_TM_TOOLS} from '../../src/shared/constants'
import type {SessionBinding} from '../../src/shared/types'

function binding(partial: Partial<SessionBinding>): SessionBinding {
  return {sessionId: 's1', tmSlug: 'alpha', kind: 'training', purpose: 'train', title: 'Session', activeDraftId: null, acceptedVersions: [], createdAt: 1, lastActivityAt: 2, ...partial}
}

const activeAlpha = (slug: string): boolean => slug === 'alpha'
const noneActive = (): boolean => false

describe('resolveSessionRole', () => {
  test('training role wins over mode auto, off and specific tmSlug when TM active', () => {
    const b = binding({kind: 'training', purpose: 'train', tmSlug: 'alpha'})
    for (const mode of ['off', 'auto', 'beta']) {
      expect(resolveSessionRole(b, mode, activeAlpha)).toEqual({kind: 'training', tmSlug: 'alpha', purpose: 'train'})
    }
  })

  test('create purpose training wins even with empty slug or missing teammate and over off mode', () => {
    expect(resolveSessionRole(binding({purpose: 'create', tmSlug: '', kind: 'training'}), 'off', noneActive)).toEqual({kind: 'training', tmSlug: '', purpose: 'create'})
    expect(resolveSessionRole(binding({purpose: 'create', tmSlug: 'new-member', kind: 'training'}), 'off', noneActive)).toEqual({kind: 'training', tmSlug: 'new-member', purpose: 'create'})
  })

  test('train purpose with empty slug stays training even when teammate missing', () => {
    expect(resolveSessionRole(binding({purpose: 'train', tmSlug: '', kind: 'training'}), 'auto', noneActive)).toEqual({kind: 'training', tmSlug: '', purpose: 'train'})
  })

  test('deleted teammate train binding resolves to archived-training even when mode is off or auto', () => {
    const b = binding({kind: 'training', purpose: 'train', tmSlug: 'deleted-tm'})
    expect(resolveSessionRole(b, 'off', noneActive)).toEqual({kind: 'archived-training', tmSlug: 'deleted-tm'})
    expect(resolveSessionRole(b, 'auto', noneActive)).toEqual({kind: 'archived-training', tmSlug: 'deleted-tm'})
  })

  test('chat binding and null binding resolve normal mode with missing TM fallback to off', () => {
    const chat = binding({kind: 'chat', purpose: 'train', tmSlug: 'alpha'})
    expect(resolveSessionRole(chat, 'off', activeAlpha)).toEqual({kind: 'normal', mode: 'off'})
    expect(resolveSessionRole(chat, 'auto', activeAlpha)).toEqual({kind: 'normal', mode: 'auto'})
    expect(resolveSessionRole(chat, 'alpha', activeAlpha)).toEqual({kind: 'normal', mode: 'alpha'})
    expect(resolveSessionRole(chat, 'missing-tm', activeAlpha)).toEqual({kind: 'normal', mode: 'off'})
    expect(resolveSessionRole(null, 'alpha', activeAlpha)).toEqual({kind: 'normal', mode: 'alpha'})
    expect(resolveSessionRole(null, 'off', noneActive)).toEqual({kind: 'normal', mode: 'off'})
  })
})

describe('resolveEffectiveMode', () => {
  test('defaults undefined stored mode to auto and validates specific TM existence', () => {
    expect(resolveEffectiveMode(undefined, noneActive)).toBe('auto')
    expect(resolveEffectiveMode('auto', noneActive)).toBe('auto')
    expect(resolveEffectiveMode('off', activeAlpha)).toBe('off')
    expect(resolveEffectiveMode('alpha', activeAlpha)).toBe('alpha')
    expect(resolveEffectiveMode('beta', activeAlpha)).toBe('off')
    expect(resolveEffectiveMode('', activeAlpha)).toBe('off')
  })
})

describe('toolPolicyForRole', () => {
  test('subagent children deny all 6 TM tools plus native subagent tools and both flags false', () => {
    const roles: ResolvedRole[] = [
      {kind: 'training', tmSlug: 'alpha', purpose: 'train'},
      {kind: 'archived-training', tmSlug: 'alpha'},
      {kind: 'normal', mode: 'auto'},
    ]
    for (const role of roles) {
      const policy = toolPolicyForRole(role, true)
      expect(policy.deny).toEqual([...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'])
      expect(policy.allowRun).toBe(false)
      expect(policy.allowDrafts).toBe(false)
      expect(policy.deny).not.toContain('run_code')
    }
  })

  test('training role denies runtime and native subagent tools while allowing draft tools', () => {
    const policy = toolPolicyForRole({kind: 'training', tmSlug: 'alpha', purpose: 'create'}, false)
    expect(policy).toEqual({deny: [...RUNTIME_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: false, allowDrafts: true})
  })

  test('archived-training denies all TM and native subagent tools with default isSubagent arg', () => {
    const policy = toolPolicyForRole({kind: 'archived-training', tmSlug: 'alpha'})
    expect(policy).toEqual({deny: [...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: false, allowDrafts: false})
  })

  test('normal off denies 6 TM tools only and keeps native subagent tools available', () => {
    const policy = toolPolicyForRole({kind: 'normal', mode: 'off'}, false)
    expect(policy).toEqual({deny: [...ALL_TM_TOOLS], allowRun: false, allowDrafts: false})
    for (const nativeTool of NATIVE_SUBAGENT_TOOLS) expect(policy.deny).not.toContain(nativeTool)
  })

  test('normal auto denies only draft tools and allows run', () => {
    expect(toolPolicyForRole({kind: 'normal', mode: 'auto'}, false)).toEqual({deny: [...DRAFT_TOOLS, 'plugin_manager'], allowRun: true, allowDrafts: false})
  })

  test('normal specific member denies draft and native subagent tools and allows run', () => {
    expect(toolPolicyForRole({kind: 'normal', mode: 'alpha'}, false)).toEqual({deny: [...DRAFT_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: true, allowDrafts: false})
  })
})
