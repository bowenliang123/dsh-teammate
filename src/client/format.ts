import {CLIENT_ROUTES, type ChangeKind} from '../shared/constants'
import type {ChangeItemDto, DiffRow, DraftSummary, SessionBindingDto, TeammateSummary, TranscriptItem} from '../shared/types'
import {tx, type Translate} from './i18n'

const POPOVER_MARGIN = 12
const POPOVER_GAP = 8
const POPOVER_ESTIMATED_H = 320
const POPOVER_MIN_H = 160
const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|ico)$/i

const r2 = (value: number): number => Math.round(value * 100) / 100

export function computePopoverPosition(
  rect: {top: number; bottom: number; left: number; right: number; width: number; height: number},
  viewportW: number,
  viewportH: number,
  menuW: number,
  align: 'start' | 'end' = 'start',
): {placement: 'top'; left: number; bottom: number; maxHeight: number} | {placement: 'bottom'; left: number; top: number; maxHeight: number} {
  const belowSpace = Math.max(0, viewportH - rect.bottom - POPOVER_MARGIN - POPOVER_GAP)
  const aboveSpace = Math.max(0, rect.top - POPOVER_MARGIN - POPOVER_GAP)
  const useBottom = belowSpace >= POPOVER_ESTIMATED_H || belowSpace >= aboveSpace
  const available = useBottom ? belowSpace : aboveSpace
  const maxHeight = Math.max(POPOVER_MIN_H, Math.min(POPOVER_ESTIMATED_H, available))
  const minLeft = POPOVER_MARGIN
  const maxLeft = Math.max(minLeft, viewportW - menuW - POPOVER_MARGIN)
  const desiredLeft = align === 'end' ? rect.right - menuW : rect.left
  const left = Math.min(maxLeft, Math.max(minLeft, desiredLeft))
  if (useBottom) return {placement: 'bottom', left, top: rect.bottom + POPOVER_GAP, maxHeight}
  return {placement: 'top', left, bottom: viewportH - rect.top + POPOVER_GAP, maxHeight}
}

export function buildSparkline(scores: readonly number[], width: number, height: number): {linePath: string; areaPath: string; lastX: number; lastY: number} {
  if (scores.length === 0) return {linePath: '', areaPath: '', lastX: 0, lastY: 0}
  let min = scores[0]
  let max = scores[0]
  for (let i = 1; i < scores.length; i += 1) {
    const s = scores[i]
    if (s < min) min = s
    if (s > max) max = s
  }
  const lo = Math.max(0, min - 0.55)
  const hi = Math.max(lo + 0.55, max + 0.55)
  const padY = 3
  const innerH = Math.max(1, height - 2 * padY)
  const boundY = (y: number): number => Math.min(Math.max(0, height), Math.max(0, y))
  const yOf = (value: number): number => {
    const raw = padY + (1 - (value - lo) / (hi - lo)) * innerH
    return Math.min(Math.max(padY, height - padY), Math.max(Math.min(padY, height), raw))
  }
  if (scores.length === 1) {
    const y = r2(yOf(scores[0]))
    const cx = r2(width / 2)
    const x1 = r2(Math.max(0, cx - 6))
    const x2 = r2(Math.min(Math.max(0, width), cx + 6))
    const linePath = `M ${x1} ${y} L ${x2} ${y}`
    return {linePath, areaPath: `${linePath} L ${x2} ${height} L ${x1} ${height} Z`, lastX: cx, lastY: y}
  }
  const pts: Array<{x: number; y: number}> = []
  for (let i = 0; i < scores.length; i += 1) {
    pts.push({x: (i / (scores.length - 1)) * width, y: yOf(scores[i])})
  }
  const first = pts[0]
  const last = pts[pts.length - 1]
  const parts: string[] = [`M ${r2(first.x)} ${r2(first.y)}`]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[i > 0 ? i - 1 : 0]
    const p1 = pts[i]
    const p2 = pts[i + 1]
    const p3 = pts[i + 2 < pts.length ? i + 2 : pts.length - 1]
    const c1x = r2(p1.x + (p2.x - p0.x) / 6)
    const c1y = r2(boundY(p1.y + (p2.y - p0.y) / 6))
    const c2x = r2(p2.x - (p3.x - p1.x) / 6)
    const c2y = r2(boundY(p2.y - (p3.y - p1.y) / 6))
    parts.push(`C ${c1x} ${c1y} ${c2x} ${c2y} ${r2(p2.x)} ${r2(p2.y)}`)
  }
  const linePath = parts.join(' ')
  const lastX = r2(last.x)
  const lastY = r2(last.y)
  return {linePath, areaPath: `${linePath} L ${lastX} ${height} L ${r2(first.x)} ${height} Z`, lastX, lastY}
}

export function scoreTier(score: number | null): 'high' | 'mid' | 'low' | 'none' {
  if (score === null) return 'none'
  if (score >= 9) return 'high'
  if (score >= 8) return 'mid'
  return 'low'
}

export function formatRelativeTime(ts: number, now: number): {unit: 'now' | 'minutes' | 'hours' | 'days'; n: number} {
  const diff = Math.max(0, now - ts)
  if (diff < 45_000) return {unit: 'now', n: 0}
  if (diff < 3_600_000) return {unit: 'minutes', n: Math.floor(diff / 60_000)}
  if (diff < 86_400_000) return {unit: 'hours', n: Math.floor(diff / 3_600_000)}
  return {unit: 'days', n: Math.floor(diff / 86_400_000)}
}

export function formatRelativeTimeText(t: Translate, ts: number, now: number): string {
  const r = formatRelativeTime(ts, now)
  switch (r.unit) {
    case 'now':
      return t('time.now')
    case 'minutes':
      return tx(t, 'time.minutes', {n: r.n})
    case 'hours':
      return tx(t, 'time.hours', {n: r.n})
    case 'days':
      return tx(t, 'time.days', {n: r.n})
  }
}

export function filterRoster(list: readonly TeammateSummary[], filter: 'all' | 'draft' | 'high'): TeammateSummary[] {
  switch (filter) {
    case 'all':
      return [...list]
    case 'draft':
      return list.filter(m => m.openDraftCount > 0)
    case 'high':
      return list.filter(m => m.avg !== null && m.avg >= 9)
  }
}

export function visibleDiffRows(rows: readonly DiffRow[], onlyChanges: boolean, expandedGaps: ReadonlySet<number>): DiffRow[] {
  if (onlyChanges) return rows.filter(r => r.kind !== 'ctx' && r.kind !== 'gap')
  const out: DiffRow[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    if (row.kind === 'gap' && expandedGaps.has(i)) {
      out.push(...row.lines)
    } else {
      out.push(row)
    }
  }
  return out
}

function changeKindGroup(kind: ChangeItemDto['kind']): ChangeKind {
  return kind
}

export function filterChangesByKind(items: readonly ChangeItemDto[], group: ChangeKind | 'all'): ChangeItemDto[] {
  return items.filter(item => group === 'all' || changeKindGroup(item.kind) === group)
}

export function selectedKeysFor(itemKeys: readonly string[], selectedArr: readonly string[] | undefined): string[] {
  if (selectedArr === undefined) return [...itemKeys]
  const selected = new Set(selectedArr)
  return itemKeys.filter(key => selected.has(key))
}

export function pickFocusedDraft<T extends {id: string}>(items: readonly T[], focusId: string | null): T | null {
  if (items.length === 0) return null
  if (focusId === null) return items[0]
  return items.find(item => item.id === focusId) ?? items[0]
}

export function nextFocusAfterAccept(queueIds: readonly string[], acceptedId: string): {nextId: string | null} {
  const originalIndex = queueIds.indexOf(acceptedId)
  const remaining = queueIds.filter(id => id !== acceptedId)
  if (remaining.length === 0) return {nextId: null}
  const from = originalIndex < 0 ? 0 : originalIndex
  const nextIndex = Math.min(from, remaining.length - 1)
  return {nextId: remaining[nextIndex]}
}

export function memberDraftCounts(items: readonly DraftSummary[]): Array<{memberId: string; memberTitle: string; hue: TeammateSummary['hue']; count: number}> {
  const counts = new Map<string, {memberId: string; memberTitle: string; hue: TeammateSummary['hue']; count: number}>()
  for (const item of items) {
    const prev = counts.get(item.tmSlug)
    if (prev === undefined) {
      counts.set(item.tmSlug, {memberId: item.tmSlug, memberTitle: item.memberTitle, hue: item.memberHue, count: 1})
    } else {
      prev.count += 1
    }
  }
  return Array.from(counts.values()).sort((a, b) => {
    const byTitle = a.memberTitle.localeCompare(b.memberTitle)
    return byTitle !== 0 ? byTitle : a.memberId.localeCompare(b.memberId)
  })
}

export function mergeMemberSessions(
  bindings: readonly SessionBindingDto[],
  liveSummaries: ReadonlyMap<string, {title?: string; displayTitle?: string; running?: boolean; updatedAt?: number}>,
  tmSlug?: string,
): Array<SessionBindingDto & {running: boolean}> {
  const filtered = tmSlug === undefined ? [...bindings] : bindings.filter(b => b.tmSlug === tmSlug)
  const mapped = filtered.map((b): SessionBindingDto & {running: boolean} => {
    const live = liveSummaries.get(b.sessionId)
    const liveTitle = live?.displayTitle ?? live?.title
    return {...b, title: liveTitle !== undefined && liveTitle !== '' ? liveTitle : b.title, running: live?.running ?? false}
  })
  const activityOf = (b: SessionBindingDto): number => Math.max(b.lastActivityAt, liveSummaries.get(b.sessionId)?.updatedAt ?? 0)
  return mapped.sort((a, b) => activityOf(b) - activityOf(a) || a.sessionId.localeCompare(b.sessionId))
}

export function showThinkingIndicator(running: boolean, items: readonly TranscriptItem[]): boolean {
  return running && (items.length === 0 || items.at(-1)?.kind !== 'assistant')
}

export function nextTabKey<T extends string>(keys: readonly T[], current: T, key: string): T | null {
  if (keys.length === 0) return null
  const idx = keys.indexOf(current)
  if (key === 'ArrowRight') {
    if (idx === -1) return keys[0]
    return keys[(idx + 1) % keys.length]
  }
  if (key === 'ArrowLeft') {
    if (idx === -1) return keys[0]
    return keys[(idx - 1 + keys.length) % keys.length]
  }
  if (key === 'Home') return keys[0]
  if (key === 'End') return keys[keys.length - 1]
  return null
}

export function makePackageImageResolver(slug: string, allowedImagePaths: readonly string[]): (p: string) => string | undefined {
  const allowed = new Set(allowedImagePaths)
  return (p: string): string | undefined => {
    if (p.includes('..') || !allowed.has(p) || !IMAGE_EXT_RE.test(p)) return undefined
    return `${CLIENT_ROUTES.asset}?slug=${encodeURIComponent(slug)}&path=${encodeURIComponent(p)}`
  }
}
