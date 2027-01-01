import {useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactElement} from 'react'
import type {HueKey} from '../../shared/constants'
import type {SessionBindingDto, TeammateSummary} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import {safeReadStorage, safeWriteStorage} from '../dom'
import {filterRoster, mergeMemberSessions} from '../format'
import {createDictTranslate, type Translate} from '../i18n'
import {Icon, type IconName} from '../icons'
import {en} from '../locales/en'
import {Popover, type PortalComp} from '../popover'
import {openSessionByKind, startChatFlow, startTrainingFlow, type FlowDeps} from '../sessionFlows'
import type {TeamStore} from '../store'
import {relativeTimeText} from './TaskList'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/nav.module.css'

const css = cssMap(cssMod)
const base = cssMap(baseMod)
const NAV_WIDTH_KEY = 'dsh-teammate:nav-width'
const NAV_DEFAULT_WIDTH = 236
const NAV_MIN_WIDTH = 210
const NAV_MAX_WIDTH = 320
const SESSION_INITIAL_COUNT = 3
const SESSION_LOAD_STEP = 5

export interface LiveSessionSummary {
  id: string
  title?: string
  displayTitle?: string
  running?: boolean
  updatedAt?: number
}

export interface NavSessionRow {
  sessionId: string
  memberId: string
  memberName: string
  hue: HueKey
  kind: 'training' | 'chat'
  title: string
  running: boolean
  timeText: string
  memberDeleted: boolean
}

export interface NavColumnProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  flows: FlowDeps
  narrow: boolean
  onOpenCreate: () => void
  liveSessions: ReadonlyMap<string, LiveSessionSummary>
}

type KindFilter = 'all' | 'training' | 'chat'
type RosterFilter = 'all' | 'draft' | 'high'

const defaultNavTranslate: Translate = createDictTranslate(en)

export function buildNavSessionRows(
  bindings: readonly SessionBindingDto[],
  liveMap: ReadonlyMap<string, LiveSessionSummary>,
  teammates: readonly TeammateSummary[] | undefined,
  now: number = Date.now(),
  t: Translate = defaultNavTranslate,
): NavSessionRow[] {
  return mergeMemberSessions(bindings, liveMap).map(b => {
    const tm = teammates?.find(m => m.slug === b.tmSlug)
    const memberName = tm !== undefined && tm.title !== '' ? tm.title : b.tmSlug
    const activity = Math.max(b.lastActivityAt, liveMap.get(b.sessionId)?.updatedAt ?? 0)
    return {
      sessionId: b.sessionId,
      memberId: b.tmSlug,
      memberName,
      hue: tm?.hue ?? 'mist',
      kind: b.kind,
      title: b.title !== '' ? b.title : memberName,
      running: b.running,
      timeText: relativeTimeText(t, activity, now),
      memberDeleted: b.memberDeleted,
    }
  })
}

export function parseNavWidth(raw: string | null): number {
  if (raw === null || raw.trim() === '') return NAV_DEFAULT_WIDTH
  const value = Number(raw)
  if (!Number.isFinite(value) || value < NAV_MIN_WIDTH || value > NAV_MAX_WIDTH) return NAV_DEFAULT_WIDTH
  return Math.round(value)
}

interface DragListeners {
  onMove: (ev: PointerEvent) => void
  onUp: () => void
}

export function NavColumn(props: NavColumnProps): ReactElement {
  const {store, t, flows} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [query, setQuery] = useState('')
  const [kindFilter, setKindFilter] = useState<KindFilter>('all')
  const [sessionLimit, setSessionLimit] = useState(SESSION_INITIAL_COUNT)
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>('all')
  const [width, setWidth] = useState<number>(() => parseNavWidth(safeReadStorage(NAV_WIDTH_KEY)))
  const [plusOpen, setPlusOpen] = useState(false)
  const plusAnchorRef = useRef<HTMLButtonElement | null>(null)
  const widthRef = useRef<number>(width)
  const dragRef = useRef<DragListeners | null>(null)

  const endDrag = useCallback((): void => {
    const current = dragRef.current
    if (current === null) return
    window.removeEventListener('pointermove', current.onMove)
    window.removeEventListener('pointerup', current.onUp)
    dragRef.current = null
  }, [])

  useEffect(() => {
    void store.ensureOverview()
    void store.ensureSessionBindings()
    void store.ensureDraftsList()
  }, [store])

  useEffect(
    () => () => {
      endDrag()
    },
    [endDrag],
  )

  const onHandlePointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    endDrag()
    const startX = event.clientX
    const startW = widthRef.current
    const onMove = (ev: PointerEvent): void => {
      const next = Math.min(NAV_MAX_WIDTH, Math.max(NAV_MIN_WIDTH, startW + (ev.clientX - startX)))
      widthRef.current = next
      setWidth(next)
    }
    const onUp = (): void => {
      endDrag()
      safeWriteStorage(NAV_WIDTH_KEY, String(widthRef.current))
    }
    dragRef.current = {onMove, onUp}
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const closePlus = useCallback((): void => {
    setPlusOpen(false)
  }, [])

  const startMemberTraining = (tm: TeammateSummary): void => {
    setPlusOpen(false)
    void startTrainingFlow(flows, {tmSlug: tm.slug, title: tm.title})
      .then(sessionId => {
        store.dispatchSelection({type: 'openSessionView', sessionId, memberId: tm.slug})
      })
      .catch((err: unknown) => {
        store.pushNotice(err instanceof Error ? err.message : t('sessions.newTraining'))
      })
  }

  const startMemberChat = (tm: TeammateSummary): void => {
    setPlusOpen(false)
    void startChatFlow(flows, {tmSlug: tm.slug, title: tm.title, prefillText: ''})
      .then(result => {
        if (result === 'no-prefill') store.pushNotice(t('notice.noPrefill'))
      })
      .catch((err: unknown) => {
        store.pushNotice(err instanceof Error ? err.message : t('sessions.newChat'))
      })
  }

  const teammates = snap.overview?.teammates ?? []
  const q = query.trim().toLowerCase()
  const sessionRows = buildNavSessionRows(snap.sessionBindings, props.liveSessions, teammates, Date.now(), t).filter(row => {
    if (kindFilter !== 'all' && row.kind !== kindFilter) return false
    if (q === '') return true
    return row.title.toLowerCase().includes(q) || row.memberName.toLowerCase().includes(q) || row.memberId.toLowerCase().includes(q)
  })
  const searchedMembers =
    q === ''
      ? teammates
      : teammates.filter(m => m.title.toLowerCase().includes(q) || m.summary.toLowerCase().includes(q) || m.slug.toLowerCase().includes(q) || m.tags.some(tag => tag.toLowerCase().includes(q)))
  const visibleMembers = filterRoster(searchedMembers, rosterFilter)
  const visibleSessionRows = sessionRows.slice(0, sessionLimit)
  const remainingSessions = sessionRows.length - visibleSessionRows.length
  const quickMembers = teammates.slice(0, 3)
  const draftBatchCount = snap.overview?.stats.draftBatchCount ?? 0
  const sel = snap.selection
  const features: ReadonlyArray<{view: 'home' | 'drafts' | 'board'; label: string; icon: IconName; testId: string}> = [
    {view: 'home', label: t('nav.home'), icon: 'sparkles', testId: 'nav-feature-home'},
    {view: 'drafts', label: t('nav.drafts'), icon: 'layers', testId: 'nav-feature-drafts'},
    {view: 'board', label: t('nav.board'), icon: 'grid', testId: 'nav-feature-board'},
  ]
  const kindOptions: ReadonlyArray<{value: KindFilter; label: string}> = [
    {value: 'all', label: t('common.all')},
    {value: 'training', label: t('kind.training')},
    {value: 'chat', label: t('kind.chat')},
  ]
  const rosterOptions: ReadonlyArray<{value: RosterFilter; label: string}> = [
    {value: 'all', label: t('common.all')},
    {value: 'draft', label: t('home.filterDraft')},
    {value: 'high', label: t('home.filterHigh')},
  ]

  return (
    <aside className={props.narrow ? `${css.navColumn} ${css.navNarrow}` : css.navColumn} style={{width}} data-width={width} aria-label={t('title')}>
      <div className={css.searchWrap}>
        <span className={css.searchIcon}>
          <Icon name="search" size={14} />
        </span>
        <input
          type="text"
          className={css.searchInput}
          data-testid="nav-search"
          value={query}
          placeholder={t('nav.searchPlaceholder')}
          aria-label={t('common.search')}
          onInput={e => {
            setQuery(e.currentTarget.value)
            setSessionLimit(SESSION_INITIAL_COUNT)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              setQuery('')
              setSessionLimit(SESSION_INITIAL_COUNT)
            }
          }}
        />
        {query !== '' ? (
          <button
            type="button"
            className={css.searchClear}
            data-testid="nav-search-clear"
            aria-label={t('common.clear')}
            onClick={() => {
              setQuery('')
              setSessionLimit(SESSION_INITIAL_COUNT)
            }}
          >
            <Icon name="close" size={12} />
          </button>
        ) : null}
      </div>
      <div className={css.scrollBody}>
        <section className={css.section} aria-label={t('nav.features')}>
          <div className={css.sectionHead}>
            <span className={base.eyebrow}>{t('nav.features')}</span>
          </div>
          {features.map(item => {
            const active = sel.view === item.view
            return (
              <button
                key={item.view}
                type="button"
                className={active ? `${css.featureItem} ${css.featureActive}` : css.featureItem}
                aria-current={active ? 'page' : undefined}
                data-testid={item.testId}
                onClick={() => {
                  store.dispatchSelection({type: 'navFeature', view: item.view})
                }}
              >
                <span className={css.featureIcon}>
                  <Icon name={item.icon} size={15} />
                </span>
                <span className={css.itemLabel}>{item.label}</span>
                {item.view === 'drafts' && draftBatchCount > 0 ? (
                  <span className={css.countBadge} data-testid="nav-draft-badge">
                    {draftBatchCount}
                  </span>
                ) : null}
              </button>
            )
          })}
        </section>

        <section className={css.section} aria-label={t('nav.sessions')}>
          <div className={css.sectionHead}>
            <span className={base.eyebrow}>{t('nav.sessions')}</span>
            <div className={css.sectionTools}>
              <button
                ref={plusAnchorRef}
                type="button"
                className={base.iconBtn}
                data-testid="nav-sessions-plus"
                aria-label={t('sessions.newTraining')}
                aria-expanded={plusOpen}
                onClick={() => {
                  setPlusOpen(prev => !prev)
                }}
              >
                <Icon name="plus" size={14} />
              </button>
            </div>
          </div>
          <div className={css.kindBar} role="group" aria-label={t('common.filter')}>
            {kindOptions.map(opt => (
              <button
                key={opt.value}
                type="button"
                className={kindFilter === opt.value ? `${css.kindBtn} ${css.kindBtnActive}` : css.kindBtn}
                aria-pressed={kindFilter === opt.value}
                data-testid={`kind-${opt.value}`}
                onClick={() => {
                  setKindFilter(opt.value)
                  setSessionLimit(SESSION_INITIAL_COUNT)
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {sessionRows.length === 0 ? <div className={css.emptyRow}>{t('nav.noSessions')}</div> : null}
          {visibleSessionRows.map(row => {
            const active = sel.view === 'session' && sel.sessionId === row.sessionId
            const kindLabel = row.kind === 'training' ? t('kind.training') : t('kind.chat')
            return (
              <button
                key={row.sessionId}
                type="button"
                className={active ? `${css.sessionItem} ${css.sessionItemActive}` : css.sessionItem}
                aria-current={active ? 'page' : undefined}
                data-testid={`session-${row.sessionId}`}
                onClick={() => {
                  openSessionByKind(store, props.flows.uiWorkspace, row.sessionId, row.memberId)
                }}
              >
                <span className={css.itemMain}>
                  <span className={css.itemTitle}>{row.title}</span>
                  <span className={css.itemSub}>
                    <span className={css.hueDot} style={hueVars(row.hue)} />
                    <span>{`${row.memberName} · ${kindLabel}`}</span>
                  </span>
                </span>
                <span className={css.metaRight}>
                  {row.memberDeleted ? <span className={css.archivedTag}>{t('sessions.memberDeleted')}</span> : null}
                  {row.running ? <span className={css.liveDot} data-testid={`running-${row.sessionId}`} title={t('kind.training')} /> : <span className={css.timeText}>{row.timeText}</span>}
                </span>
              </button>
            )
          })}
          {remainingSessions > 0 ? (
            <button
              type="button"
              className={css.sessionsMoreBtn}
              data-testid="nav-sessions-more"
              onClick={() => {
                setSessionLimit(prev => prev + SESSION_LOAD_STEP)
              }}
            >
              <Icon name="chevronDown" size={12} />
              <span>{t('common.loadMore')}</span>
              <span className={css.sessionsMoreCount}>{remainingSessions}</span>
            </button>
          ) : null}
        </section>

        <section className={css.section} aria-label={t('nav.teammates')}>
          <div className={css.sectionHead}>
            <span className={base.eyebrow}>{t('nav.teammates')}</span>
            <button
              type="button"
              className={base.iconBtn}
              data-testid="nav-new-teammate"
              aria-label={t('action.newTeammate')}
              title={t('action.newTeammate')}
              onClick={() => {
                props.onOpenCreate()
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          </div>
          <div className={css.filterBar} role="group" aria-label={t('common.filter')}>
            {rosterOptions.map(opt => (
              <button
                key={opt.value}
                type="button"
                className={rosterFilter === opt.value ? `${css.filterBtn} ${css.filterBtnActive}` : css.filterBtn}
                aria-pressed={rosterFilter === opt.value}
                data-testid={`roster-${opt.value}`}
                onClick={() => {
                  setRosterFilter(opt.value)
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {visibleMembers.length === 0 ? <div className={css.emptyRow}>{t('nav.noTeammates')}</div> : null}
          {visibleMembers.map(m => {
            const active = sel.view === 'member' && sel.memberId === m.slug
            return (
              <button
                key={m.slug}
                type="button"
                className={active ? `${css.memberItem} ${css.memberItemActive}` : css.memberItem}
                data-testid={`member-${m.slug}`}
                onClick={() => {
                  store.dispatchSelection({type: 'selectMember', memberId: m.slug, hasDrafts: m.openDraftCount > 0, mobileDetail: props.narrow})
                }}
              >
                <Avatar slug={m.slug} hue={m.hue} title={m.title} size={22} />
                <span className={css.itemMain}>
                  <span className={css.itemTitle}>{m.title}</span>
                  <span className={css.itemSub}>{m.summary !== '' ? m.summary : m.slug}</span>
                </span>
                <span className={css.metaRight}>
                  {m.avg !== null ? <span className={css.avgScore}>{m.avg.toFixed(1)}</span> : null}
                  {m.openDraftCount > 0 ? <span className={css.draftDot} title={t('nav.draftDotTitle')} data-testid={`draft-dot-${m.slug}`} /> : null}
                </span>
              </button>
            )
          })}
        </section>
      </div>

      <Popover open={plusOpen} onClose={closePlus} anchorRef={plusAnchorRef} portal={props.portal} align="start" ariaLabel={t('sessions.title')} className={css.menu}>
        {quickMembers.length === 0 ? <div className={css.menuEmpty}>{t('nav.noTeammates')}</div> : null}
        {quickMembers.map(tm => (
          <div key={tm.slug} className={css.menuGroup}>
            <span className={css.menuGroupName}>{tm.title}</span>
            <span className={css.sectionTools}>
              <button
                type="button"
                className={css.menuActionBtn}
                data-testid={`quick-train-${tm.slug}`}
                onClick={() => {
                  startMemberTraining(tm)
                }}
              >
                {t('action.train')}
              </button>
              <button
                type="button"
                className={css.menuActionBtn}
                data-testid={`quick-chat-${tm.slug}`}
                onClick={() => {
                  startMemberChat(tm)
                }}
              >
                {t('kind.chat')}
              </button>
            </span>
          </div>
        ))}
      </Popover>
      <button type="button" className={css.resizeHandle} data-testid="nav-resize-handle" aria-label={t('nav.resizeHandle')} title={t('nav.resizeHandle')} onPointerDown={onHandlePointerDown} />
    </aside>
  )
}
