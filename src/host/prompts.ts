import {LIMITS} from '../shared/constants'
import type {DraftSummary, ResourceKind, ResourceMode, SessionBinding, TaskInvocation, TeammateSummary} from '../shared/types'
import type {ContextInput, SystemPromptSectionInput} from './dshTypes'
import type {ResolvedRole} from './role'

export const PRELOAD_EXTENSIONS: readonly string[] = ['.md', '.txt', '.json', '.yaml', '.yml', '.ts', '.js', '.py', '.sql']

export const COACH_SECTION: string = [
  'You are in TeamMate training mode (Coach).',
  'Propose every change to the teammate package only through the draft tools: teammate_draft_write, teammate_draft_delete, teammate_draft_list, teammate_draft_read.',
  'Never edit the live working tree, package files on disk, or the active version directly; only the user can publish draft changes by confirming in the UI.',
  'Explain semantic changes concisely in the user language, focusing on intent and behavior impact rather than raw line diffs.',
  'Respect partial selections: the user may accept only some change units, and never promise direct publish without explicit user UI confirmation.',
  'Read current draft target content with teammate_draft_read before modifying an existing unit, and use teammate_draft_list to check pending units and overlaps.',
].join('\n')

const AUTO_POLICY_SECTION: string = [
  'TeamMate auto mode is active: delegate suitable work to matching teammates.',
  'Choose a teammate whose summary and tags fit the task from the live roster, then delegate with teammate_run (pass teammate slug and a self-contained prompt).',
  'Talk to running teammates with send_message when follow-up or clarification is needed, and review the deliverable before replying.',
  'After reviewing a finished deliverable, call teammate_rate with a 1..10 score and brief evidence (use invocationId when provided).',
].join('\n')

const CREATE_INTERVIEW_SECTION: string = [
  'Guided creation interview:',
  '- No published member version is required yet; build the new teammate entirely in the draft workspace.',
  '- Interview the user step by step about purpose, responsibilities, working style, tone, boundaries, skills and resources; ask concise focused questions.',
  '- Propose a unique slug (lowercase kebab-case, not colliding with existing roster slugs), title, summary and tags, and confirm them with the user.',
  '- Write package files via teammate_draft_write: TEAMMATE.md (front matter and resume body), prompts/NN-slug.md blocks, context/*.md files, skills/<name>/SKILL.md, resources.yaml and permissions.yaml.',
  '- Never edit files on disk directly; when the user is satisfied, remind them to review and confirm the draft in the UI to publish version 0.1.0.',
].join('\n')

const TRAIN_GUIDE_SECTION: string = [
  'Training guidance:',
  '- Use teammate_draft_read to read current draft target content before proposing edits, and teammate_draft_list to inspect pending changes.',
  '- Apply user feedback through teammate_draft_write and teammate_draft_delete; keep each proposal focused so partial selections stay meaningful.',
  '- Never revert unrelated accepted versions or sibling draft edits, and leave version publishing to user UI confirmation.',
].join('\n')

export interface LiveContextArgs {
  role: ResolvedRole
  binding: SessionBinding | null
  teammates: readonly TeammateSummary[]
  selectedSummary?: TeammateSummary | null
  draft?: DraftSummary | null
  unratedSettled?: readonly TaskInvocation[]
}

export interface ResolvedResourceForChild {
  name: string
  kind: ResourceKind
  target: string
  usage: string
  mode: ResourceMode
  bundled?: boolean
}

export interface ResourceClassification {
  preloads: {name: string; content: string}[]
  catalogLines: string[]
  warnings: string[]
}

export interface ChildContextArgs {
  contextFiles: readonly {slug: string; text: string}[]
  preloads: readonly {name: string; content: string}[]
  onDemandCatalog: readonly string[]
  warnings: readonly string[]
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function sessionIdOf(asm?: {session?: {id: string}; agent?: unknown} | null): string | undefined {
  const root = recordOf(asm)
  const direct = root === null ? null : recordOf(root.session)
  if (direct !== null && typeof direct.id === 'string') return direct.id
  const agent = root === null ? null : recordOf(root.agent)
  const childSession = agent === null ? null : recordOf(agent.session)
  return childSession !== null && typeof childSession.id === 'string' ? childSession.id : undefined
}

function specificPolicySection(slug: string): string {
  return [
    `TeamMate specific mode is active: teammate "${slug}" is selected for this session.`,
    `Delegate matching tasks to "${slug}" with teammate_run (teammate must be "${slug}") instead of spawning generic subagents.`,
    'Collaborate with the running teammate via send_message, review its deliverable, and rate quality with teammate_rate (1..10 with brief evidence).',
  ].join('\n')
}

export function policyTextFor(role: ResolvedRole): string {
  switch (role.kind) {
    case 'training':
      return COACH_SECTION
    case 'archived-training':
      return `Archived training session for teammate "${role.tmSlug}": the teammate is archived or deleted. Draft editing and teammate delegation tools are disabled; answer read-only from existing context.`
    case 'normal':
      if (role.mode === 'off') return ''
      if (role.mode === 'auto') return AUTO_POLICY_SECTION
      return specificPolicySection(role.mode)
  }
}

export function policySectionInput(role: ResolvedRole): SystemPromptSectionInput {
  return {name: 'dsh-teammate:policy', order: 140, interpolate: false, text: policyTextFor(role)}
}

function rosterLine(m: TeammateSummary): string {
  const tags = m.tags.length === 0 ? 'none' : m.tags.join(', ')
  const avg = m.avg === null ? 'unrated' : `${m.avg}`
  return `- slug: ${m.slug} | title: ${oneLine(m.title)} | version: ${m.version} | tags: ${tags} | avg: ${avg} | summary: ${oneLine(m.summary)}`
}

export function buildRosterContext(teammates: readonly TeammateSummary[]): string {
  return teammates.map(rosterLine).join('\n')
}

function pushDraftContext(parts: string[], draft: DraftSummary | null | undefined): void {
  const d = draft ?? null
  if (d === null) {
    parts.push('Active draft: none yet. Propose the first changes with teammate_draft_write once the user agrees on edits.')
    return
  }
  const base = d.baseVersion ?? 'none'
  const breakdown = d.changeSummary.map(c => `${c.kind}: ${c.count}`).join(', ')
  const breakdownText = breakdown === '' ? 'no breakdown' : breakdown
  parts.push(`Active draft: "${oneLine(d.title)}" (id: ${d.id}, kind: ${d.kind}, base version: ${base}).`)
  parts.push(`Pending change units: ${d.itemCount} (${breakdownText}); lines +${d.added}/-${d.removed}; overlap units: ${d.overlapCount}.`)
  if (d.overlapCount > 0) {
    parts.push(`Overlap warning: ${d.overlapCount} draft unit(s) overlap with newer base edits; re-read current draft content with teammate_draft_read and never overwrite unrelated accepted changes.`)
  }
}

function unratedSection(unrated: readonly TaskInvocation[]): string {
  const lines = unrated.slice(-20).map(inv => {
    const child = inv.childAgentName ?? inv.childSessionId ?? inv.tmSlug
    const summary = oneLine(inv.taskSummary).slice(0, 120)
    return `- invocationId: ${inv.id} | child: ${child} | segment: ${inv.segment} | version: ${inv.tmVersion} | task: ${summary}`
  })
  return ['Unrated settled teammate segments:', ...lines, 'When you have reviewed a deliverable, rate it with teammate_rate using the exact invocationId and a 1..10 score with brief evidence.'].join(
    '\n',
  )
}

export function liveContextFor(args: LiveContextArgs): string {
  const role = args.role
  const parts: string[] = []
  if (role.kind === 'training') {
    const slug = role.tmSlug !== '' ? role.tmSlug : (args.draft?.tmSlug ?? args.binding?.tmSlug ?? '')
    const member = args.selectedSummary ?? args.teammates.find(m => m.slug === slug) ?? null
    const draftTitle = args.draft?.memberTitle ?? ''
    const fallbackName = draftTitle !== '' ? oneLine(draftTitle) : slug === '' ? 'new teammate' : slug
    const title = member !== null ? oneLine(member.title) : fallbackName
    const version = member !== null ? member.version : (args.draft?.currentVersion ?? args.draft?.baseVersion ?? 'none (unpublished)')
    const slugLabel = slug === '' ? 'slug TBD' : slug
    parts.push(`Training target: ${title} (slug: ${slugLabel}, active version: ${version}).`)
    pushDraftContext(parts, args.draft)
    parts.push(role.purpose === 'create' ? CREATE_INTERVIEW_SECTION : TRAIN_GUIDE_SECTION)
    return parts.join('\n\n')
  }
  if (role.kind === 'archived-training') {
    parts.push(`Archived training target: "${role.tmSlug}" is deleted or unavailable; session is read-only with draft tools disabled.`)
    return parts.join('\n\n')
  }
  if (role.mode === 'off') return ''
  if (role.mode === 'auto') {
    const roster = buildRosterContext(args.teammates)
    parts.push(roster === '' ? 'Teammate roster: no active teammates available for delegation.' : `Available teammates (delegate matching work via teammate_run):\n${roster}`)
  } else {
    const selected = args.selectedSummary ?? args.teammates.find(m => m.slug === role.mode) ?? null
    if (selected !== null) {
      parts.push(`Selected teammate card:\n${rosterLine(selected)}`)
    } else {
      parts.push(`Selected teammate "${role.mode}" is unavailable (not in active roster); do not delegate to an unknown slug.`)
    }
  }
  const unrated = args.unratedSettled ?? []
  if (unrated.length > 0) parts.push(unratedSection(unrated))
  return parts.join('\n\n')
}

export function liveContextInput(args: LiveContextArgs): ContextInput {
  return {name: 'dsh-teammate:live', order: 140, interpolate: false, text: liveContextFor(args)}
}

export function buildChildContext(args: ChildContextArgs): string {
  const sections: string[] = []
  if (args.contextFiles.length > 0) {
    const blocks = args.contextFiles.map(c => `### Context: ${oneLine(c.slug)}\n${c.text}`)
    sections.push(`## Teammate Context\n\n${blocks.join('\n\n')}`)
  }
  if (args.preloads.length > 0) {
    const blocks = args.preloads.map(p => `### Preloaded Resource: ${oneLine(p.name)}\n${p.content}`)
    sections.push(`## Preloaded Resources\n\n${blocks.join('\n\n')}`)
  }
  if (args.onDemandCatalog.length > 0) {
    sections.push(`## On-Demand Resources (use file tools or web_fetch only when needed)\n${args.onDemandCatalog.join('\n')}`)
  }
  if (args.warnings.length > 0) {
    const lines = args.warnings.map(w => `- ${oneLine(w)}`)
    sections.push(`## Resource Warnings\n${lines.join('\n')}`)
  }
  return sections.join('\n\n')
}

export function childContextInput(slug: string, args: ChildContextArgs): ContextInput {
  return {name: `teammate-context:${slug}`, order: 200, interpolate: false, text: buildChildContext(args)}
}

function extensionOf(target: string): string {
  const slash = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))
  const base = target.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return ''
  return base.slice(dot).toLowerCase()
}

function decodeUtf8(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes)
  } catch (err) {
    void err
    return null
  }
}

function onDemandAvailability(r: ResolvedResourceForChild, bytesByName: ReadonlyMap<string, Uint8Array | null>): string {
  if (r.kind === 'url') return 'available on demand'
  const entry = bytesByName.get(r.name)
  return entry === undefined || entry === null ? 'unavailable (missing file)' : 'available on demand'
}

function catalogLineFor(r: ResolvedResourceForChild, availability: string): string {
  switch (r.kind) {
    case 'file':
      return `- ${r.name} | kind: file | status: ${availability} | target: ${r.target} | usage: ${oneLine(r.usage)} | tool: read the file with the read tool when needed`
    case 'dir':
      return `- ${r.name} | kind: dir | status: ${availability} | target: ${r.target} | usage: ${oneLine(r.usage)} | tool: list and read files inside with file tools when needed`
    case 'url':
      return `- ${r.name} | kind: url | status: ${availability} | target: ${r.target} | usage: ${oneLine(r.usage)} | tool: fetch the URL with web_fetch when needed`
  }
}

export function classifyResources(resources: readonly ResolvedResourceForChild[], bytesByName: ReadonlyMap<string, Uint8Array | null>): ResourceClassification {
  const preloads: {name: string; content: string}[] = []
  const catalogLines: string[] = []
  const warnings: string[] = []
  let totalBytes = 0
  for (const r of resources) {
    if (r.mode !== 'preload') {
      catalogLines.push(catalogLineFor(r, onDemandAvailability(r, bytesByName)))
    } else if (r.kind !== 'file') {
      warnings.push(`Resource "${r.name}" cannot be preloaded because kind "${r.kind}" is not a file; downgraded to on-demand catalog.`)
      catalogLines.push(catalogLineFor(r, 'available on demand'))
    } else {
      const ext = extensionOf(r.target)
      const bytes = bytesByName.get(r.name) ?? null
      if (!PRELOAD_EXTENSIONS.includes(ext)) {
        const extLabel = ext === '' ? '(none)' : ext
        warnings.push(`Resource "${r.name}" preload downgraded: extension "${extLabel}" is not in the text preload allowlist.`)
        catalogLines.push(catalogLineFor(r, 'available on demand'))
      } else if (bytes === null) {
        warnings.push(`Resource "${r.name}" preload failed: target "${r.target}" is missing or unreadable; listed as unavailable on-demand entry.`)
        catalogLines.push(catalogLineFor(r, 'unavailable (missing file)'))
      } else if (bytes.byteLength > LIMITS.maxPreloadOneBytes) {
        warnings.push(`Resource "${r.name}" preload downgraded: ${bytes.byteLength} bytes exceeds the 32 KiB per-file cap (${LIMITS.maxPreloadOneBytes} bytes).`)
        catalogLines.push(catalogLineFor(r, 'available on demand'))
      } else {
        const content = decodeUtf8(bytes)
        if (content === null) {
          warnings.push(`Resource "${r.name}" preload downgraded: content looks binary or non-UTF-8 text; listed as on-demand.`)
          catalogLines.push(catalogLineFor(r, 'available on demand'))
        } else if (totalBytes + bytes.byteLength > LIMITS.maxPreloadTotalBytes) {
          warnings.push(`Resource "${r.name}" preload downgraded: cumulative 128 KiB preload budget (${LIMITS.maxPreloadTotalBytes} bytes) would be exceeded.`)
          catalogLines.push(catalogLineFor(r, 'available on demand'))
        } else {
          preloads.push({name: r.name, content})
          totalBytes += bytes.byteLength
        }
      }
    }
  }
  return {preloads, catalogLines, warnings}
}
