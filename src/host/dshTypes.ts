import type {SessionPromptPart} from '../shared/types'

export interface TokenUsageLike {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
}

export interface ContentBlockLike {
  type: string
  text?: string
}

export interface SessionEventLike {
  seq: number
  time: number
  type: string
  data?: unknown
  turn?: unknown
  step?: unknown
  reason?: unknown
  usage?: unknown
  message?: unknown
  name?: unknown
  arguments?: unknown
  error?: unknown
  id?: string
}

export interface AgentHeaderLike {
  cwd?: string
  origin?: string
}

export interface AgentSessionLike {
  id: string
  header?: AgentHeaderLike
  events?: readonly SessionEventLike[]
}

export interface AgentLike {
  id: string
  session: AgentSessionLike
  ctx: unknown
  status?: string
}

export interface ToolRunContextLike {
  agent?: AgentLike
  signal: AbortSignal
  callId?: string
  name?: string
}

export interface ToolGuardExecutionLike {
  name: string
  agent?: AgentLike
  signal?: AbortSignal
}

export interface ToolTextBlockLike {
  type: 'text'
  text: string
}

export interface ToolDefinitionLike {
  name: string
  description: string
  parameters: Record<string, unknown>
  output: {schema: Record<string, unknown>; render: (args: unknown, value: unknown) => Array<{type: 'text'; text: string}>}
  host?: string
  execute: (args: unknown, exec: ToolRunContextLike) => Promise<string>
}

export interface SystemPromptAssembleLike {
  session?: {id: string}
  agent?: unknown
}

export interface SystemPromptSectionInput {
  name: string
  order: number
  text: string | ((asm?: SystemPromptAssembleLike) => string)
  interpolate?: boolean
}

export type ContextInput = SystemPromptSectionInput

export interface SystemPromptFace {
  section(input: SystemPromptSectionInput): () => void
  context(input: ContextInput): () => void
}

export interface ToolRestrictionLike {
  allow?: string[]
  deny?: string[]
}

export interface ToolsFace {
  register(tool: ToolDefinitionLike): () => void
  restrict(filter: ToolRestrictionLike): () => void
  guard(guard: (exec: ToolGuardExecutionLike) => string | undefined): () => void
  getAll?(): readonly {name: string}[]
  getRegistration?(name: string): {name: string} | undefined
}

export interface SkillRegistrationLike {
  name: string
  description: string
  content: string
  source: string
  path?: string
  whenToUse?: string
  resourceBase?: {kind: 'directory'; path: string}
  invocation?: {modelInvocable?: boolean; userInvocable?: boolean}
}

export interface SkillsFace {
  register(skill: SkillRegistrationLike): () => void
}

export interface StartActivationOptionsLike {
  model?: string
  reasoningEffort?: string
  provider?: string
  maxTokens?: number
}

export interface StartActivationInput {
  provider: string
  parent: AgentLike
  label?: string
  name?: string
  childId?: string
  prompt: SessionPromptPart[]
  agentOptions?: StartActivationOptionsLike
  signal: AbortSignal
  delivery?: string
}

export interface SubagentResultLike {
  stopReason?: string
}

export interface SubagentActivationLike {
  childId: string
  name: string
  messageId?: string
  result: Promise<SubagentResultLike>
  dispose?: () => Promise<void>
}

export interface SubagentsFace {
  startActivation(spec: StartActivationInput): Promise<SubagentActivationLike>
  resolveName?(name: string): string | undefined
}

export interface SessionQueryFace {
  readSession(sessionId: string): Promise<{events: SessionEventLike[]}>
}

export interface SessionsHostFace {
  get(sessionId: string): AgentSessionLike | undefined
}

export interface AgentsFace {
  get(sessionId: string): AgentLike | undefined
}
