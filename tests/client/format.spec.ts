import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {
  buildSparkline,
  computePopoverPosition,
  filterChangesByKind,
  filterRoster,
  formatRelativeTime,
  makePackageImageResolver,
  memberDraftCounts,
  mergeMemberSessions,
  nextFocusAfterAccept,
  nextTabKey,
  pickFocusedDraft,
  scoreTier,
  selectedKeysFor,
  showThinkingIndicator,
  visibleDiffRows,
} from '../../src/client/format'
import {CLIENT_ROUTES} from '../../src/shared/constants'
import type {ChangeItemDto, ChangeKind, DiffRow, DraftSummary, SessionBindingDto, TeammateSummary} from '../../src/shared/types'

const RECT = {top: 100, bottom: 140, left: 50, right: 150, width: 100, height: 40}

function makeMember(overrides: Partial<TeammateSummary>): TeammateSummary {
  return {
    slug: 'alpha',
    title: 'Alpha',
    summary: 'Summary',
    hue: 'mist',
    version: '1.0.0',
    tags: [],
    model: null,
    reasoningEffort: null,
    openDraftCount: 0,
    openDraftItemCount: 0,
    hasCustomAvatar: false,
    hasLocalResources: false,
    avg: null,
    ratedCount: 0,
    taskCount: 0,
    updatedAt: 1000,
    ...overrides,
  }
}

function baseChange(changeKey: string) {
  return {changeKey, op: 'modify' as const, title: changeKey, subPath: null, stats: {added: 1, removed: 1}, overlap: false, baseText: null, currentText: null, lines: []}
}

const ALL_CHANGE_ITEMS: ChangeItemDto[] = [
  {...baseChange('c-prompt'), kind: 'prompt', blockSlug: 'p1', order: 1},
  {...baseChange('c-context'), kind: 'context', blockSlug: 'ctx1', order: 2},
  {...baseChange('c-skill'), kind: 'skill', descLines: [], attachedAdded: [], attachedRemoved: []},
  {...baseChange('c-resource'), kind: 'resource', rows: [], resKind: 'file', bundled: false},
  {...baseChange('c-permission'), kind: 'permission', tool: 'read_file', fromText: 'allow', toText: 'deny', toAllowed: false},
  {
    ...baseChange('c-profile-field'),
    kind: 'profile',
    part: 'field',
    field: {label: 'Name', fieldType: 'text', textOld: 'a', textNew: 'b', tagsAdded: [], tagsRemoved: [], selectOld: '', selectNew: ''},
  },
  {...baseChange('c-profile-body'), kind: 'profile', part: 'body'},
  {...baseChange('c-profile-avatar'), kind: 'profile', part: 'avatar', oldSvg: null, newSvg: '<svg/>'},
]

function makeDraft(id: string, tmSlug: string, memberTitle: string, memberHue: DraftSummary['memberHue'] = 'mist'): DraftSummary {
  return {
    id,
    kind: 'train',
    tmSlug,
    memberTitle,
    memberHue,
    title: `Draft ${id}`,
    baseVersion: null,
    currentVersion: null,
    sourceSessionId: null,
    sourceSessionTitle: null,
    updatedAt: 100,
    changeSummary: [],
    itemCount: 0,
    added: 0,
    removed: 0,
    overlapCount: 0,
  }
}

function makeBinding(sessionId: string, tmSlug: string, title: string, lastActivityAt: number): SessionBindingDto {
  return {sessionId, tmSlug, kind: 'training', purpose: 'train', title, activeDraftId: null, acceptedVersions: [], createdAt: 10, lastActivityAt, live: true, memberDeleted: false}
}

describe('computePopoverPosition', () => {
  test('prefers bottom when below space fits estimated menu of 320', () => {
    const pos = computePopoverPosition({...RECT, top: 100, bottom: 140}, 800, 600, 240, 'start')
    assert.deepEqual(pos, {placement: 'bottom', left: 50, top: 148, maxHeight: 320})
  })

  test('prefers bottom when below does not fit 320 but is at least as tall as above', () => {
    const pos = computePopoverPosition({...RECT, top: 220, bottom: 250}, 800, 550, 240)
    assert.deepEqual(pos, {placement: 'bottom', left: 50, top: 258, maxHeight: 280})
  })

  test('flips above when above is taller and below is under 320', () => {
    const pos = computePopoverPosition({...RECT, top: 420, bottom: 460}, 800, 600, 240)
    assert.equal(pos.placement, 'top')
    assert.deepEqual(pos, {placement: 'top', left: 50, bottom: 188, maxHeight: 320})
  })

  test('maxHeight uses available space when between 160 and 320 and clamps minimum to 160', () => {
    const mid = computePopoverPosition({...RECT, top: 50, bottom: 250}, 800, 530, 200)
    assert.deepEqual(mid, {placement: 'bottom', left: 50, top: 258, maxHeight: 260})
    const tinyAbove = computePopoverPosition({...RECT, top: 175, bottom: 190}, 800, 210, 200)
    assert.deepEqual(tinyAbove, {placement: 'top', left: 50, bottom: 43, maxHeight: 160})
  })

  test('align end positions right edge and clamps horizontally into viewport margins', () => {
    const end = computePopoverPosition({...RECT, left: 400, right: 500, width: 100}, 800, 600, 200, 'end')
    assert.deepEqual(end, {placement: 'bottom', left: 300, top: 148, maxHeight: 320})
    const overflowRight = computePopoverPosition({...RECT, left: 750, right: 790}, 800, 600, 200, 'end')
    assert.deepEqual(overflowRight, {placement: 'bottom', left: 588, top: 148, maxHeight: 320})
    const overflowLeft = computePopoverPosition({...RECT, left: -20, right: 30}, 800, 600, 200, 'start')
    assert.deepEqual(overflowLeft, {placement: 'bottom', left: 12, top: 148, maxHeight: 320})
    const wideMenu = computePopoverPosition({...RECT, left: 20, right: 40}, 300, 600, 400, 'end')
    assert.deepEqual(wideMenu, {placement: 'bottom', left: 12, top: 148, maxHeight: 320})
  })
})

describe('buildSparkline', () => {
  test('empty scores produce empty paths and zero endpoints', () => {
    assert.deepEqual(buildSparkline([], 120, 40), {linePath: '', areaPath: '', lastX: 0, lastY: 0})
  })

  test('single score produces a horizontal tiny line centered on point and clamps lo to >= 0', () => {
    assert.deepEqual(buildSparkline([8], 100, 40), {linePath: 'M 44 20 L 56 20', areaPath: 'M 44 20 L 56 20 L 56 40 L 44 40 Z', lastX: 50, lastY: 20})
    assert.deepEqual(buildSparkline([0], 100, 40), {linePath: 'M 44 37 L 56 37', areaPath: 'M 44 37 L 56 37 L 56 40 L 44 40 Z', lastX: 50, lastY: 37})
    const narrow = buildSparkline([5], 12, 20)
    assert.equal(narrow.linePath, 'M 0 10 L 12 10')
  })

  test('two scores produce exact smooth cubic curve with min clamped to zero', () => {
    const s = buildSparkline([0, 10], 100, 40)
    assert.equal(s.linePath, 'M 0 37 C 16.67 31.63 83.33 10.14 100 4.77')
    assert.equal(s.areaPath, 'M 0 37 C 16.67 31.63 83.33 10.14 100 4.77 L 100 40 L 0 40 Z')
    assert.equal(s.lastX, 100)
    assert.equal(s.lastY, 4.77)
  })

  test('three scores build interior cubic segment and negative scores clamp within height bounds', () => {
    const s = buildSparkline([-5, 12, -2], 120, 50)
    assert.ok(s.linePath.startsWith('M 0 '))
    assert.equal(s.linePath.split(' C ').length, 3)
    assert.ok(s.areaPath.startsWith(s.linePath))
    assert.ok(s.areaPath.endsWith(' L 120 50 L 0 50 Z'))
    assert.equal(s.lastX, 120)
    assert.ok(s.lastY > 0 && s.lastY < 50)
    const nums = (s.linePath.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
    for (let i = 0; i < nums.length; i += 2) {
      assert.ok(nums[i] >= 0 && nums[i] <= 120)
      assert.ok(nums[i + 1] >= 0 && nums[i + 1] <= 50)
    }
  })
})

describe('scoreTier', () => {
  test('maps null, >=9 high, >=8 mid, and lower scores to tiers', () => {
    assert.equal(scoreTier(null), 'none')
    assert.equal(scoreTier(9), 'high')
    assert.equal(scoreTier(10), 'high')
    assert.equal(scoreTier(8.99), 'mid')
    assert.equal(scoreTier(8), 'mid')
    assert.equal(scoreTier(7.99), 'low')
    assert.equal(scoreTier(0), 'low')
  })
})

describe('formatRelativeTime', () => {
  const base = 100_000_000
  test('clamps negative and <45000 diffs to now', () => {
    assert.deepEqual(formatRelativeTime(base + 5000, base), {unit: 'now', n: 0})
    assert.deepEqual(formatRelativeTime(base, base), {unit: 'now', n: 0})
    assert.deepEqual(formatRelativeTime(base - 44_999, base), {unit: 'now', n: 0})
  })
  test('minutes boundary at 45000 through 3599999', () => {
    assert.deepEqual(formatRelativeTime(base - 45_000, base), {unit: 'minutes', n: 0})
    assert.deepEqual(formatRelativeTime(base - 60_000, base), {unit: 'minutes', n: 1})
    assert.deepEqual(formatRelativeTime(base - 3_599_999, base), {unit: 'minutes', n: 59})
  })
  test('hours boundary at 3600000 through 86399999', () => {
    assert.deepEqual(formatRelativeTime(base - 3_600_000, base), {unit: 'hours', n: 1})
    assert.deepEqual(formatRelativeTime(base - 86_399_999, base), {unit: 'hours', n: 23})
  })
  test('days at 86400000 and beyond', () => {
    assert.deepEqual(formatRelativeTime(base - 86_400_000, base), {unit: 'days', n: 1})
    assert.deepEqual(formatRelativeTime(base - 2 * 86_400_000 - 1000, base), {unit: 'days', n: 2})
  })
})

describe('filterRoster', () => {
  const roster = [
    makeMember({slug: 'a', openDraftCount: 2, avg: 9.5}),
    makeMember({slug: 'b', openDraftCount: 0, avg: 9}),
    makeMember({slug: 'c', openDraftCount: 1, avg: 8.9}),
    makeMember({slug: 'd', openDraftCount: 0, avg: null}),
  ]
  test('all returns a shallow copy of every member', () => {
    const out = filterRoster(roster, 'all')
    assert.deepEqual(out, roster)
    assert.notEqual(out, roster)
  })
  test('draft keeps members with openDraftCount > 0', () => {
    assert.deepEqual(
      filterRoster(roster, 'draft').map(m => m.slug),
      ['a', 'c'],
    )
  })
  test('high keeps non-null avg >= 9', () => {
    assert.deepEqual(
      filterRoster(roster, 'high').map(m => m.slug),
      ['a', 'b'],
    )
  })
})

describe('visibleDiffRows', () => {
  const ctx: DiffRow = {kind: 'ctx', on: 1, nn: 1, text: 'ctx'}
  const del: DiffRow = {kind: 'del', on: 2, nn: null, text: 'del'}
  const add: DiffRow = {kind: 'add', on: null, nn: 2, text: 'add'}
  const pair: DiffRow = {kind: 'pair', on: 3, nn: 3, text: 'pair', oldText: 'old', newText: 'new'}
  const gapInner: DiffRow = {kind: 'ctx', on: 9, nn: 9, text: 'inner'}
  const gap: DiffRow = {kind: 'gap', count: 4, lines: [gapInner]}
  const rows = [gap, ctx, del, add, pair]

  test('onlyChanges true returns only add/del/pair rows ignoring expandedGaps', () => {
    assert.deepEqual(visibleDiffRows(rows, true, new Set([0])), [del, add, pair])
    assert.deepEqual(visibleDiffRows([], true, new Set()), [])
  })

  test('onlyChanges false keeps rows and expands gap indices present in expandedGaps in place', () => {
    assert.deepEqual(visibleDiffRows(rows, false, new Set()), rows)
    assert.deepEqual(visibleDiffRows(rows, false, new Set([0])), [gapInner, ctx, del, add, pair])
    assert.deepEqual(visibleDiffRows(rows, false, new Set([1, 99])), rows)
  })
})

describe('filterChangesByKind', () => {
  test('all returns all items of every change kind', () => {
    assert.deepEqual(filterChangesByKind(ALL_CHANGE_ITEMS, 'all'), ALL_CHANGE_ITEMS)
  })
  test('each concrete kind filters strictly to matching kind', () => {
    const groups: ChangeKind[] = ['prompt', 'skill', 'context', 'resource', 'permission', 'profile']
    for (const group of groups) {
      const out = filterChangesByKind(ALL_CHANGE_ITEMS, group)
      assert.ok(out.length >= 1)
      for (const item of out) assert.equal(item.kind, group)
    }
    assert.equal(filterChangesByKind(ALL_CHANGE_ITEMS, 'prompt').length, 1)
    assert.equal(filterChangesByKind(ALL_CHANGE_ITEMS, 'profile').length, 3)
    assert.deepEqual(filterChangesByKind([], 'skill'), [])
  })
})

describe('selectedKeysFor', () => {
  test('undefined selectedArr returns copy of all itemKeys', () => {
    const keys = ['a', 'b']
    const out = selectedKeysFor(keys, undefined)
    assert.deepEqual(out, ['a', 'b'])
    assert.notEqual(out, keys)
  })
  test('filters itemKeys by selectedArr preserving item order', () => {
    assert.deepEqual(selectedKeysFor(['a', 'b', 'c', 'd'], ['d', 'b', 'missing', 'b']), ['b', 'd'])
    assert.deepEqual(selectedKeysFor(['a'], []), [])
  })
})

describe('pickFocusedDraft', () => {
  const items = [
    {id: 'd1', v: 1},
    {id: 'd2', v: 2},
    {id: 'd3', v: 3},
  ]
  test('empty list returns null regardless of focusId', () => {
    assert.equal(pickFocusedDraft([], null), null)
    assert.equal(pickFocusedDraft([], 'd1'), null)
  })
  test('returns first item when focusId is null or missing and matching item when present', () => {
    assert.equal(pickFocusedDraft(items, null), items[0])
    assert.equal(pickFocusedDraft(items, 'd2'), items[1])
    assert.equal(pickFocusedDraft(items, 'd3'), items[2])
    assert.equal(pickFocusedDraft(items, 'nope'), items[0])
  })
})

describe('nextFocusAfterAccept', () => {
  test('returns null when nothing remains after removal', () => {
    assert.deepEqual(nextFocusAfterAccept([], 'a'), {nextId: null})
    assert.deepEqual(nextFocusAfterAccept(['a'], 'a'), {nextId: null})
    assert.deepEqual(nextFocusAfterAccept(['a', 'a'], 'a'), {nextId: null})
  })
  test('picks same original index clamped to remaining last index', () => {
    assert.deepEqual(nextFocusAfterAccept(['a', 'b', 'c'], 'a'), {nextId: 'b'})
    assert.deepEqual(nextFocusAfterAccept(['a', 'b', 'c'], 'b'), {nextId: 'c'})
    assert.deepEqual(nextFocusAfterAccept(['a', 'b', 'c'], 'c'), {nextId: 'b'})
    assert.deepEqual(nextFocusAfterAccept(['a', 'b'], 'missing'), {nextId: 'a'})
  })
})

describe('memberDraftCounts', () => {
  test('empty items returns empty array', () => {
    assert.deepEqual(memberDraftCounts([]), [])
  })
  test('aggregates by tmSlug and sorts by memberTitle then memberId localeCompare', () => {
    const items = [makeDraft('1', 'zeta', 'Zebra', 'rosewood'), makeDraft('2', 'beta', 'Alpha', 'iris'), makeDraft('3', 'zeta', 'Zebra', 'rosewood'), makeDraft('4', 'alpha', 'Alpha', 'moss')]
    assert.deepEqual(memberDraftCounts(items), [
      {memberId: 'alpha', memberTitle: 'Alpha', hue: 'moss', count: 1},
      {memberId: 'beta', memberTitle: 'Alpha', hue: 'iris', count: 1},
      {memberId: 'zeta', memberTitle: 'Zebra', hue: 'rosewood', count: 2},
    ])
  })
})

describe('mergeMemberSessions', () => {
  test('maps live titles with fallback rules and running flags', () => {
    const bindings = [
      makeBinding('s1', 'a', 'Bound 1', 100),
      makeBinding('s2', 'a', 'Bound 2', 200),
      makeBinding('s3', 'a', 'Bound 3', 300),
      makeBinding('s4', 'a', 'Bound 4', 400),
      makeBinding('s5', 'a', 'Bound 5', 500),
    ]
    const live = new Map<string, {title?: string; displayTitle?: string; running?: boolean; updatedAt?: number}>([
      ['s1', {displayTitle: 'Display 1', title: 'Title 1', running: true}],
      ['s2', {displayTitle: '', title: 'Title 2', running: false}],
      ['s3', {displayTitle: undefined, title: 'Title 3'}],
      ['s4', {displayTitle: undefined, title: ''}],
      ['s5', {}],
    ])
    const out = mergeMemberSessions(bindings, live)
    assert.deepEqual(out, [
      {...bindings[4], title: 'Bound 5', running: false},
      {...bindings[3], title: 'Bound 4', running: false},
      {...bindings[2], title: 'Title 3', running: false},
      {...bindings[1], title: 'Bound 2', running: false},
      {...bindings[0], title: 'Display 1', running: true},
    ])
  })

  test('uses live title fallback when displayTitle undefined and title non-empty', () => {
    const out = mergeMemberSessions([makeBinding('s1', 'a', 'Bound', 10)], new Map([['s1', {title: 'Live only'}]]))
    assert.equal(out[0]?.title, 'Live only')
  })

  test('filters by tmSlug only when tmSlug !== undefined and sorts by max(lastActivityAt, live.updatedAt) desc then sessionId tie-break', () => {
    const bindings = [makeBinding('s-c', 'a', 'C', 500), makeBinding('s-a', 'a', 'A', 500), makeBinding('s-b', 'b', 'B', 100), makeBinding('s-d', 'a', 'D', 10)]
    const live = new Map<string, {title?: string; displayTitle?: string; running?: boolean; updatedAt?: number}>([
      ['s-d', {updatedAt: 900}],
      ['s-a', {updatedAt: 400}],
    ])
    assert.deepEqual(
      mergeMemberSessions(bindings, live, 'a').map(b => b.sessionId),
      ['s-d', 's-a', 's-c'],
    )
    assert.deepEqual(mergeMemberSessions(bindings, live, 'missing'), [])
    const tie = mergeMemberSessions([makeBinding('s2', 'a', '2', 100), makeBinding('s1', 'a', '1', 100)], new Map())
    assert.deepEqual(
      tie.map(b => b.sessionId),
      ['s1', 's2'],
    )
  })
})

describe('showThinkingIndicator', () => {
  test('false when not running regardless of items', () => {
    assert.equal(showThinkingIndicator(false, []), false)
    assert.equal(showThinkingIndicator(false, [{key: '1', kind: 'user', text: 'hi'}]), false)
  })
  test('true when running and last item is absent or non-assistant', () => {
    assert.equal(showThinkingIndicator(true, []), true)
    assert.equal(showThinkingIndicator(true, [{key: '1', kind: 'assistant', text: 'done'}]), false)
    assert.equal(
      showThinkingIndicator(true, [
        {key: '1', kind: 'assistant', text: 'a'},
        {key: '2', kind: 'user', text: 'next'},
      ]),
      true,
    )
    assert.equal(showThinkingIndicator(true, [{key: '3', kind: 'draft-action', toolName: 'teammate_draft_write', path: null}]), true)
  })
})

describe('nextTabKey', () => {
  const keys: readonly string[] = ['resume', 'training', 'tasks']
  test('ArrowRight moves next and wraps, ArrowLeft moves prev and wraps', () => {
    assert.equal(nextTabKey(keys, 'resume', 'ArrowRight'), 'training')
    assert.equal(nextTabKey(keys, 'tasks', 'ArrowRight'), 'resume')
    assert.equal(nextTabKey(keys, 'training', 'ArrowLeft'), 'resume')
    assert.equal(nextTabKey(keys, 'resume', 'ArrowLeft'), 'tasks')
  })
  test('Home and End jump to first and last', () => {
    assert.equal(nextTabKey(keys, 'tasks', 'Home'), 'resume')
    assert.equal(nextTabKey(keys, 'resume', 'End'), 'tasks')
  })
  test('current missing from keys returns first key or null for non-navigation keys', () => {
    assert.equal(nextTabKey(keys, 'other', 'ArrowRight'), 'resume')
    assert.equal(nextTabKey(keys, 'other', 'ArrowLeft'), 'resume')
    assert.equal(nextTabKey(keys, 'other', 'Home'), 'resume')
    assert.equal(nextTabKey(keys, 'other', 'End'), 'tasks')
    assert.equal(nextTabKey(keys, 'resume', 'Enter'), null)
  })
  test('empty keys always return null', () => {
    const empty: readonly string[] = []
    assert.equal(nextTabKey(empty, 'a', 'ArrowRight'), null)
    assert.equal(nextTabKey(empty, 'a', 'ArrowLeft'), null)
    assert.equal(nextTabKey(empty, 'a', 'Home'), null)
    assert.equal(nextTabKey(empty, 'a', 'End'), null)
    assert.equal(nextTabKey(empty, 'a', 'Tab'), null)
  })
})

describe('makePackageImageResolver', () => {
  const resolve = makePackageImageResolver('my slug', ['assets/logo.png', 'assets/UPPER.JPG', 'vector.svg', 'doc.txt', '../secret.png', 'raw.webp'])
  test('resolves allowed image paths through CLIENT_ROUTES.asset with encoded params', () => {
    assert.equal(resolve('assets/logo.png'), `${CLIENT_ROUTES.asset}?slug=${encodeURIComponent('my slug')}&path=${encodeURIComponent('assets/logo.png')}`)
    assert.equal(resolve('vector.svg'), `${CLIENT_ROUTES.asset}?slug=${encodeURIComponent('my slug')}&path=${encodeURIComponent('vector.svg')}`)
    assert.equal(resolve('assets/UPPER.JPG'), `${CLIENT_ROUTES.asset}?slug=${encodeURIComponent('my slug')}&path=${encodeURIComponent('assets/UPPER.JPG')}`)
    assert.ok(resolve('raw.webp')?.includes('path=raw.webp'))
  })
  test('rejects traversal, non-allowed paths, and non-image extensions', () => {
    assert.equal(resolve('../secret.png'), undefined)
    assert.equal(resolve('a/../b.png'), undefined)
    assert.equal(resolve('assets/other.png'), undefined)
    assert.equal(resolve('doc.txt'), undefined)
    assert.equal(resolve(''), undefined)
  })
})
