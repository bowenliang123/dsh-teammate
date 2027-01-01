import {readFile, stat} from 'node:fs/promises'
import {isAbsolute, join, resolve} from 'node:path'
import {ALL_TM_TOOLS, NATIVE_SUBAGENT_TOOLS} from '../shared/constants'
import type {PermissionsSpec, ResourceEntry} from '../shared/types'
import type {ContextInput, SkillRegistrationLike, SkillsFace, SystemPromptFace, SystemPromptSectionInput, ToolsFace} from './dshTypes'
import {treeToTextRecord, type CapabilityTree} from './fsTree'
import {childRestrictDeny, makeChildToolGuard, permissionSectionText, permissionsActive} from './permGuard'
import {childContextInput, classifyResources, type ResolvedResourceForChild} from './prompts'
import {parseContextFileName, parsePermissionsYaml, parseResourcesYaml, parseSkillMd, parseTeammateMd, promptFileInfo} from './spec'

export const CHILD_MANAGEMENT_DENY: readonly string[] = [...ALL_TM_TOOLS, ...NATIVE_SUBAGENT_TOOLS, 'plugin_manager']

export interface ChildCtxLike {
  systemPrompt: SystemPromptFace
  tools: ToolsFace
  skills?: SkillsFace
}

export interface BuildChildPlanOptions {
  slug: string
  version: string
  versionTreeDir: string
  tree: CapabilityTree
  cwd?: string
  readExternalFile?: (path: string) => Promise<Uint8Array | null>
  existsExternal?: (path: string, kind: 'file' | 'dir') => Promise<boolean>
}

export interface ChildRegistrationPlan {
  sections: SystemPromptSectionInput[]
  contexts: ContextInput[]
  skills: SkillRegistrationLike[]
  restrictDeny: string[]
  permissionSpec: PermissionsSpec
  managementDeny: string[]
}

export interface ResolvedChildResources {
  resolved: ResolvedResourceForChild[]
  bytesByName: Map<string, Uint8Array | null>
}

function textAt(texts: Record<string, string>, rel: string): string {
  return Object.hasOwn(texts, rel) ? texts[rel] : ''
}

async function safeReadExternal(fn: (path: string) => Promise<Uint8Array | null>, target: string): Promise<Uint8Array | null> {
  try {
    return await fn(target)
  } catch (err) {
    void err
    return null
  }
}

export async function defaultReadExternalFile(path: string): Promise<Uint8Array | null> {
  try {
    const buf = await readFile(path)
    return new Uint8Array(buf)
  } catch (err) {
    void err
    return null
  }
}

export function makeCompositeDisposer(disposers: readonly (() => void)[]): () => void {
  const pending = [...disposers]
  let done = false
  return () => {
    if (done) return
    done = true
    for (const d of pending.splice(0)) {
      try {
        d()
      } catch (err) {
        void err
      }
    }
  }
}

export function extractPromptBlocks(texts: Record<string, string>): Array<{slug: string; order: number; text: string}> {
  const out: Array<{slug: string; order: number; text: string}> = []
  for (const rel of Object.keys(texts)) {
    if (!rel.startsWith('prompts/')) continue
    const info = promptFileInfo(rel)
    if (info === null) continue
    out.push({slug: info.slug, order: info.order, text: texts[rel]})
  }
  out.sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug))
  return out
}

export function extractContextFiles(texts: Record<string, string>): Array<{slug: string; text: string}> {
  const out: Array<{slug: string; text: string}> = []
  for (const rel of Object.keys(texts)) {
    if (!rel.startsWith('context/')) continue
    const slug = parseContextFileName(rel)
    if (slug === null) continue
    out.push({slug, text: texts[rel]})
  }
  out.sort((a, b) => a.slug.localeCompare(b.slug))
  return out
}

export function extractSkillRegistrations(texts: Record<string, string>, versionTreeDir: string): SkillRegistrationLike[] {
  const out: SkillRegistrationLike[] = []
  for (const rel of Object.keys(texts)) {
    const seg = rel.split('/')
    if (seg.length !== 3 || seg[0] !== 'skills' || seg[2] !== 'SKILL.md') continue
    const parsed = parseSkillMd(texts[rel], seg[1])
    const skillDir = join(versionTreeDir, 'skills', parsed.name)
    out.push({
      name: parsed.name,
      description: parsed.description,
      source: 'custom',
      content: parsed.body,
      path: join(skillDir, 'SKILL.md'),
      ...(parsed.whenToUse !== undefined ? {whenToUse: parsed.whenToUse} : {}),
      resourceBase: {kind: 'directory', path: skillDir},
      invocation: {...parsed.invocation},
    })
  }
  out.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

async function defaultExistsExternal(path: string, kind: 'file' | 'dir'): Promise<boolean> {
  try {
    const st = await stat(path)
    return kind === 'dir' ? st.isDirectory() : st.isFile()
  } catch {
    return false
  }
}

export async function resolveChildResources(
  entries: readonly ResourceEntry[],
  opts: {
    versionTreeDir: string
    cwd: string
    tree: CapabilityTree
    readExternalFile: (path: string) => Promise<Uint8Array | null>
    existsExternal?: (path: string, kind: 'file' | 'dir') => Promise<boolean>
  },
): Promise<ResolvedChildResources> {
  const existsExternal = opts.existsExternal ?? defaultExistsExternal
  const resolved: ResolvedResourceForChild[] = []
  const bytesByName = new Map<string, Uint8Array | null>()
  for (const r of entries) {
    let target = r.target
    if (r.kind !== 'url') {
      if (r.bundled) target = resolve(opts.versionTreeDir, r.target)
      else if (!isAbsolute(r.target)) target = resolve(opts.cwd, r.target)
    }
    resolved.push({name: r.name, kind: r.kind, target, usage: r.usage, mode: r.mode, bundled: r.bundled})
    if (r.kind === 'file') {
      if (r.bundled) {
        bytesByName.set(r.name, Object.hasOwn(opts.tree, r.target) ? opts.tree[r.target] : null)
      } else if (r.mode === 'preload') {
        bytesByName.set(r.name, await safeReadExternal(opts.readExternalFile, target))
      } else {
        bytesByName.set(r.name, (await existsExternal(target, 'file')) ? new Uint8Array(0) : null)
      }
    } else if (r.kind === 'dir') {
      if (r.bundled) {
        const prefix = r.target.endsWith('/') ? r.target : `${r.target}/`
        const present = Object.keys(opts.tree).some(k => k.startsWith(prefix))
        bytesByName.set(r.name, present ? new Uint8Array(0) : null)
      } else {
        bytesByName.set(r.name, (await existsExternal(target, 'dir')) ? new Uint8Array(0) : null)
      }
    }
  }
  return {resolved, bytesByName}
}

export async function buildChildRegistrationPlan(opts: BuildChildPlanOptions): Promise<ChildRegistrationPlan> {
  const texts = treeToTextRecord(opts.tree)
  const tm = parseTeammateMd(textAt(texts, 'TEAMMATE.md'))
  const sections: SystemPromptSectionInput[] = []
  const resume = tm.body.trim()
  if (resume !== '') {
    sections.push({name: `teammate:${opts.slug}:resume`, order: 20, interpolate: false, text: resume})
  }
  const blocks = extractPromptBlocks(texts)
  for (const [index, block] of blocks.entries()) {
    sections.push({name: `teammate:${opts.slug}:block:${block.slug}`, order: 30 + index, interpolate: false, text: block.text})
  }
  const rawPerm = textAt(texts, 'permissions.yaml')
  const perm = parsePermissionsYaml(rawPerm === '' ? null : rawPerm)
  if (permissionsActive(perm)) {
    sections.push({name: `teammate:${opts.slug}:permissions`, order: 210, interpolate: false, text: permissionSectionText(perm)})
  }
  const rawRes = textAt(texts, 'resources.yaml')
  const entries = parseResourcesYaml(rawRes === '' ? null : rawRes)
  const res = await resolveChildResources(entries, {
    versionTreeDir: opts.versionTreeDir,
    cwd: opts.cwd ?? process.cwd(),
    tree: opts.tree,
    readExternalFile: opts.readExternalFile ?? defaultReadExternalFile,
    ...(opts.existsExternal !== undefined ? {existsExternal: opts.existsExternal} : {}),
  })
  const cls = classifyResources(res.resolved, res.bytesByName)
  const context = childContextInput(opts.slug, {contextFiles: extractContextFiles(texts), preloads: cls.preloads, onDemandCatalog: cls.catalogLines, warnings: cls.warnings})
  return {
    sections,
    contexts: [context],
    skills: extractSkillRegistrations(texts, opts.versionTreeDir),
    restrictDeny: childRestrictDeny(perm, CHILD_MANAGEMENT_DENY),
    permissionSpec: perm,
    managementDeny: [...CHILD_MANAGEMENT_DENY],
  }
}

export function applyChildRegistrationPlan(ctx: ChildCtxLike, plan: ChildRegistrationPlan): () => void {
  const disposers: Array<() => void> = []
  for (const s of plan.sections) disposers.push(ctx.systemPrompt.section(s))
  for (const c of plan.contexts) disposers.push(ctx.systemPrompt.context(c))
  if (ctx.skills !== undefined) {
    for (const sk of plan.skills) disposers.push(ctx.skills.register(sk))
  }
  if (plan.restrictDeny.length > 0) disposers.push(ctx.tools.restrict({deny: plan.restrictDeny}))
  disposers.push(ctx.tools.guard(makeChildToolGuard(plan.permissionSpec, plan.managementDeny)))
  return makeCompositeDisposer(disposers)
}
