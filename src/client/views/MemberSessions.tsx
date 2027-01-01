import {useEffect, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement} from 'react'
import type {SessionBindingDto} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import {formatRelativeTimeText, mergeMemberSessions, nextTabKey} from '../format'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import type {TeamStore} from '../store'
import {SegPills, Tag} from '../uiAtoms'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/memberSessions.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

export type SessionKindFilter = 'all' | 'training' | 'chat'

const KIND_FILTERS: readonly SessionKindFilter[] = ['all', 'training', 'chat']

type MergedSessionRow = ReturnType<typeof mergeMemberSessions>[number]

export interface LiveSessionLike {
  title?: string
  displayTitle?: string
  running?: boolean
  updatedAt?: number
}

export interface MemberSessionsProps {
  store: TeamStore
  t: Translate
  tmSlug: string
  liveSessions: ReadonlyMap<string, LiveSessionLike>
  onBack: () => void
  onStartTraining: () => void
  onStartChat: () => void
  onOpenWorkbench: (sessionId: string) => void
  onOpenNative: (sessionId: string) => void
  onOpenDraft: (draftId: string) => void
  onOpenVersions: () => void
}

export interface SessionCounts {
  total: number
  training: number
  chat: number
  running: number
}

export function filterSessionsByKind<T extends {kind: 'training' | 'chat'}>(rows: readonly T[], kind: SessionKindFilter): T[] {
  switch (kind) {
    case 'all':
      return [...rows]
    case 'training':
      return rows.filter(r => r.kind === 'training')
    case 'chat':
      return rows.filter(r => r.kind === 'chat')
  }
}

export function countMemberSessions(rows: readonly {kind: 'training' | 'chat'; running: boolean}[]): SessionCounts {
  let training = 0
  let running = 0
  for (const row of rows) {
    if (row.kind === 'training') training += 1
    if (row.running) running += 1
  }
  return {total: rows.length, training, chat: rows.length - training, running}
}

export function sessionRelativeTime(t: Translate, ts: number, now: number): string {
  return formatRelativeTimeText(t, ts, now)
}

export function sessionKindLabel(t: Translate, kind: SessionBindingDto['kind']): string {
  switch (kind) {
    case 'training':
      return t('kind.training')
    case 'chat':
      return t('kind.chat')
  }
}

export function resolveLinkedDraftId(activeDraftId: string | null, listDrafts: readonly {id: string}[], detailDrafts: readonly {id: string}[]): string | null {
  if (activeDraftId === null) return null
  const openIds = new Set<string>()
  for (const d of listDrafts) openIds.add(d.id)
  for (const d of detailDrafts) openIds.add(d.id)
  return openIds.has(activeDraftId) ? activeDraftId : null
}

export function restoreErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message !== '') return err.message
  return fallback
}

export function MemberSessions(props: MemberSessionsProps): ReactElement {
  const {store, t} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [kindFilter, setKindFilter] = useState<SessionKindFilter>('all')
  const [restoringSlug, setRestoringSlug] = useState<string | null>(null)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  useEffect(() => {
    void store.ensureSessionBindings()
    void store.ensureDraftsList()
    void store.ensureOverview()
    void store.ensureMember(props.tmSlug)
  }, [store, props.tmSlug])

  const memberDetail = snap.memberDetails[props.tmSlug]?.data ?? null
  const overviewSummary = snap.overview?.teammates.find(m => m.slug === props.tmSlug)
  const summary = memberDetail?.summary ?? overviewSummary
  const memberTitle = summary?.title ?? props.tmSlug
  const memberHue = summary?.hue ?? 'mist'
  const detailDrafts = memberDetail?.openDrafts ?? []
  const allRows = mergeMemberSessions(snap.sessionBindings, props.liveSessions, props.tmSlug)
  const rows = filterSessionsByKind(allRows, kindFilter)
  const counts = countMemberSessions(allRows)
  const now = Date.now()

  const handleBack = (): void => {
    props.onBack()
  }
  const handleStartTraining = (): void => {
    props.onStartTraining()
  }
  const handleStartChat = (): void => {
    props.onStartChat()
  }
  const handleKindChange = (value: SessionKindFilter): void => {
    setKindFilter(value)
  }
  const handleFilterKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = nextTabKey(KIND_FILTERS, kindFilter, event.key)
    if (next === null) return
    event.preventDefault()
    setKindFilter(next)
    event.currentTarget.querySelectorAll('button').item(KIND_FILTERS.indexOf(next)).focus()
  }
  const handleRetryBindings = (): void => {
    void store.ensureSessionBindings(true)
  }
  const handleOpenVersions = (): void => {
    props.onOpenVersions()
  }
  const openRow = (row: MergedSessionRow): void => {
    switch (row.kind) {
      case 'training':
        props.onOpenWorkbench(row.sessionId)
        return
      case 'chat':
        props.onOpenNative(row.sessionId)
        break
    }
  }

  const doRestore = async (slug: string): Promise<void> => {
    setRestoreError(null)
    setRestoringSlug(slug)
    try {
      await store.restoreMember(slug)
      await store.ensureSessionBindings(true)
    } catch (err: unknown) {
      setRestoreError(restoreErrorMessage(err, t('action.restoreTeammate')))
    } finally {
      setRestoringSlug(null)
    }
  }

  const kindOptions: ReadonlyArray<{value: SessionKindFilter; label: string; count: number}> = [
    {value: 'all', label: t('sessions.kindAll'), count: counts.total},
    {value: 'training', label: t('sessions.kindTraining'), count: counts.training},
    {value: 'chat', label: t('sessions.kindChat'), count: counts.chat},
  ]

  return (
    <div className={css.sessionsPage} style={hueVars(memberHue)} data-testid="member-sessions">
      <section className={css.headerCard}>
        <div className={css.topBar}>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} onClick={handleBack}>
            <Icon name="arrowLeft" size={14} />
            <span>{t('common.back')}</span>
          </button>
          <span className={css.crumb}>{t('member.sessions')}</span>
        </div>
        <div className={css.heroRow}>
          <Avatar slug={props.tmSlug} hue={memberHue} title={memberTitle} size={48} />
          <div className={css.heroInfo}>
            <h2 className={css.memberTitle} data-testid="member-sessions-title">
              {memberTitle}
            </h2>
            <div className={css.metaRow}>
              {summary !== undefined ? (
                <span className={base.pill} data-testid="member-version">
                  {summary.version}
                </span>
              ) : null}
              <span className={css.mutedMeta} data-testid="session-counts">{`${counts.training} ${t('kind.training')} · ${counts.chat} ${t('kind.chat')}`}</span>
            </div>
          </div>
          <div className={css.headerActions}>
            <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`} onClick={handleStartTraining}>
              <Icon name="training" size={15} />
              <span>{t('sessions.newTraining')}</span>
            </button>
            <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnMd}`} onClick={handleStartChat}>
              <Icon name="chat" size={15} />
              <span>{t('sessions.newChat')}</span>
            </button>
          </div>
        </div>
        <div className={css.filterBar} data-testid="kind-filter" role="group" aria-label={t('common.filter')} onKeyDown={handleFilterKeyDown}>
          <SegPills value={kindFilter} options={kindOptions} onChange={handleKindChange} ariaLabel={t('common.filter')} />
        </div>
      </section>

      {restoreError !== null ? (
        <div role="alert" className={css.errorBanner} data-testid="restore-error">
          <Icon name="warning" size={15} />
          <span>{restoreError}</span>
        </div>
      ) : null}

      {snap.sessionBindingsError !== null ? (
        <div role="alert" className={css.errorBanner} data-testid="bindings-error">
          <Icon name="warning" size={15} />
          <span>{snap.sessionBindingsError}</span>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} onClick={handleRetryBindings}>
            {t('common.retry')}
          </button>
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className={css.emptyBox} data-testid="sessions-empty">
          {t('sessions.empty')}
        </div>
      ) : (
        <ul className={css.list}>
          {rows.map(row => {
            const linkedDraftId = resolveLinkedDraftId(row.activeDraftId, snap.draftsList.items, detailDrafts)
            const activityAt = Math.max(row.lastActivityAt, props.liveSessions.get(row.sessionId)?.updatedAt ?? 0)
            return (
              <li key={row.sessionId} className={css.row} data-session-id={row.sessionId}>
                <div className={css.rowMain}>
                  <div className={css.rowTop}>
                    <span className={css.kindBadge}>
                      <Icon name={row.kind === 'training' ? 'training' : 'chat'} size={14} />
                      <Tag tone={row.kind === 'training' ? 'hue' : 'neutral'}>{sessionKindLabel(t, row.kind)}</Tag>
                    </span>
                    {row.running ? (
                      <span className={`${css.statusDot} ${css.statusDotLive}`} data-testid="running-dot" />
                    ) : (
                      <span className={`${css.statusDot} ${css.statusDotIdle}`} data-testid="idle-dot" />
                    )}
                    <span className={css.relTime}>{sessionRelativeTime(t, activityAt, now)}</span>
                    {row.memberDeleted ? <Tag tone="neutral">{t('sessions.memberDeleted')}</Tag> : null}
                  </div>
                  <button
                    type="button"
                    className={css.rowTitleBtn}
                    onClick={() => {
                      openRow(row)
                    }}
                  >
                    {row.title}
                  </button>
                  <div className={css.rowMeta}>
                    {linkedDraftId !== null ? (
                      <button
                        type="button"
                        className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                        onClick={() => {
                          props.onOpenDraft(linkedDraftId)
                        }}
                      >
                        <Icon name="link" size={13} />
                        <span>{t('sessions.linkedDraft')}</span>
                      </button>
                    ) : row.acceptedVersions.length > 0 ? (
                      <div className={css.versionChips} role="group" aria-label={t('sessions.producedVersions')}>
                        <span className={css.mutedMeta}>{t('sessions.producedVersions')}</span>
                        {row.acceptedVersions.map(v => (
                          <button key={v} type="button" className={`${base.pill} ${css.versionChip}`} onClick={handleOpenVersions}>
                            {v}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <span className={css.mutedMeta}>{row.kind === 'training' ? t('sessions.noDraftYet') : t('sessions.nativeChatHint')}</span>
                    )}
                  </div>
                </div>
                <div className={css.rowActions}>
                  {row.memberDeleted ? (
                    <button
                      type="button"
                      className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
                      disabled={restoringSlug !== null}
                      onClick={() => {
                        void doRestore(row.tmSlug)
                      }}
                    >
                      <Icon name="refresh" size={13} />
                      <span>{t('sessions.restore')}</span>
                    </button>
                  ) : row.kind === 'training' ? (
                    <button
                      type="button"
                      className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
                      onClick={() => {
                        props.onOpenWorkbench(row.sessionId)
                      }}
                    >
                      <Icon name="play" size={13} />
                      <span>{t('sessions.continue')}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                      onClick={() => {
                        props.onOpenNative(row.sessionId)
                      }}
                    >
                      <Icon name="external" size={13} />
                      <span>{t('sessions.openNative')}</span>
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
