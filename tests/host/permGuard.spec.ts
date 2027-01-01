import {describe, expect, test} from 'vitest'
import {childRestrictDeny, makeChildToolGuard, permissionGuardDenial, permissionSectionText, permissionsActive} from '../../src/host/permGuard'
import {PERMISSION_EXEMPT_TOOLS, ALL_TM_TOOLS, NATIVE_SUBAGENT_TOOLS} from '../../src/shared/constants'

describe('permissionGuardDenial', () => {
  test('exempts transport tools always even when listed in deny or omitted from allow', () => {
    const perm = {allow: ['read'], deny: [...PERMISSION_EXEMPT_TOOLS]}
    for (const name of PERMISSION_EXEMPT_TOOLS) {
      expect(permissionGuardDenial(name, perm)).toBeUndefined()
      expect(permissionGuardDenial(name, {allow: [], deny: [name]})).toBeUndefined()
    }
  })

  test('denies explicit deny entries with permission message', () => {
    const perm = {allow: [], deny: ['bash', 'write']}
    expect(permissionGuardDenial('bash', perm)).toBe('Tool bash is denied by teammate permissions.')
    expect(permissionGuardDenial('read', perm)).toBeUndefined()
  })

  test('denies non-allowlisted tools when allow list non-empty and allows listed tools', () => {
    const perm = {allow: ['read', 'grep'], deny: []}
    expect(permissionGuardDenial('edit', perm)).toBe('Tool edit is not in the allowed tool list for this teammate.')
    expect(permissionGuardDenial('read', perm)).toBeUndefined()
  })

  test('allows everything non-exempt when allow empty and tool not denied', () => {
    const perm = {allow: [], deny: ['edit']}
    expect(permissionGuardDenial('web_fetch', perm)).toBeUndefined()
    expect(permissionGuardDenial('run_code', perm)).toBeUndefined()
  })
})

describe('childRestrictDeny and guard composition', () => {
  test('childRestrictDeny merges explicit deny and management deny without exempt tools and dedupes sorted', () => {
    const perm = {allow: ['read'], deny: ['write', 'run_code', 'send_message']}
    const out = childRestrictDeny(perm, [...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'write'])
    expect(out).not.toContain('run_code')
    expect(out).not.toContain('send_message')
    expect(out).toContain('write')
    expect(out).toContain('teammate_run')
    expect(out).toContain('subagent')
    expect(out).toEqual([...out].sort())
    expect(new Set(out).size).toBe(out.length)
  })

  test('childRestrictDeny defaults extraDeny to empty and never produces empty-object allow filters', () => {
    expect(childRestrictDeny({allow: [], deny: []})).toEqual([])
    expect(childRestrictDeny({allow: [], deny: ['run_code']})).toEqual([])
  })

  test('makeChildToolGuard enforces perm rules first then management deny then allows the rest', () => {
    const guard = makeChildToolGuard({allow: ['read', 'web_fetch'], deny: ['web_fetch']}, ['teammate_run', 'subagent', 'run_code'])
    expect(guard({name: 'run_code'})).toBeUndefined()
    expect(guard({name: 'web_fetch'})).toBe('Tool web_fetch is denied by teammate permissions.')
    expect(guard({name: 'edit'})).toBe('Tool edit is not in the allowed tool list for this teammate.')
    expect(guard({name: 'teammate_run'})).toBe('Tool teammate_run is disabled inside teammate subagents.')
    expect(guard({name: 'subagent'})).toBe('Tool subagent is disabled inside teammate subagents.')
    expect(guard({name: 'read'})).toBeUndefined()
    const openGuard = makeChildToolGuard({allow: [], deny: []})
    expect(openGuard({name: 'bash'})).toBeUndefined()
  })
})

describe('permission prompt section text', () => {
  test('permissionsActive reflects allow or deny membership', () => {
    expect(permissionsActive({allow: [], deny: []})).toBe(false)
    expect(permissionsActive({allow: ['read'], deny: []})).toBe(true)
    expect(permissionsActive({allow: [], deny: ['edit']})).toBe(true)
  })

  test('permissionSectionText returns empty when inactive and lists allow/deny and exemptions when active', () => {
    expect(permissionSectionText({allow: [], deny: []})).toBe('')
    const allowOnly = permissionSectionText({allow: ['read'], deny: []})
    expect(allowOnly).toContain('Allowed tools: read.')
    expect(allowOnly).not.toContain('Denied tools:')
    expect(allowOnly).toContain('run_code')
    const denyOnly = permissionSectionText({allow: [], deny: ['bash']})
    expect(denyOnly).toContain('Denied tools: bash.')
    expect(denyOnly).not.toContain('Allowed tools:')
    const both = permissionSectionText({allow: ['read'], deny: ['bash']})
    expect(both).toContain('Allowed tools: read.')
    expect(both).toContain('Denied tools: bash.')
  })
})
