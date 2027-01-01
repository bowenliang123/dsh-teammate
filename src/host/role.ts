import {ALL_TM_TOOLS, DRAFT_TOOLS, NATIVE_SUBAGENT_TOOLS, RUNTIME_TM_TOOLS} from '../shared/constants'
import type {SessionBinding} from '../shared/types'

export type ResolvedRole = {kind: 'training'; tmSlug: string; purpose: 'train' | 'create'} | {kind: 'archived-training'; tmSlug: string} | {kind: 'normal'; mode: string}

export function resolveEffectiveMode(storedMode: string | undefined, hasActiveTeammate: (slug: string) => boolean): string {
  const mode = storedMode ?? 'auto'
  if (mode === 'off' || mode === 'auto') return mode
  return hasActiveTeammate(mode) ? mode : 'off'
}

export function resolveSessionRole(binding: SessionBinding | null, mode: string, hasActiveTeammate: (slug: string) => boolean): ResolvedRole {
  if (binding !== null && binding.kind === 'training') {
    if (binding.purpose === 'create' || binding.tmSlug === '' || hasActiveTeammate(binding.tmSlug)) {
      return {kind: 'training', tmSlug: binding.tmSlug, purpose: binding.purpose}
    }
    return {kind: 'archived-training', tmSlug: binding.tmSlug}
  }
  return {kind: 'normal', mode: resolveEffectiveMode(mode, hasActiveTeammate)}
}

export function toolPolicyForRole(role: ResolvedRole, isSubagent = false): {deny: string[]; allowRun: boolean; allowDrafts: boolean} {
  if (isSubagent || role.kind === 'archived-training') {
    return {deny: [...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: false, allowDrafts: false}
  }
  switch (role.kind) {
    case 'training':
      return {deny: [...RUNTIME_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: false, allowDrafts: true}
    default: {
      if (role.mode === 'off') {
        return {deny: [...ALL_TM_TOOLS], allowRun: false, allowDrafts: false}
      }
      if (role.mode === 'auto') {
        return {deny: [...DRAFT_TOOLS, 'plugin_manager'], allowRun: true, allowDrafts: false}
      }
      return {deny: [...DRAFT_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager'], allowRun: true, allowDrafts: false}
    }
  }
}
