import type {TeamMateApi} from '../shared/api'
import type {SessionBindingDto} from '../shared/types'
import type {SelectionAction} from './selection'
import type {ConversationClientFace, SessionsClientFace, UiWorkspaceClientFace, WorkspacesClientFace} from './services'

export interface FlowDeps {
  sessions: SessionsClientFace
  uiWorkspace?: UiWorkspaceClientFace
  conversation?: ConversationClientFace
  workspaces?: WorkspacesClientFace
  api: Pick<TeamMateApi, 'setSessionMode' | 'registerSession'>
}

export type SessionCreateTarget = {workspaceId: string} | {cwd: string} | Record<string, never>

export function pickSessionCreateTarget(workspaces?: {items: Array<{workspaceId: string; path?: string}>}): SessionCreateTarget {
  const items = workspaces?.items ?? []
  const first = items.at(0)
  if (first !== undefined && first.workspaceId !== '') {
    return {workspaceId: first.workspaceId}
  }
  const withPath = items.find(item => item.path !== undefined && item.path !== '')
  if (withPath?.path !== undefined) {
    return {cwd: withPath.path}
  }
  return {}
}

function toCreateOpts(target: SessionCreateTarget): {workspaceId?: string; cwd?: string} {
  if ('workspaceId' in target && typeof target.workspaceId === 'string') return {workspaceId: target.workspaceId}
  if ('cwd' in target && typeof target.cwd === 'string') return {cwd: target.cwd}
  return {}
}

function resolveCreateTarget(deps: FlowDeps): {workspaceId?: string; cwd?: string} {
  const snapshot = deps.workspaces === undefined ? undefined : deps.workspaces.list.getSnapshot()
  return toCreateOpts(pickSessionCreateTarget(snapshot))
}

export async function startTrainingFlow(deps: FlowDeps, args: {tmSlug: string; title: string}): Promise<string> {
  const sessionId = await deps.sessions.create(resolveCreateTarget(deps))
  await deps.api.registerSession({sessionId, tmSlug: args.tmSlug, kind: 'training', purpose: 'train', title: args.title})
  return sessionId
}

export async function startGuidedCreateFlow(deps: FlowDeps, title: string): Promise<string> {
  const sessionId = await deps.sessions.create(resolveCreateTarget(deps))
  await deps.api.registerSession({sessionId, tmSlug: '', kind: 'training', purpose: 'create', title})
  return sessionId
}

export async function startChatFlow(deps: FlowDeps, args: {tmSlug: string; title: string; prefillText: string}): Promise<'ok' | 'no-prefill'> {
  const uiWorkspace = deps.uiWorkspace
  if (uiWorkspace === undefined) throw new Error('Chat workspace service unavailable')
  const sessionId = await deps.sessions.create(resolveCreateTarget(deps))
  await deps.api.setSessionMode({sessionId, mode: args.tmSlug === '' ? 'auto' : args.tmSlug})
  await deps.api.registerSession({sessionId, tmSlug: args.tmSlug, kind: 'chat', title: args.title})
  uiWorkspace.openSession(sessionId)
  const conversation = deps.conversation
  if (conversation === undefined) return 'no-prefill'
  try {
    const ref = deps.sessions.retain(sessionId, {source: 'controllerOperation'})
    try {
      const status = conversation.input.requestDraftInitialization(ref.binding, {prompt: args.prefillText, whenDraftExists: 'keep'})
      return status === 'blocked' ? 'no-prefill' : 'ok'
    } finally {
      ref.release()
    }
  } catch (err) {
    void err
    return 'no-prefill'
  }
}

export function openSessionByKind(
  store: {getSnapshot: () => {sessionBindings: readonly SessionBindingDto[]}; dispatchSelection: (action: SelectionAction) => void},
  uiWorkspace: UiWorkspaceClientFace | undefined,
  sessionId: string,
  fallbackMemberId: string,
): 'workbench' | 'native' {
  const binding = store.getSnapshot().sessionBindings.find(b => b.sessionId === sessionId)
  if (binding?.kind === 'training') {
    store.dispatchSelection({type: 'openSessionView', sessionId, memberId: binding.tmSlug !== '' ? binding.tmSlug : fallbackMemberId})
    return 'workbench'
  }
  if (uiWorkspace !== undefined) {
    uiWorkspace.openSession(sessionId)
    return 'native'
  }
  store.dispatchSelection({type: 'openSessionView', sessionId, memberId: binding?.tmSlug ?? fallbackMemberId})
  return 'workbench'
}
