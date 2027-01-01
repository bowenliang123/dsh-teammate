import {useEffect, useMemo, useState, useSyncExternalStore, type ReactElement} from 'react'
import {cssMap} from '../cssMap'
import {buildSparkline} from '../format'
import type {Translate} from '../i18n'
import type {PortalComp} from '../popover'
import type {TeamStore} from '../store'
import {SegPills, Tag} from '../uiAtoms'
import {TaskList, taskQueryKey} from './TaskList'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/tasks.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

export interface TasksTabProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  tmSlug: string
  currentVersion: string
  onOpenSession: (id: string) => void
}

export function TasksTab(props: TasksTabProps): ReactElement {
  const {store, t} = props
  const [versionFilter, setVersionFilter] = useState<string | null>(null)
  const queryKey = taskQueryKey(props.tmSlug, versionFilter)
  const req = useMemo<{tmSlug: string; version?: string}>(
    () => ({tmSlug: props.tmSlug, ...(versionFilter !== null && versionFilter !== '' ? {version: versionFilter} : {})}),
    [props.tmSlug, versionFilter],
  )
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const slice = snap.taskLists[queryKey]
  const stats = slice?.stats ?? null
  const sparkScores = stats?.sparkScores ?? []
  const avgVal = stats === null ? null : stats.avg
  const avgText = avgVal === null ? '—' : avgVal.toFixed(1)
  const taskCountText = stats === null ? '—' : `${stats.ratedCount}/${stats.taskCount}`
  const versions = stats?.versions ?? []
  const spark = buildSparkline(sparkScores, 148, 40)

  useEffect(() => {
    void store.ensureTasks(queryKey, req)
  }, [store, queryKey, req])

  const handleVersionChange = (value: string): void => {
    setVersionFilter(value === 'all' ? null : value)
  }

  return (
    <section className={css.sectionCard} data-testid="tasks-tab">
      <div className={css.sectionHead}>
        <div>
          <div className={css.eyebrow}>{props.tmSlug}</div>
          <h3 className={css.sectionTitle}>{t('detail.tabTasks')}</h3>
          <p className={css.sectionSub}>{t('task.trend')}</p>
        </div>
        <Tag tone="hue" className={base.mono}>{`${t('version.current')} ${props.currentVersion}`}</Tag>
      </div>
      <div className={css.statsRow}>
        <div className={css.avgBlock}>
          <span className={css.avgValue}>{avgText}</span>
          <span className={css.avgLabel}>{t('task.avgScore')}</span>
        </div>
        <div className={css.ratedBlock}>
          <span className={base.mono}>{taskCountText}</span>
          <span>{t('task.colTasks')}</span>
        </div>
        <div className={css.sparkBox}>
          {sparkScores.length >= 2 ? (
            <svg data-testid="tasks-spark-svg" className={css.sparkSvg} viewBox="0 0 148 40" role="img" aria-label={t('task.trend')}>
              <path className={css.sparkArea} d={spark.areaPath} />
              <path className={css.sparkLine} d={spark.linePath} />
              <circle className={css.sparkDot} cx={spark.lastX} cy={spark.lastY} r={2.6} />
            </svg>
          ) : (
            <div data-testid="tasks-spark-empty" className={css.sparkPlaceholder} role="img" aria-label={t('task.trend')} />
          )}
        </div>
      </div>
      <div className={css.filterRow}>
        <SegPills<string>
          ariaLabel={t('task.colVersion')}
          value={versionFilter ?? 'all'}
          onChange={handleVersionChange}
          options={[{value: 'all', label: t('common.all')}, ...versions.map(v => ({value: v, label: v}))]}
        />
        <span className={css.boardSubNote}>{`${t('common.filter')}: ${versionFilter ?? t('common.all')}`}</span>
      </div>
      <TaskList
        store={store}
        t={t}
        items={slice?.items ?? []}
        total={slice?.total ?? 0}
        queryKey={queryKey}
        tmSlug={props.tmSlug}
        {...(versionFilter !== null && versionFilter !== '' ? {version: versionFilter} : {})}
        portal={props.portal}
        onOpenSession={props.onOpenSession}
      />
    </section>
  )
}
