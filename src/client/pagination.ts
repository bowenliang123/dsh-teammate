import type {TaskInvocation, TranscriptItem} from '../shared/types'

const DEFAULT_WINDOW_MAX = 200

export interface OlderTranscriptStateLike {
  items: TranscriptItem[]
  startItemIndex: number
  endItemIndex: number
}

export interface OlderTranscriptPageLike {
  items: TranscriptItem[]
  startItemIndex: number
  totalItems: number
  hasMoreBefore: boolean
  running: boolean
}

export interface OlderWindowResult {
  items: TranscriptItem[]
  startItemIndex: number
  endItemIndex: number
  hasMoreBefore: boolean
}

export interface MoreTasksStateLike {
  items: TaskInvocation[]
  fetchedCount?: number
}

export interface MoreTasksWindowResult {
  items: TaskInvocation[]
  fetchedCount: number
  hasMore: boolean
}

export interface ActiveTaskSnapshotLike {
  selection: {view: string; tab?: string; memberId?: string}
  taskLists: Record<string, unknown>
}

export function mergeOlderItems(current: readonly TranscriptItem[], older: readonly TranscriptItem[], max = DEFAULT_WINDOW_MAX): TranscriptItem[] {
  const byKey = new Map<string, TranscriptItem>()
  for (const item of older) {
    if (!byKey.has(item.key)) byKey.set(item.key, item)
  }
  for (const item of current) {
    byKey.set(item.key, item)
  }
  const all = Array.from(byKey.values())
  const cap = Math.max(0, Math.floor(max))
  return all.slice(0, cap)
}

export function appendTaskItems(current: readonly TaskInvocation[], page: readonly TaskInvocation[], max = DEFAULT_WINDOW_MAX): TaskInvocation[] {
  const byId = new Map<string, TaskInvocation>()
  for (const item of current) {
    byId.set(item.id, item)
  }
  for (const item of page) {
    if (!byId.has(item.id)) byId.set(item.id, item)
  }
  const all = Array.from(byId.values())
  const cap = Math.max(0, Math.floor(max))
  if (cap === 0) return []
  return all.slice(Math.max(0, all.length - cap))
}

export function computeOlderWindow(current: OlderTranscriptStateLike, page: OlderTranscriptPageLike, max = DEFAULT_WINDOW_MAX): OlderWindowResult {
  if (page.items.length === 0) {
    return {items: current.items, startItemIndex: current.startItemIndex, endItemIndex: current.endItemIndex, hasMoreBefore: page.hasMoreBefore}
  }
  const cap = Math.max(0, Math.floor(max))
  const items = mergeOlderItems(current.items, page.items, cap)
  const bottomKept = items.length > 0 && current.items.length > 0 && items.at(-1)?.key === current.items.at(-1)?.key
  if (!bottomKept) {
    const startItemIndex = Math.max(0, page.startItemIndex)
    return {items, startItemIndex, endItemIndex: startItemIndex + items.length, hasMoreBefore: page.hasMoreBefore || startItemIndex > 0}
  }
  const endItemIndex = current.endItemIndex
  const startItemIndex = Math.max(0, endItemIndex - items.length)
  return {items, startItemIndex, endItemIndex, hasMoreBefore: startItemIndex > 0}
}

export function computeMoreTasksWindow(current: MoreTasksStateLike, pageItems: readonly TaskInvocation[], pageTotal: number, max = DEFAULT_WINDOW_MAX): MoreTasksWindowResult {
  const seen = new Set<string>()
  for (const item of current.items) seen.add(item.id)
  let newUnique = 0
  for (const item of pageItems) {
    if (!seen.has(item.id)) {
      seen.add(item.id)
      newUnique += 1
    }
  }
  const baseFetched = current.fetchedCount ?? current.items.length
  const fetchedCount = baseFetched + newUnique
  const hasMore = pageItems.length > 0 && fetchedCount < pageTotal
  return {items: appendTaskItems(current.items, pageItems, max), fetchedCount, hasMore}
}

export function activeTaskQueryKeys(snapshot: ActiveTaskSnapshotLike): string[] {
  const sel = snapshot.selection
  const keys = Object.keys(snapshot.taskLists)
  if (sel.view === 'board') return keys.filter(k => k.startsWith('board:'))
  if (sel.view === 'member' && sel.tab === 'tasks' && typeof sel.memberId === 'string' && sel.memberId !== '') {
    const prefix = `${sel.memberId}:`
    return keys.filter(k => k.startsWith(prefix))
  }
  return []
}
