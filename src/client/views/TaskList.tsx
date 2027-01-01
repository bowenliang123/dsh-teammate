import {useRef, useState, useSyncExternalStore, type FormEvent, type ReactElement, type UIEvent} from 'react'
import type {HueKey} from '../../shared/constants'
import type {TaskInvocation} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import {formatRelativeTimeText, scoreTier} from '../format'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import {Popover, type PortalComp} from '../popover'
import type {TeamStore} from '../store'
import {Tag} from '../uiAtoms'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/tasks.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const SCORES: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const SKELETON_KEYS: readonly string[] = ['sk-a', 'sk-b', 'sk-c']
const SCROLL_THRESHOLD = 120

type ScoreTier = ReturnType<typeof scoreTier>
const TIER_CLASS: Record<ScoreTier, string> = {high: css.tierHigh, mid: css.tierMid, low: css.tierLow, none: css.tierNone}

export interface TaskListProps {
  store: TeamStore
  t: Translate
  items: readonly TaskInvocation[]
  total: number
  queryKey: string
  tmSlug?: string
  version?: string
  portal: PortalComp
  onOpenSession: (sessionId: string) => void
}

interface TaskCardProps {
  inv: TaskInvocation
  store: TeamStore
  t: Translate
  portal: PortalComp
  onOpenSession: (sessionId: string) => void
  memberTitle: string
  memberHue: HueKey
}

export function shouldLoadMore(scrollTop: number, scrollHeight: number, clientHeight: number, hasMore: boolean): boolean {
  return hasMore && scrollHeight - scrollTop - clientHeight < SCROLL_THRESHOLD
}

export function taskQueryKey(prefix: string, version?: string | null): string {
  return `${prefix}:${version ?? ''}`
}

export function buildTaskReq(tmSlug?: string, version?: string): {tmSlug?: string; version?: string} {
  return {...(tmSlug !== undefined ? {tmSlug} : {}), ...(version !== undefined ? {version} : {})}
}

export function effectiveTaskScore(inv: Pick<TaskInvocation, 'agentScore' | 'userScore'>): number | null {
  return inv.userScore ?? inv.agentScore
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`
  return `${count}`
}

export function formatDurationMs(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1_000)}s`
}

export function formatDelta(delta: number | null): string {
  if (delta === null) return '—'
  return delta > 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1)
}

export function deltaTone(delta: number | null): 'pos' | 'neg' | 'none' {
  if (delta === null || delta === 0) return 'none'
  return delta > 0 ? 'pos' : 'neg'
}

export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  return fallback
}

export function relativeTimeText(t: Translate, ts: number, now: number): string {
  return formatRelativeTimeText(t, ts, now)
}

function TaskCard(props: TaskCardProps): ReactElement {
  const {inv, store, t} = props
  const [rateOpen, setRateOpen] = useState(false)
  const [comment, setComment] = useState('')
  const rateBtnRef = useRef<HTMLButtonElement | null>(null)
  const score = effectiveTaskScore(inv)
  const tier = scoreTier(score)
  const scoreText = score === null ? '—' : score.toFixed(1)
  const scoreLabel = score === null ? t('task.unrated') : inv.userScore !== null ? t('task.scoreByUser') : t('task.scoreByMain')

  const handleToggleRate = (): void => {
    setRateOpen(!rateOpen)
  }
  const handleCloseRate = (): void => {
    setRateOpen(false)
  }
  const handleOpenSession = (): void => {
    props.onOpenSession(inv.rootSessionId)
  }
  const handleCommentChange = (e: FormEvent<HTMLInputElement>): void => {
    setComment(e.currentTarget.value)
  }
  const handleRate = async (value: number): Promise<void> => {
    try {
      const trimmed = comment.trim()
      await store.rateTask(inv.id, value, trimmed === '' ? undefined : trimmed)
      setRateOpen(false)
      setComment('')
    } catch (err) {
      store.pushNotice(errorMessage(err, t('task.rate')))
    }
  }

  return (
    <article className={css.taskCard} style={hueVars(props.memberHue)} data-task-id={inv.id}>
      <div className={css.cardTop}>
        <Avatar slug={inv.tmSlug} hue={props.memberHue} title={props.memberTitle} size={36} />
        <div className={css.cardHeadMain}>
          <h4 className={css.taskTitle}>{inv.taskSummary}</h4>
          <div className={css.metaRow}>
            <Tag tone="hue">{props.memberTitle}</Tag>
            <span className={`${base.pill} ${base.mono}`}>{inv.tmVersion}</span>
            <span className={`${css.monoMeta} ${base.mono}`}>{`#${inv.segment}`}</span>
            <span className={css.relTime}>{relativeTimeText(t, inv.startedAt, Date.now())}</span>
          </div>
        </div>
        <div className={css.cardHeadSide}>
          {inv.status !== 'completed' ? (
            <Tag tone={inv.status === 'running' ? 'live' : 'draft'} className={css.statusTag}>
              {inv.status === 'running' ? <span className={css.liveDot} /> : null}
              <span className={css.statusText}>{inv.status}</span>
            </Tag>
          ) : null}
          <div className={`${css.scoreBox} ${TIER_CLASS[tier]}`} data-tier={tier}>
            <span className={`${css.scoreNum} ${base.mono}`}>{scoreText}</span>
            <span className={css.scoreLabel}>{scoreLabel}</span>
          </div>
        </div>
      </div>
      {inv.metrics === null ? (
        <div className={css.metricsEmpty}>{'—'}</div>
      ) : (
        <div className={css.metricsRow}>
          <span className={css.metricChip}>
            <Icon name="clock" size={12} />
            <span className={base.mono}>{formatDurationMs(inv.metrics.durationMs)}</span>
          </span>
          <span className={css.metricChip}>
            <Icon name="sparkles" size={12} />
            <span className={base.mono}>{formatTokens(inv.metrics.inputTokens + inv.metrics.outputTokens)}</span>
          </span>
          <span className={css.metricChip}>{`${inv.metrics.turns} ${t('task.turnsUnit')}`}</span>
          <span className={css.metricChip}>
            <Icon name="tool" size={12} />
            <span className={base.mono}>{inv.metrics.toolCalls}</span>
          </span>
          <span className={css.metricChip}>
            <Icon name="chat" size={12} />
            <span className={base.mono}>{inv.metrics.llmCalls}</span>
          </span>
        </div>
      )}
      {inv.agentComment !== null ? (
        <p className={css.commentLine}>
          <strong className={css.commentLabel}>{t('task.scoreByMain')}</strong>
          {inv.agentComment}
        </p>
      ) : null}
      {inv.userComment !== null ? (
        <p className={css.commentLine}>
          <strong className={css.commentLabel}>{t('task.scoreByUser')}</strong>
          {inv.userComment}
        </p>
      ) : null}
      <div className={css.cardFooter}>
        <div className={css.actionGroup}>
          <button ref={rateBtnRef} type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} aria-expanded={rateOpen} onClick={handleToggleRate}>
            <Icon name="star" size={13} />
            <span>{inv.userScore !== null ? t('task.reRate') : t('task.rate')}</span>
          </button>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} onClick={handleOpenSession}>
            <Icon name="external" size={12} />
            <span>{t('task.openSession')}</span>
          </button>
        </div>
      </div>
      <Popover open={rateOpen} onClose={handleCloseRate} anchorRef={rateBtnRef} t={t} portal={props.portal} align="end" ariaLabel={t('task.ratingTitle')} className={css.rateMenu}>
        <div className={css.rateHead}>{t('task.ratingTitle')}</div>
        <input className={css.rateInput} type="text" value={comment} onInput={handleCommentChange} placeholder={t('change.reason')} aria-label={t('change.reason')} />
        <div className={css.rateGrid}>
          {SCORES.map(n => (
            <button
              key={n}
              type="button"
              className={css.rateBtn}
              data-score={n}
              onClick={() => {
                void handleRate(n)
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <div className={css.rateFoot}>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} onClick={handleCloseRate}>
            {t('common.cancel')}
          </button>
        </div>
      </Popover>
    </article>
  )
}

export function TaskList(props: TaskListProps): ReactElement {
  const {store, t} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const slice = snap.taskLists[props.queryKey]
  const loading = slice?.loading ?? false
  const loadingMore = slice?.loadingMore ?? false
  const sliceError = slice?.error ?? null
  const hasMore = slice?.hasMore ?? props.items.length < props.total
  const teammates = snap.overview === null ? [] : snap.overview.teammates

  const handleScroll = (e: UIEvent<HTMLDivElement>): void => {
    if (loading || loadingMore) return
    const el = e.currentTarget
    if (shouldLoadMore(el.scrollTop, el.scrollHeight, el.clientHeight, hasMore)) {
      void store.loadMoreTasks(props.queryKey, buildTaskReq(props.tmSlug, props.version))
    }
  }

  return (
    <div className={css.taskListWrap}>
      {sliceError !== null ? (
        <div role="alert" className={css.errorBox}>
          {sliceError}
        </div>
      ) : null}
      <div className={css.scrollBox} data-testid="task-scroll" onScroll={handleScroll}>
        {props.items.length === 0 ? (
          loading ? (
            <div className={css.cards} aria-busy="true">
              {SKELETON_KEYS.map(k => (
                <div key={k} className={css.skeletonCard} />
              ))}
            </div>
          ) : (
            <div className={css.emptyBox}>
              <Icon name="list" size={22} />
              <span>{t('task.empty')}</span>
            </div>
          )
        ) : (
          <div className={css.cards}>
            {props.items.map(inv => {
              const member = teammates.find(m => m.slug === inv.tmSlug)
              const memberTitle = member?.title ?? inv.tmSlug
              const memberHue = member?.hue ?? 'mist'
              return <TaskCard key={inv.id} inv={inv} store={store} t={t} portal={props.portal} onOpenSession={props.onOpenSession} memberTitle={memberTitle} memberHue={memberHue} />
            })}
          </div>
        )}
      </div>
      <div className={css.listFooter}>
        {loadingMore ? (
          <span className={css.footerStatus}>
            <Icon name="refresh" size={14} className={css.spin} />
            <span>{t('common.loadingMore')}</span>
          </span>
        ) : null}
        {!hasMore && props.items.length > 0 ? <span className={css.footerStatus}>{`${props.items.length} / ${props.total} ${t('task.tasksUnit')}`}</span> : null}
      </div>
    </div>
  )
}
