import {useEffect, useMemo, useState, useSyncExternalStore, type ReactElement} from 'react'
import {Avatar, hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import type {PortalComp} from '../popover'
import type {TeamStore} from '../store'
import {SegPills} from '../uiAtoms'
import {TaskList, deltaTone, formatDelta, taskQueryKey} from './TaskList'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/tasks.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const ROW_SKELETONS: readonly string[] = ['br-sk-1', 'br-sk-2', 'br-sk-3']

export interface TaskBoardProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  onOpenSession: (id: string) => void
  onOpenMember?: (slug: string) => void
}

function deltaTextClass(delta: number | null): string {
  const tone = deltaTone(delta)
  if (tone === 'pos') return css.deltaPos
  if (tone === 'neg') return css.deltaNeg
  return css.deltaNone
}

function deltaBarClass(delta: number | null): string {
  const tone = deltaTone(delta)
  if (tone === 'pos') return css.barPos
  if (tone === 'neg') return css.barNeg
  return css.barNone
}

export function deltaBarWidth(delta: number | null): string {
  const pct = delta === null ? 0 : Math.min(100, Math.round(Math.abs(delta) * 25))
  return `${pct}%`
}

export function TaskBoard(props: TaskBoardProps): ReactElement {
  const {store, t} = props
  const [memberFilter, setMemberFilter] = useState<string | undefined>(undefined)
  const queryKey = taskQueryKey('board', memberFilter)
  const req = useMemo<{tmSlug?: string}>(() => (memberFilter !== undefined ? {tmSlug: memberFilter} : {}), [memberFilter])
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const overview = snap.overview
  const slice = snap.taskLists[queryKey]
  const boardRows = overview?.boardRows ?? []
  const teammates = overview?.teammates ?? []

  useEffect(() => {
    void store.ensureOverview()
  }, [store])
  useEffect(() => {
    void store.ensureTasks(queryKey, req)
  }, [store, queryKey, req])

  const handleRetry = (): void => {
    void store.ensureOverview(true)
  }
  const handleMemberFilter = (value: string): void => {
    setMemberFilter(value === 'all' ? undefined : value)
  }
  const handleRowClick = (slug: string): void => {
    if (props.onOpenMember !== undefined) {
      props.onOpenMember(slug)
      return
    }
    store.dispatchSelection({type: 'selectMember', memberId: slug, tab: 'training', hasDrafts: false})
  }

  return (
    <div className={css.sectionCard} data-testid="task-board" style={hueVars('mist')}>
      <div className={css.sectionHead}>
        <div>
          <div className={css.eyebrow}>{t('nav.board')}</div>
          <h2 className={css.sectionTitle}>{t('task.boardTitle')}</h2>
          <p className={css.sectionSub}>{t('task.boardSubtitle')}</p>
        </div>
      </div>

      {overview === null && snap.overviewError !== null ? (
        <div role="alert" className={css.errorBox}>
          <div>{snap.overviewError}</div>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} onClick={handleRetry}>
            {t('common.retry')}
          </button>
        </div>
      ) : null}

      <div className={css.boardTable}>
        <div className={css.boardHead}>
          <span>{t('task.colMember')}</span>
          <span>{t('task.colVersion')}</span>
          <span>{t('task.colAvgScore')}</span>
          <span>{t('task.colTasks')}</span>
          <span>{t('task.colDelta')}</span>
        </div>
        {overview === null ? (
          <div aria-busy="true">
            {ROW_SKELETONS.map(k => (
              <div key={k} className={css.skeletonRow} />
            ))}
          </div>
        ) : boardRows.length === 0 ? (
          <div className={css.boardEmpty}>{t('task.empty')}</div>
        ) : (
          boardRows.map(row => (
            <button
              key={row.slug}
              type="button"
              className={css.boardRowBtn}
              style={hueVars(row.hue)}
              onClick={() => {
                handleRowClick(row.slug)
              }}
            >
              <span className={css.memberCell}>
                <Avatar slug={row.slug} hue={row.hue} title={row.title} size={32} />
                <span className={css.memberCellText}>
                  <span className={css.memberName}>{row.title}</span>
                  <span className={css.memberSub}>{row.slug}</span>
                </span>
              </span>
              <span className={css.verPill}>{row.version}</span>
              <span className={css.avgCell}>{row.avg === null ? '—' : row.avg.toFixed(1)}</span>
              <span className={css.tasksCell}>{`${row.ratedCount}/${row.taskCount}`}</span>
              <span className={css.deltaWrap}>
                <span className={`${css.deltaBadge} ${deltaTextClass(row.delta)}`}>{formatDelta(row.delta)}</span>
                <span className={css.deltaBar}>
                  <span className={`${css.deltaBarFill} ${deltaBarClass(row.delta)}`} style={{width: deltaBarWidth(row.delta)}} />
                </span>
              </span>
            </button>
          ))
        )}
      </div>

      <div className={css.filterRow}>
        <SegPills<string>
          ariaLabel={t('common.filter')}
          value={memberFilter ?? 'all'}
          onChange={handleMemberFilter}
          options={[{value: 'all', label: t('common.all')}, ...teammates.map(m => ({value: m.slug, label: m.title}))]}
        />
        <span className={css.boardSubNote}>{t('task.versionCompare')}</span>
      </div>

      <div className={css.boardHead}>
        <div className={css.sectionTitle}>{t('task.allTeamTasks')}</div>
      </div>
      <TaskList
        store={store}
        t={t}
        items={slice?.items ?? []}
        total={slice?.total ?? 0}
        queryKey={queryKey}
        {...(memberFilter !== undefined ? {tmSlug: memberFilter} : {})}
        portal={props.portal}
        onOpenSession={props.onOpenSession}
      />
      <div className={css.boardSubNote}>
        <Icon name="info" size={12} />
        {` ${t('task.colDelta')}: ${t('task.deltaVsPrev')}`}
      </div>
    </div>
  )
}
