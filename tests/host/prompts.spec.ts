import {describe, expect, test} from 'vitest'
import {
  COACH_SECTION,
  PRELOAD_EXTENSIONS,
  buildChildContext,
  buildRosterContext,
  childContextInput,
  classifyResources,
  type ChildContextArgs,
  type LiveContextArgs,
  liveContextFor,
  liveContextInput,
  policySectionInput,
  policyTextFor,
  type ResolvedResourceForChild,
  sessionIdOf,
} from '../../src/host/prompts'
import type {ResolvedRole} from '../../src/host/role'
import {LIMITS} from '../../src/shared/constants'
import type {DraftSummary, SessionBinding, TaskInvocation, TeammateSummary} from '../../src/shared/types'

function makeSummary(overrides: Partial<TeammateSummary> = {}): TeammateSummary {
  return {
    slug: 'researcher',
    title: 'Researcher',
    summary: 'Finds facts and cites sources',
    hue: 'mist',
    version: '1.2.0',
    tags: ['research', 'web'],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: 8.5,
    ratedCount: 4,
    taskCount: 6,
    updatedAt: 1700000000000,
    ...overrides,
  }
}

function makeBinding(overrides: Partial<SessionBinding> = {}): SessionBinding {
  return {
    sessionId: 'sess-1',
    tmSlug: 'researcher',
    kind: 'training',
    purpose: 'train',
    title: 'Training session',
    activeDraftId: 'draft-1',
    acceptedVersions: [],
    createdAt: 1000,
    lastActivityAt: 2000,
    ...overrides,
  }
}

function makeDraft(overrides: Partial<DraftSummary> = {}): DraftSummary {
  return {
    id: 'draft-1',
    kind: 'train',
    tmSlug: 'researcher',
    memberTitle: 'Researcher',
    memberHue: 'mist',
    title: 'Improve citation rules',
    baseVersion: '1.2.0',
    currentVersion: null,
    sourceSessionId: 'sess-1',
    sourceSessionTitle: 'Training session',
    updatedAt: 3000,
    changeSummary: [
      {kind: 'prompt', count: 2},
      {kind: 'context', count: 1},
    ],
    itemCount: 3,
    added: 12,
    removed: 4,
    overlapCount: 0,
    ...overrides,
  }
}

function makeInvocation(overrides: Partial<TaskInvocation> = {}): TaskInvocation {
  return {
    id: 'inv-1',
    tmSlug: 'researcher',
    tmVersion: '1.2.0',
    rootSessionId: 'root-1',
    childSessionId: 'child-1',
    childAgentName: 'agent-1',
    segment: 1,
    startEventIndex: 0,
    endEventIndex: 10,
    taskSummary: 'Investigate topic',
    startedAt: 100,
    endedAt: 200,
    status: 'completed',
    metrics: null,
    agentScore: null,
    agentComment: null,
    userScore: null,
    userComment: null,
    updatedAt: 200,
    ...overrides,
  }
}

function makeResource(overrides: Partial<ResolvedResourceForChild> = {}): ResolvedResourceForChild {
  return {name: 'notes', kind: 'file', target: 'resources/notes.md', usage: 'Reference notes for the task', mode: 'preload', ...overrides}
}

const textEncoder = new TextEncoder()

describe('sessionIdOf', () => {
  test('reads direct session id before agent session id', () => {
    expect(sessionIdOf({session: {id: 'direct-1'}, agent: {session: {id: 'agent-sess'}}})).toBe('direct-1')
    expect(sessionIdOf({session: {id: 'only-direct'}})).toBe('only-direct')
  })

  test('falls back to agent.session.id and handles missing or malformed shapes', () => {
    expect(sessionIdOf({agent: {session: {id: 'agent-sess'}}})).toBe('agent-sess')
    expect(sessionIdOf({session: {id: 'direct-2'}, agent: {session: {id: 'agent-sess-2'}}})).toBe('direct-2')
    const badDirect = {session: {} as {id: string}, agent: {session: {id: 'fallback-sess'}}}
    expect(sessionIdOf(badDirect)).toBe('fallback-sess')
    expect(sessionIdOf({agent: {session: {id: 123 as unknown as string}}})).toBeUndefined()
    expect(sessionIdOf({agent: {session: 'not-an-object'}})).toBeUndefined()
    expect(sessionIdOf({agent: 'not-an-object'})).toBeUndefined()
    expect(sessionIdOf({})).toBeUndefined()
    expect(sessionIdOf(null)).toBeUndefined()
    expect(sessionIdOf(undefined)).toBeUndefined()
  })
})

describe('policyTextFor and policySectionInput', () => {
  test('training role returns COACH_SECTION with draft tool names and safety rules', () => {
    const trainRole: ResolvedRole = {kind: 'training', tmSlug: 'researcher', purpose: 'train'}
    const createRole: ResolvedRole = {kind: 'training', tmSlug: '', purpose: 'create'}
    expect(policyTextFor(trainRole)).toBe(COACH_SECTION)
    expect(policyTextFor(createRole)).toBe(COACH_SECTION)
    for (const tool of ['teammate_draft_write', 'teammate_draft_delete', 'teammate_draft_list', 'teammate_draft_read']) {
      expect(COACH_SECTION).toContain(tool)
    }
    expect(COACH_SECTION.toLowerCase()).toContain('never')
    expect(COACH_SECTION.toLowerCase()).toContain('partial')
    expect(COACH_SECTION.toLowerCase()).toContain('confirmation')
  })

  test('archived-training returns short archival note naming the slug', () => {
    const text = policyTextFor({kind: 'archived-training', tmSlug: 'gone-tm'})
    expect(text.length).toBeGreaterThan(0)
    expect(text).toContain('gone-tm')
    expect(text.toLowerCase()).toContain('archived')
  })

  test('off returns empty string', () => {
    expect(policyTextFor({kind: 'normal', mode: 'off'})).toBe('')
  })

  test('auto policy names delegation, messaging and rating tools', () => {
    const text = policyTextFor({kind: 'normal', mode: 'auto'})
    expect(text).toContain('teammate_run')
    expect(text).toContain('send_message')
    expect(text).toContain('teammate_rate')
    expect(text).toContain('1..10')
  })

  test('specific policy names pinned slug and delegation tools without native subagent', () => {
    const text = policyTextFor({kind: 'normal', mode: 'researcher'})
    expect(text).toContain('researcher')
    expect(text).toContain('teammate_run')
    expect(text).toContain('send_message')
    expect(text).toContain('teammate_rate')
    expect(text).not.toBe(policyTextFor({kind: 'normal', mode: 'auto'}))
  })

  test('policySectionInput builds non-interpolating section input at order 140', () => {
    const role: ResolvedRole = {kind: 'normal', mode: 'off'}
    const input = policySectionInput(role)
    expect(input).toEqual({name: 'dsh-teammate:policy', order: 140, interpolate: false, text: ''})
    const autoInput = policySectionInput({kind: 'normal', mode: 'auto'})
    expect(autoInput.text).toBe(policyTextFor({kind: 'normal', mode: 'auto'}))
  })
})

describe('buildRosterContext', () => {
  test('returns empty string for empty roster', () => {
    expect(buildRosterContext([])).toBe('')
  })

  test('formats one compact line per member with slug, title, summary, tags, version, avg or unrated', () => {
    const roster = buildRosterContext([
      makeSummary({slug: 'alpha', title: 'Alpha', summary: 'First\nline summary', tags: ['a', 'b'], version: '0.1.0', avg: 9.2}),
      makeSummary({slug: 'beta', title: 'Beta', summary: 'Second summary', tags: [], version: '0.2.0', avg: null}),
    ])
    const lines = roster.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('alpha')
    expect(lines[0]).toContain('Alpha')
    expect(lines[0]).toContain('First line summary')
    expect(lines[0]).toContain('a, b')
    expect(lines[0]).toContain('0.1.0')
    expect(lines[0]).toContain('9.2')
    expect(lines[1]).toContain('beta')
    expect(lines[1]).toContain('unrated')
    expect(lines[1]).toContain('0.2.0')
  })
})

describe('liveContextFor', () => {
  const baseArgs: LiveContextArgs = {role: {kind: 'normal', mode: 'off'}, binding: null, teammates: [makeSummary()]}

  test('off returns empty string even with unrated settled segments', () => {
    const text = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'off'}, unratedSettled: [makeInvocation()]})
    expect(text).toBe('')
  })

  test('auto uses roster and prepends a delegation heading', () => {
    const text = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'auto'}, teammates: [makeSummary({slug: 'one'}), makeSummary({slug: 'two', avg: null})]})
    expect(text).toContain('teammate_run')
    expect(text).toContain('one')
    expect(text).toContain('two')
    expect(text).toContain('unrated')
    expect(text).not.toContain('Unrated settled teammate segments:')
  })

  test('auto with empty roster explains no teammates available and still appends unrated block when present', () => {
    const text = liveContextFor({
      ...baseArgs,
      role: {kind: 'normal', mode: 'auto'},
      teammates: [],
      unratedSettled: [makeInvocation({id: 'inv-empty-roster', childAgentName: null, childSessionId: 'child-sess-9'})],
    })
    expect(text.toLowerCase()).toContain('no active teammates')
    expect(text).toContain('Unrated settled teammate segments:')
    expect(text).toContain('inv-empty-roster')
    expect(text).toContain('child-sess-9')
  })

  test('specific uses selectedSummary when given and falls back to teammates lookup or fallback text', () => {
    const fromSelected = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'writer'}, selectedSummary: makeSummary({slug: 'writer', title: 'Writer Pro', avg: null})})
    expect(fromSelected).toContain('writer')
    expect(fromSelected).toContain('Writer Pro')
    expect(fromSelected).toContain('unrated')

    const fromList = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'writer'}, selectedSummary: null, teammates: [makeSummary({slug: 'writer', title: 'List Writer'})]})
    expect(fromList).toContain('List Writer')

    const fallback = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'missing-slug'}, selectedSummary: null, teammates: [makeSummary({slug: 'other'})]})
    expect(fallback).toContain('missing-slug')
    expect(fallback.toLowerCase()).toContain('unavailable')
  })

  test('normal unrated block lists invocationId, child name, segment, version and short task, capped at 20', () => {
    const items: TaskInvocation[] = []
    for (let i = 1; i <= 25; i += 1) {
      items.push(makeInvocation({id: `inv-${i}`, segment: i, taskSummary: `Task ${i}\nwith newline`}))
    }
    const text = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'auto'}, unratedSettled: items})
    expect(text).toContain('Unrated settled teammate segments:')
    expect(text).not.toContain('invocationId: inv-5 |')
    expect(text).toContain('invocationId: inv-6 |')
    expect(text).toContain('invocationId: inv-25 |')
    expect(text).toContain('segment: 25')
    expect(text).toContain('agent-1')
    expect(text).toContain('1.2.0')
    expect(text).toContain('Task 25 with newline')
    expect(text).toContain('teammate_rate')
  })

  test('unrated line falls back from childAgentName to childSessionId to tmSlug and truncates long task summaries', () => {
    const noName = makeInvocation({id: 'inv-noname', childAgentName: null, childSessionId: 'child-id-7'})
    const noChild = makeInvocation({id: 'inv-nochild', childAgentName: null, childSessionId: null, tmSlug: 'slug-fallback'})
    const longTask = makeInvocation({id: 'inv-long', taskSummary: 'x'.repeat(300)})
    const text = liveContextFor({...baseArgs, role: {kind: 'normal', mode: 'researcher'}, unratedSettled: [noName, noChild, longTask]})
    expect(text).toContain('child: child-id-7')
    expect(text).toContain('child: slug-fallback')
    expect(text).toContain(`task: ${'x'.repeat(120)}`)
    expect(text).not.toContain('x'.repeat(121))
  })

  test('training train purpose summarizes target, draft stats, change summary and overlaps', () => {
    const text = liveContextFor({
      role: {kind: 'training', tmSlug: 'researcher', purpose: 'train'},
      binding: makeBinding(),
      teammates: [makeSummary({slug: 'researcher', version: '2.3.4'})],
      draft: makeDraft({overlapCount: 2, changeSummary: [{kind: 'skill', count: 1}], baseVersion: null}),
    })
    expect(text).toContain('researcher')
    expect(text).toContain('Researcher')
    expect(text).toContain('2.3.4')
    expect(text).toContain('Improve citation rules')
    expect(text).toContain('draft-1')
    expect(text).toContain('overlap units: 2')
    expect(text).toContain('skill: 1')
    expect(text.toLowerCase()).toContain('overlap')
    expect(text).toContain('teammate_draft_read')
    expect(text).not.toContain('Guided creation interview:')
  })

  test('training without draft or member falls back cleanly and notes no active draft yet', () => {
    const text = liveContextFor({role: {kind: 'training', tmSlug: 'ghost', purpose: 'train'}, binding: null, teammates: [], draft: null})
    expect(text).toContain('ghost')
    expect(text).toContain('none yet')
    const emptyBreakdown = liveContextFor({role: {kind: 'training', tmSlug: 'researcher', purpose: 'train'}, binding: null, teammates: [], draft: makeDraft({changeSummary: [], overlapCount: 0})})
    expect(emptyBreakdown).toContain('no breakdown')
    expect(emptyBreakdown).not.toContain('Overlap warning:')
  })

  test('training create purpose adds guided interview without requiring member version, even with empty slug and null draft', () => {
    const text = liveContextFor({role: {kind: 'training', tmSlug: '', purpose: 'create'}, binding: makeBinding({tmSlug: '', purpose: 'create'}), teammates: [], draft: null})
    expect(text).toContain('Guided creation interview:')
    expect(text).toContain('teammate_draft_write')
    expect(text).toContain('TEAMMATE.md')
    expect(text.toLowerCase()).toContain('unique slug')
    expect(text).not.toContain('undefined')
  })

  test('training create purpose uses draft slug and memberTitle when slug and member missing', () => {
    const text = liveContextFor({
      role: {kind: 'training', tmSlug: '', purpose: 'create'},
      binding: null,
      teammates: [],
      draft: makeDraft({kind: 'create', tmSlug: 'brand-new', memberTitle: 'Brand New TM', baseVersion: null, currentVersion: null}),
    })
    expect(text).toContain('brand-new')
    expect(text).toContain('Brand New TM')
    expect(text).toContain('Guided creation interview:')
  })

  test('training falls back to slug when draft memberTitle is empty and draft may be omitted', () => {
    const text = liveContextFor({role: {kind: 'training', tmSlug: 'slug-only', purpose: 'train'}, binding: null, teammates: [], draft: makeDraft({memberTitle: '', baseVersion: null})})
    expect(text).toContain('slug-only')
    const omitted = liveContextFor({role: {kind: 'training', tmSlug: 'omit-draft', purpose: 'train'}, binding: null, teammates: []})
    expect(omitted).toContain('omit-draft')
    expect(omitted).toContain('none yet')
  })

  test('archived-training live context notes archived state without draft instructions', () => {
    const text = liveContextFor({role: {kind: 'archived-training', tmSlug: 'archived-tm'}, binding: makeBinding({tmSlug: 'archived-tm'}), teammates: []})
    expect(text).toContain('archived-tm')
    expect(text.toLowerCase()).toContain('archived')
  })

  test('prompt text with template placeholders is never interpolated or executed', () => {
    const tricky = '{{user.name}} ${alert(1)} {{construct}}'
    const text = liveContextFor({role: {kind: 'normal', mode: 'auto'}, binding: null, teammates: [makeSummary({summary: tricky, title: tricky})]})
    expect(text).toContain(tricky)
  })

  test('liveContextInput returns non-interpolated context input at order 140', () => {
    const args: LiveContextArgs = {...baseArgs, role: {kind: 'normal', mode: 'auto'}}
    const input = liveContextInput(args)
    expect(input.name).toBe('dsh-teammate:live')
    expect(input.order).toBe(140)
    expect(input.interpolate).toBe(false)
    expect(input.text).toBe(liveContextFor(args))
  })
})

describe('buildChildContext and childContextInput', () => {
  const fullArgs: ChildContextArgs = {
    contextFiles: [
      {slug: 'tone', text: 'Speak warmly.'},
      {slug: 'rules', text: 'Cite sources.'},
    ],
    preloads: [{name: 'style-guide', content: 'Use short sentences.'}],
    onDemandCatalog: ['- docs | kind: file | target: /tmp/docs.md'],
    warnings: ['Resource "big" downgraded'],
  }

  test('all 16 combinations of section presence render only non-empty headings', () => {
    const headings = ['## Teammate Context', '## Preloaded Resources', '## On-Demand Resources', '## Resource Warnings']
    for (let mask = 0; mask < 16; mask += 1) {
      const flags = [Boolean(mask & 1), Boolean(mask & 2), Boolean(mask & 4), Boolean(mask & 8)]
      const args: ChildContextArgs = {
        contextFiles: flags[0] ? fullArgs.contextFiles : [],
        preloads: flags[1] ? fullArgs.preloads : [],
        onDemandCatalog: flags[2] ? fullArgs.onDemandCatalog : [],
        warnings: flags[3] ? fullArgs.warnings : [],
      }
      const out = buildChildContext(args)
      headings.forEach((heading, idx) => {
        if (flags[idx]) {
          expect(out).toContain(heading)
        } else {
          expect(out).not.toContain(heading)
        }
      })
      if (mask === 0) expect(out).toBe('')
      if (flags[0]) {
        expect(out).toContain('tone')
        expect(out).toContain('Speak warmly.')
        expect(out).toContain('Cite sources.')
      }
      if (flags[1]) expect(out).toContain('Use short sentences.')
      if (flags[2]) expect(out).toContain('/tmp/docs.md')
      if (flags[3]) expect(out).toContain('downgraded')
    }
  })

  test('childContextInput returns constant non-interpolating context at order 200', () => {
    const input = childContextInput('researcher', fullArgs)
    expect(input.name).toBe('teammate-context:researcher')
    expect(input.order).toBe(200)
    expect(input.interpolate).toBe(false)
    expect(input.text).toBe(buildChildContext(fullArgs))
  })
})

describe('classifyResources', () => {
  test('allowlist exposes the spec text extensions', () => {
    expect([...PRELOAD_EXTENSIONS]).toEqual(['.md', '.txt', '.json', '.yaml', '.yml', '.ts', '.js', '.py', '.sql'])
  })

  test('on-demand resources never preload and produce catalog lines with kind-specific tool guidance', () => {
    const resources: ResolvedResourceForChild[] = [
      makeResource({name: 'od-file', mode: 'on-demand', target: '/data/file.md'}),
      makeResource({name: 'od-dir', mode: 'on-demand', kind: 'dir', target: '/data/dir'}),
      makeResource({name: 'od-url', mode: 'on-demand', kind: 'url', target: 'https://example.com/spec'}),
      makeResource({name: 'od-missing', mode: 'on-demand', target: '/data/missing.md'}),
    ]
    const bytes = new Map<string, Uint8Array | null>([
      ['od-file', textEncoder.encode('should not be preloaded')],
      ['od-missing', null],
    ])
    const out = classifyResources(resources, bytes)
    expect(out.preloads).toEqual([])
    expect(out.warnings).toEqual([])
    expect(out.catalogLines).toHaveLength(4)
    expect(out.catalogLines[0]).toContain('od-file')
    expect(out.catalogLines[0]).toContain('/data/file.md')
    expect(out.catalogLines[0]).toContain('Reference notes')
    expect(out.catalogLines[0]).toContain('read')
    expect(out.catalogLines[0]).not.toContain('unavailable')
    expect(out.catalogLines[1]).toContain('kind: dir')
    expect(out.catalogLines[1]).toContain('file tools')
    expect(out.catalogLines[2]).toContain('kind: url')
    expect(out.catalogLines[2]).toContain('web_fetch')
    expect(out.catalogLines[3]).toContain('unavailable')
  })

  test('small text preload files decode as UTF-8 and count toward cumulative total', () => {
    const resources = [makeResource({name: 'a', target: 'dir.v1/notes.MD'}), makeResource({name: 'b', target: 'data.json'})]
    const bytes = new Map<string, Uint8Array | null>([
      ['a', textEncoder.encode('# Hello\n')],
      ['b', textEncoder.encode('{"ok":true}')],
    ])
    const out = classifyResources(resources, bytes)
    expect(out.preloads).toEqual([
      {name: 'a', content: '# Hello\n'},
      {name: 'b', content: '{"ok":true}'},
    ])
    expect(out.catalogLines).toEqual([])
    expect(out.warnings).toEqual([])
  })

  test('preload on dir and url always downgrades to catalog with non-file warning', () => {
    const out = classifyResources([makeResource({name: 'dir-res', kind: 'dir', target: 'resources/assets'}), makeResource({name: 'url-res', kind: 'url', target: 'https://example.com'})], new Map())
    expect(out.preloads).toEqual([])
    expect(out.catalogLines).toHaveLength(2)
    expect(out.warnings).toHaveLength(2)
    expect(out.warnings[0]).toContain('dir-res')
    expect(out.warnings[0]).toContain('dir')
    expect(out.warnings[1]).toContain('url-res')
    expect(out.warnings[1]).toContain('url')
  })

  test('unsupported or missing extension downgrades with warning and stays in catalog', () => {
    const out = classifyResources(
      [makeResource({name: 'img', target: 'resources/pic.png'}), makeResource({name: 'noext', target: 'Makefile'}), makeResource({name: 'dotfile', target: '.env'})],
      new Map([['img', textEncoder.encode('fake')]]),
    )
    expect(out.preloads).toEqual([])
    expect(out.catalogLines).toHaveLength(3)
    expect(out.warnings).toHaveLength(3)
    expect(out.warnings[0]).toContain('img')
    expect(out.warnings[0]).toContain('.png')
    expect(out.warnings[1]).toContain('(none)')
  })

  test('missing null bytes or absent map entry downgrades with missing warning and unavailable catalog line', () => {
    const out = classifyResources(
      [makeResource({name: 'null-file', target: 'resources/missing.md'}), makeResource({name: 'absent-file', target: 'resources/absent.txt'})],
      new Map<string, Uint8Array | null>([['null-file', null]]),
    )
    expect(out.preloads).toEqual([])
    expect(out.catalogLines).toHaveLength(2)
    expect(out.catalogLines[0]).toContain('unavailable')
    expect(out.catalogLines[1]).toContain('unavailable')
    expect(out.warnings).toHaveLength(2)
    expect(out.warnings[0]).toContain('null-file')
    expect(out.warnings[1]).toContain('absent-file')
  })

  test('file exceeding 32 KiB single-entry cap downgrades with explicit size warning', () => {
    const exact = new Uint8Array(LIMITS.maxPreloadOneBytes).fill(0x61)
    const over = new Uint8Array(LIMITS.maxPreloadOneBytes + 1).fill(0x61)
    const out = classifyResources(
      [makeResource({name: 'exact-32k', target: 'exact.md'}), makeResource({name: 'over-32k', target: 'over.md'})],
      new Map([
        ['exact-32k', exact],
        ['over-32k', over],
      ]),
    )
    expect(out.preloads.map(p => p.name)).toEqual(['exact-32k'])
    expect(out.preloads[0].content).toHaveLength(LIMITS.maxPreloadOneBytes)
    expect(out.catalogLines).toHaveLength(1)
    expect(out.catalogLines[0]).toContain('over-32k')
    expect(out.warnings).toHaveLength(1)
    expect(out.warnings[0]).toContain('32 KiB')
  })

  test('cumulative 128 KiB budget downgrades later entries while exact boundary fits', () => {
    const chunk = new Uint8Array(LIMITS.maxPreloadOneBytes).fill(0x62)
    const resources = [1, 2, 3, 4, 5].map(i => makeResource({name: `c${i}`, target: `c${i}.txt`}))
    const bytes = new Map<string, Uint8Array | null>(resources.map(r => [r.name, chunk]))
    const out = classifyResources(resources, bytes)
    expect(out.preloads.map(p => p.name)).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(out.catalogLines).toHaveLength(1)
    expect(out.catalogLines[0]).toContain('c5')
    expect(out.warnings).toHaveLength(1)
    expect(out.warnings[0]).toContain('128 KiB')
  })

  test('binary files containing NUL byte or invalid UTF-8 bytes [0xff, 0xfe] downgrade with binary warning', () => {
    const out = classifyResources(
      [makeResource({name: 'nul-bin', target: 'nul.txt'}), makeResource({name: 'utf16-bom', target: 'bom.txt'}), makeResource({name: 'plain-text', target: 'ok.txt'})],
      new Map<string, Uint8Array | null>([
        ['nul-bin', Uint8Array.from([0x68, 0x69, 0x00, 0x21])],
        ['utf16-bom', Uint8Array.from([0xff, 0xfe])],
        ['plain-text', textEncoder.encode('plain text ok')],
      ]),
    )
    expect(out.preloads).toEqual([{name: 'plain-text', content: 'plain text ok'}])
    expect(out.catalogLines).toHaveLength(2)
    expect(out.warnings).toHaveLength(2)
    expect(out.warnings[0]).toContain('nul-bin')
    expect(out.warnings[0].toLowerCase()).toContain('binary')
    expect(out.warnings[1]).toContain('utf16-bom')
    expect(out.warnings[1].toLowerCase()).toContain('binary')
  })

  test('zero-byte text file preloads with empty content', () => {
    const out = classifyResources([makeResource({name: 'empty-file', target: 'empty.txt'})], new Map([['empty-file', new Uint8Array(0)]]))
    expect(out.preloads).toEqual([{name: 'empty-file', content: ''}])
    expect(out.warnings).toEqual([])
  })

  test('empty resource list returns empty arrays', () => {
    expect(classifyResources([], new Map())).toEqual({preloads: [], catalogLines: [], warnings: []})
  })

  test('classifyResources output feeds buildChildContext cleanly', () => {
    const c = classifyResources(
      [
        makeResource({name: 'good', target: 'good.md'}),
        makeResource({name: 'missing', target: 'missing.md'}),
        makeResource({name: 'web', kind: 'url', mode: 'on-demand', target: 'https://example.com'}),
      ],
      new Map<string, Uint8Array | null>([
        ['good', textEncoder.encode('body text')],
        ['missing', null],
      ]),
    )
    const ctx = buildChildContext({contextFiles: [], preloads: c.preloads, onDemandCatalog: c.catalogLines, warnings: c.warnings})
    expect(ctx).toContain('body text')
    expect(ctx).toContain('web_fetch')
    expect(ctx).toContain('missing')
    expect(ctx).toContain('## Resource Warnings')
  })
})
