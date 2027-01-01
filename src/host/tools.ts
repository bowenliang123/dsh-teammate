import {PERMISSION_EXEMPT_TOOLS} from '../shared/constants'
import type {ToolDefinitionLike, ToolGuardExecutionLike, ToolRunContextLike} from './dshTypes'
import {type ResolvedRole, toolPolicyForRole} from './role'
import {deleteDraftTool, listDraftTool, rateTeammate, readDraftTool, runTeammate, writeDraftTool, type ToolDeps} from './toolExec'

const renderText = (_args: unknown, value: unknown): Array<{type: 'text'; text: string}> => [{type: 'text', text: typeof value === 'string' ? value : ''}]

const stringOutput = {schema: {type: 'string'}, render: renderText}

const textProp = (description: string): Record<string, unknown> => ({type: 'string', description})

export function createTeammateRunTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_run',
    description: 'Delegate a task to an active teammate subagent and track it as a scored invocation segment.',
    parameters: {
      type: 'object',
      properties: {
        teammate: textProp('Teammate slug to run'),
        prompt: textProp('Task instructions to send to the teammate child agent'),
        label: textProp('Optional short label for the spawned teammate child'),
      },
      required: ['teammate', 'prompt'],
    },
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await runTeammate(args, exec, deps)
      return out
    },
  }
}

export function createTeammateRateTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_rate',
    description: 'Score a settled teammate task segment from 1 to 10 with brief evidence. Waits briefly for settlement if the segment just finished.',
    parameters: {
      type: 'object',
      properties: {
        score: {type: 'number', description: 'Score from 1 to 10 (decimals allowed)'},
        comment: textProp('Brief evidence for the score (up to 500 chars)'),
        invocationId: textProp('Exact invocation segment id to rate'),
        child: textProp('Child agent name or child session id whose latest settled segment to rate'),
      },
      required: ['score'],
    },
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await rateTeammate(args, exec, deps)
      return out
    },
  }
}

export function createTeammateDraftWriteTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_draft_write',
    description: 'Write or update a package file in the training session active draft (never edits live version directly).',
    parameters: {
      type: 'object',
      properties: {
        path: textProp('Package-relative path such as prompts/10-identity.md or context/style.md'),
        content: textProp('Full file content to write into the draft'),
        reason: textProp('Optional short reason for this draft change'),
        draftTitle: textProp('Optional title when creating the draft'),
      },
      required: ['path', 'content'],
    },
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await writeDraftTool(args, exec, deps)
      return out
    },
  }
}

export function createTeammateDraftDeleteTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_draft_delete',
    description: 'Mark a package file or unit for deletion in the training session active draft.',
    parameters: {type: 'object', properties: {path: textProp('Package-relative path to remove in the draft'), reason: textProp('Optional short reason for removing this item')}, required: ['path']},
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await deleteDraftTool(args, exec, deps)
      return out
    },
  }
}

export function createTeammateDraftListTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_draft_list',
    description: 'List active draft metadata and pending semantic change items for this training session.',
    parameters: {type: 'object', properties: {}, required: []},
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await listDraftTool(args, exec, deps)
      return out
    },
  }
}

export function createTeammateDraftReadTool(deps: ToolDeps): ToolDefinitionLike {
  return {
    name: 'teammate_draft_read',
    description: 'Read the current draft target content for a package path (draft overlay applied).',
    parameters: {type: 'object', properties: {path: textProp('Package-relative path to read from the draft target tree')}, required: ['path']},
    output: stringOutput,
    host: 'independent',
    execute: async (args: unknown, exec: ToolRunContextLike): Promise<string> => {
      const out = await readDraftTool(args, exec, deps)
      return out
    },
  }
}

export function createTeamToolDefinitions(deps: ToolDeps): ToolDefinitionLike[] {
  return [
    createTeammateRunTool(deps),
    createTeammateRateTool(deps),
    createTeammateDraftWriteTool(deps),
    createTeammateDraftDeleteTool(deps),
    createTeammateDraftListTool(deps),
    createTeammateDraftReadTool(deps),
  ]
}

export function isPermissionExemptTool(name: string): boolean {
  return PERMISSION_EXEMPT_TOOLS.includes(name)
}

export function sanitizeRestrictDeny(deny: readonly string[]): string[] {
  return [...new Set(deny.filter(name => !isPermissionExemptTool(name)))]
}

export function modeRestrictFilter(deny: readonly string[]): {deny: string[]} | null {
  const clean = sanitizeRestrictDeny(deny)
  return clean.length === 0 ? null : {deny: clean}
}

export function modeRestrictDenyForRole(role: ResolvedRole, isSubagent?: boolean): string[] {
  return sanitizeRestrictDeny(toolPolicyForRole(role, isSubagent).deny)
}

export function modeRestrictFilterForRole(role: ResolvedRole, isSubagent?: boolean): {deny: string[]} | null {
  return modeRestrictFilter(toolPolicyForRole(role, isSubagent).deny)
}

export function policyGuardDenial(toolName: string, role: ResolvedRole, isSubagent?: boolean): string | undefined {
  if (isPermissionExemptTool(toolName)) return
  const policy = toolPolicyForRole(role, isSubagent)
  if (!policy.deny.includes(toolName)) return
  return `Tool ${toolName} is disabled by teammate session policy (${role.kind})`
}

export function toolGuardDenial(toolName: string, deny: readonly string[], allow: readonly string[] = []): string | undefined {
  if (isPermissionExemptTool(toolName)) return
  if (deny.includes(toolName)) return `Tool ${toolName} is denied by teammate policy`
  if (allow.length > 0 && !allow.includes(toolName)) return `Tool ${toolName} is not in the allowed tool list`
}

export function makeRoleToolGuard(getRole: () => ResolvedRole, isSubagent?: boolean): (exec: ToolGuardExecutionLike) => string | undefined {
  return exec => policyGuardDenial(exec.name, getRole(), isSubagent)
}
