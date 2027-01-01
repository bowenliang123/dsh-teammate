import {PERMISSION_EXEMPT_TOOLS} from '../shared/constants'
import type {PermissionsSpec} from '../shared/types'
import type {ToolGuardExecutionLike} from './dshTypes'

export function permissionsActive(perm: PermissionsSpec): boolean {
  return perm.allow.length > 0 || perm.deny.length > 0
}

export function permissionGuardDenial(toolName: string, perm: PermissionsSpec): string | undefined {
  if (PERMISSION_EXEMPT_TOOLS.includes(toolName)) return
  if (perm.deny.includes(toolName)) return `Tool ${toolName} is denied by teammate permissions.`
  if (perm.allow.length > 0 && !perm.allow.includes(toolName)) return `Tool ${toolName} is not in the allowed tool list for this teammate.`
}

export function childRestrictDeny(perm: PermissionsSpec, extraDeny: readonly string[] = []): string[] {
  const combined = [...perm.deny, ...extraDeny].filter(name => !PERMISSION_EXEMPT_TOOLS.includes(name))
  return [...new Set(combined)].sort()
}

export function makeChildToolGuard(perm: PermissionsSpec, managementDeny: readonly string[] = []): (exec: ToolGuardExecutionLike) => string | undefined {
  const managementSet = new Set(managementDeny.filter(name => !PERMISSION_EXEMPT_TOOLS.includes(name)))
  return exec => {
    if (PERMISSION_EXEMPT_TOOLS.includes(exec.name)) return
    if (managementSet.has(exec.name)) return `Tool ${exec.name} is disabled inside teammate subagents.`
    return permissionGuardDenial(exec.name, perm)
  }
}

export function permissionSectionText(perm: PermissionsSpec): string {
  if (!permissionsActive(perm)) return ''
  const lines = ['Teammate tool permission boundaries are enforced for this session:']
  if (perm.allow.length > 0) lines.push(`Allowed tools: ${perm.allow.join(', ')}.`)
  if (perm.deny.length > 0) lines.push(`Denied tools: ${perm.deny.join(', ')}.`)
  lines.push(`Built-in communication and skill transport tools (${PERMISSION_EXEMPT_TOOLS.join(', ')}) are always exempt and allowed.`)
  return lines.join('\n')
}
