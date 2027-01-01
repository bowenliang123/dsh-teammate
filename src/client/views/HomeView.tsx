import {useEffect, useRef, useState, useSyncExternalStore, type ReactElement} from 'react'
import {LIMITS} from '../../shared/constants'
import {Avatar, hueVars} from '../avatar'
import {messageOf} from '../components/ConfirmModal'
import {loadUploadZipBytes} from '../components/TopBar'
import {cssMap} from '../cssMap'
import {buildSparkline, filterRoster, formatRelativeTimeText, scoreTier} from '../format'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import {Popover, type PortalComp} from '../popover'
import type {FlowDeps} from '../sessionFlows'
import type {TeamStore} from '../store'
import {SegPills, Tag} from '../uiAtoms'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/home.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

type RosterFilter = 'all' | 'draft' | 'high'
type ScoreTier = ReturnType<typeof scoreTier>

const TIER_CLASS: Record<ScoreTier, string> = {high: css.tierHigh, mid: css.tierMid, low: css.tierLow, none: css.tierNone}
const SKELETON_KEYS: readonly string[] = ['h-sk-1', 'h-sk-2', 'h-sk-3', 'h-sk-4']

export interface HomeViewProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  flows: FlowDeps
  onOpenCreate: (tab: 'guide' | 'quick' | 'import') => void
  onOpenMember: (slug: string) => void
  onOpenDraft: (draftId: string) => void
  onOpenBoard?: () => void
  onImportZipBytes?: (bytes: Uint8Array) => Promise<void>
}

export function formatSignedDelta(delta: number | null): string {
  if (delta === null) return '—'
  return delta > 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1)
}

export function homeRelTime(t: Translate, ts: number, now: number): string {
  return formatRelativeTimeText(t, ts, now)
}

function deltaClassName(delta: number | null): string {
  if (delta === null || delta === 0) return css.deltaFlat
  return delta > 0 ? css.deltaUp : css.deltaDown
}

function renderSparkline(scores: readonly number[], label: string): ReactElement {
  const spark = buildSparkline(scores, 132, 38)
  if (spark.linePath === '') {
    return (
      <div className={css.sparkPlaceholder} role="img" aria-label={label}>
        <span className={css.sparkPlaceholderLine} />
      </div>
    )
  }
  return (
    <svg className={css.sparkSvg} viewBox="0 0 132 38" role="img" aria-label={label}>
      <path className={css.sparkArea} d={spark.areaPath} />
      <path className={css.sparkLine} d={spark.linePath} />
      <circle className={css.sparkDot} cx={spark.lastX} cy={spark.lastY} r={2.6} />
    </svg>
  )
}

function memberScoreLabel(avg: number | null): string {
  return avg === null ? '—' : avg.toFixed(1)
}

export function HomeView(props: HomeViewProps): ReactElement {
  const {store, t} = props
  const [rosterFilter, setRosterFilter] = useState<RosterFilter>('all')
  const [importOpen, setImportOpen] = useState(false)
  const importBtnRef = useRef<HTMLButtonElement | null>(null)
  const zipInputRef = useRef<HTMLInputElement | null>(null)
  const rosterRef = useRef<HTMLElement | null>(null)
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const overview = snap.overview
  const stats = overview?.stats ?? null
  const roster = overview === null ? [] : filterRoster(overview.teammates, rosterFilter)
  const weightedAvg = stats === null ? null : stats.weightedAvg
  const weightedText = weightedAvg === null ? '—' : weightedAvg.toFixed(1)

  useEffect(() => {
    void store.ensureOverview()
    void store.ensureDraftsList()
  }, [store])

  const handleGuideCreate = (): void => {
    props.onOpenCreate('guide')
  }
  const handleImportZipMenu = (): void => {
    setImportOpen(false)
    zipInputRef.current?.click()
  }
  const handleImportHostMenu = (): void => {
    setImportOpen(false)
    props.onOpenCreate('import')
  }
  const closeImportPopover = (): void => {
    setImportOpen(false)
  }
  const handleToggleImportMenu = (): void => {
    setImportOpen(prev => !prev)
  }
  const handleScrollToRoster = (): void => {
    const el = rosterRef.current
    if (el !== null) el.scrollIntoView({block: 'start'})
  }
  const handleStatDrafts = (): void => {
    handleGoInbox()
  }
  const handleStatTasks = (): void => {
    handleOpenBoard()
  }
  const handleHomeZipChange = async (input: HTMLInputElement): Promise<void> => {
    const files = Array.from(input.files ?? [])
    if (files.length === 0) return
    try {
      const bytes = await loadUploadZipBytes(files, 'zip', LIMITS.maxZipBytes)
      if (props.onImportZipBytes !== undefined) await props.onImportZipBytes(bytes)
    } catch (err: unknown) {
      store.pushNotice(messageOf(err))
    } finally {
      input.value = ''
    }
  }
  const handleZipInputChange = (event: {currentTarget: HTMLInputElement}): void => {
    void handleHomeZipChange(event.currentTarget)
  }
  const handleOpenBoard = (): void => {
    if (props.onOpenBoard !== undefined) props.onOpenBoard()
    store.dispatchSelection({type: 'navFeature', view: 'board'})
  }
  const handleGoInbox = (): void => {
    store.dispatchSelection({type: 'navFeature', view: 'drafts'})
  }
  const handleRetryOverview = (): void => {
    void store.ensureOverview(true)
  }
  const handleFilterChange = (value: RosterFilter): void => {
    setRosterFilter(value)
  }
  const handleTopTask = (slug: string): void => {
    store.dispatchSelection({type: 'selectMember', memberId: slug, tab: 'tasks', hasDrafts: false})
  }

  return (
    <div className={css.homeWrap}>
      <section className={css.hero}>
        <div className={css.heroGlow} />
        <div className={css.heroContent}>
          <div className={css.eyebrowRow}>
            <span className={css.eyebrowDot} />
            <span className={base.eyebrow}>{t('home.eyebrow')}</span>
          </div>
          <h1 className={css.heroTitle}>{t('home.heroTitle')}</h1>
          <p className={css.heroSub}>{t('home.subtitle')}</p>
          <div className={css.heroActions}>
            <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`} data-testid="home-hero-guide" onClick={handleGuideCreate}>
              <Icon name="sparkles" size={14} />
              <span>{t('action.guidedCreate')}</span>
            </button>
            <div className={css.importWrap}>
              <button
                ref={importBtnRef}
                type="button"
                className={`${base.btn} ${base.btnOutline} ${base.btnMd}`}
                data-testid="home-hero-import"
                aria-haspopup="menu"
                aria-expanded={importOpen}
                onClick={handleToggleImportMenu}
              >
                <Icon name="download" size={14} />
                <span>{t('create.tabImport')}</span>
                <Icon name="chevronDown" size={12} />
              </button>
              <Popover open={importOpen} onClose={closeImportPopover} anchorRef={importBtnRef} align="start" portal={props.portal} ariaLabel={t('create.tabImport')}>
                <button type="button" role="menuitem" className={css.menuItemWide} data-testid="home-import-zip-item" onClick={handleImportZipMenu}>
                  <Icon name="upload" size={13} />
                  <span>{t('action.importZip')}</span>
                </button>
                <button type="button" role="menuitem" className={css.menuItemWide} data-testid="home-import-host-item" onClick={handleImportHostMenu}>
                  <Icon name="file" size={13} />
                  <span>{t('action.importHostFolder')}</span>
                </button>
              </Popover>
            </div>
            {stats !== null && stats.draftBatchCount > 0 ? (
              <button type="button" className={`${base.btn} ${css.heroGhostBtn} ${base.btnMd}`} data-testid="home-hero-drafts" onClick={handleGoInbox}>
                <span>{`${t('common.review')} (${stats.draftBatchCount})`}</span>
                <Icon name="chevronRight" size={13} />
              </button>
            ) : null}
            <input ref={zipInputRef} type="file" accept=".zip,application/zip" className={css.hiddenFileInput} data-testid="home-zip-input" onChange={handleZipInputChange} />
          </div>
        </div>
        <div className={css.heroCountCard}>
          <span className={`${css.heroCountNum} ${base.mono}`}>{stats === null ? '—' : stats.teammateCount}</span>
          <span className={css.heroCountLabel}>{t('home.bigCountUnit')}</span>
          <div className={css.avatarStack}>
            {(overview?.teammates ?? []).slice(0, 7).map(m => (
              <span key={m.slug} className={css.avatarStackItem}>
                <Avatar slug={m.slug} hue={m.hue} title={m.title} size={28} />
              </span>
            ))}
          </div>
          <span className={css.heroCountMeta}>{stats === null ? '—' : `${stats.draftBatchCount} ${t('draft.draftsUnit')}`}</span>
        </div>
      </section>

      {overview === null ? (
        <div className={css.loadingWrap}>
          {snap.overviewError !== null ? (
            <div role="alert" className={css.errorBanner}>
              <Icon name="warning" size={16} />
              <span className={css.errorText}>{snap.overviewError}</span>
              <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="home-retry" onClick={handleRetryOverview}>
                {t('common.retry')}
              </button>
            </div>
          ) : null}
          <div className={css.skeletonGrid} aria-busy="true">
            {SKELETON_KEYS.map(k => (
              <div key={k} className={css.skeletonCard} />
            ))}
          </div>
        </div>
      ) : (
        <div className={css.bodyStack}>
          <section className={css.statsGrid} aria-label={t('home.statAvgScore')}>
            <button type="button" className={`${css.statCard} ${css.statCardMist} ${css.statCardBtn}`} data-testid="home-stat-teammates" style={hueVars('mist')} onClick={handleScrollToRoster}>
              <div className={css.statTop}>
                <span className={base.eyebrow}>{t('home.statTeammates')}</span>
                <span className={css.accentDot} />
              </div>
              <div className={`${css.statValue} ${base.mono}`}>{stats?.teammateCount ?? 0}</div>
              <div className={css.statFoot}>{t('home.bigCountUnit')}</div>
            </button>
            <button type="button" className={`${css.statCard} ${css.statCardGold} ${css.statCardBtn}`} data-testid="home-stat-drafts" style={hueVars('terracotta')} onClick={handleStatDrafts}>
              <div className={css.statTop}>
                <span className={base.eyebrow}>{t('home.statDrafts')}</span>
                <span className={css.accentDot} />
              </div>
              <div className={`${css.statValue} ${base.mono}`}>{stats?.draftBatchCount ?? 0}</div>
              <div className={css.statFoot}>{`${stats?.draftItemCount ?? 0} ${t('draft.itemsUnit')}`}</div>
            </button>
            <button type="button" className={`${css.statCard} ${css.statCardCeladon} ${css.statCardBtn}`} data-testid="home-stat-tasks" style={hueVars('celadon')} onClick={handleStatTasks}>
              <div className={css.statTop}>
                <span className={base.eyebrow}>{t('home.statTasks')}</span>
                <span className={css.accentDot} />
              </div>
              <div className={`${css.statValue} ${base.mono}`}>{stats?.totalTaskCount ?? 0}</div>
              <div className={css.statFoot}>{`${stats?.ratedTaskCount ?? 0} ${t('task.tasksUnit')}`}</div>
            </button>
            <button type="button" className={`${css.statCard} ${css.statCardIris} ${css.statCardBtn}`} data-testid="home-stat-avg" style={hueVars('iris')} onClick={handleOpenBoard}>
              <div className={css.statTop}>
                <span className={base.eyebrow}>{t('home.statAvgScore')}</span>
                <span className={css.accentDot} />
              </div>
              <div className={css.avgStatRow}>
                <div className={`${css.statValue} ${base.mono}`}>{weightedText}</div>
                {renderSparkline(stats?.sparkScores ?? [], t('task.trend'))}
              </div>
              <div className={css.statFoot}>{t('home.statWeightedNote')}</div>
            </button>
          </section>

          <section ref={rosterRef} className={css.panel} data-testid="home-roster-section">
            <div className={css.panelHead}>
              <div>
                <div className={base.eyebrow}>{t('nav.teammates')}</div>
                <h2 className={css.panelTitle}>{t('home.rosterTitle')}</h2>
              </div>
              <SegPills<RosterFilter>
                ariaLabel={t('common.filter')}
                value={rosterFilter}
                onChange={handleFilterChange}
                options={[
                  {value: 'all', label: t('common.all')},
                  {value: 'draft', label: t('home.filterDraft')},
                  {value: 'high', label: t('home.filterHigh')},
                ]}
              />
            </div>
            {roster.length === 0 ? (
              <div className={css.emptyBox}>{t('home.noRosterMatch')}</div>
            ) : (
              <div data-testid="home-roster-grid" className={css.rosterGrid}>
                {roster.map(m => (
                  <button
                    key={m.slug}
                    type="button"
                    className={css.memberCard}
                    style={hueVars(m.hue)}
                    onClick={() => {
                      props.onOpenMember(m.slug)
                    }}
                  >
                    <span className={css.memberCardTop}>
                      <Avatar slug={m.slug} hue={m.hue} title={m.title} size={44} />
                      <span className={css.memberAvg}>
                        <span className={`${css.memberAvgNum} ${base.mono}`}>{memberScoreLabel(m.avg)}</span>
                        <span className={css.memberAvgLabel}>{t('task.avgScore')}</span>
                      </span>
                    </span>
                    <span className={css.memberTitle}>{m.title}</span>
                    <span className={css.memberMeta}>
                      <span className={css.monoPill}>{m.version}</span>
                      {m.openDraftCount > 0 ? <Tag tone="draft">{`${m.openDraftCount} ${t('draft.draftsUnit')}`}</Tag> : null}
                    </span>
                    <span className={css.memberSummary}>{m.summary}</span>
                    {m.tags.length > 0 ? (
                      <span className={css.tagRow}>
                        {m.tags.slice(0, 3).map(tag => (
                          <span key={tag} className={css.tagChip}>
                            {tag}
                          </span>
                        ))}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className={css.panel}>
            <div className={css.panelHead}>
              <div>
                <div className={base.eyebrow}>{t('nav.board')}</div>
                <h2 className={css.panelTitle}>{t('task.versionCompare')}</h2>
                <p className={css.panelSub}>{t('task.boardSubtitle')}</p>
              </div>
              <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="home-open-board" onClick={handleOpenBoard}>
                <Icon name="grid" size={13} />
                <span>{t('task.versionCompare')}</span>
              </button>
            </div>
            {overview.boardRows.length === 0 ? (
              <div className={css.emptyBox}>{t('task.empty')}</div>
            ) : (
              <div className={css.boardPreview}>
                {overview.boardRows.map(row => (
                  <button
                    key={row.slug}
                    type="button"
                    className={css.boardPreviewRow}
                    style={hueVars(row.hue)}
                    onClick={() => {
                      props.onOpenMember(row.slug)
                    }}
                  >
                    <span className={css.boardMember}>
                      <Avatar slug={row.slug} hue={row.hue} title={row.title} size={28} />
                      <span className={css.boardMemberName}>{row.title}</span>
                    </span>
                    <span className={css.monoPill}>{row.version}</span>
                    <span className={`${css.boardAvg} ${base.mono}`}>{memberScoreLabel(row.avg)}</span>
                    <span className={css.deltaCell}>
                      <span className={`${css.deltaVal} ${base.mono} ${deltaClassName(row.delta)}`}>{formatSignedDelta(row.delta)}</span>
                      <span className={css.deltaSub}>{t('task.deltaVsPrev')}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <div className={css.bottomGrid}>
            <section className={css.panel}>
              <div className={css.panelHead}>
                <h2 className={css.panelTitle}>{t('home.recentDrafts')}</h2>
                <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="home-go-inbox" onClick={handleGoInbox}>
                  {t('home.goInbox')}
                </button>
              </div>
              {overview.recentDrafts.length === 0 ? (
                <div className={css.emptyBox}>{t('home.allDraftsReviewed')}</div>
              ) : (
                <div className={css.draftList}>
                  {overview.recentDrafts.map(d => (
                    <button
                      key={d.id}
                      type="button"
                      className={css.draftRow}
                      onClick={() => {
                        props.onOpenDraft(d.id)
                      }}
                    >
                      <span className={css.draftRowTop}>
                        <Tag tone={d.kind === 'train' ? 'live' : 'neutral'}>{d.kind === 'train' ? t('kind.training') : t('kind.draft')}</Tag>
                        <span className={css.draftTitle}>{d.title}</span>
                      </span>
                      <span className={css.draftMeta}>
                        <span>{d.memberTitle}</span>
                        <span className={base.mono}>{d.baseVersion ?? '—'}</span>
                        <span className={`${css.diffAdd} ${base.mono}`}>{`+${d.added}`}</span>
                        <span className={`${css.diffDel} ${base.mono}`}>{`-${d.removed}`}</span>
                        <span className={css.relTime}>{homeRelTime(t, d.updatedAt, Date.now())}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>

            <section className={css.panel}>
              <div className={css.panelHead}>
                <h2 className={css.panelTitle}>{t('home.topTasks')}</h2>
                <span className={css.monoPill}>{t('home.statWeightedNote')}</span>
              </div>
              {overview.topTasks.length === 0 ? (
                <div className={css.emptyBox}>{t('task.empty')}</div>
              ) : (
                <div className={css.topTaskList}>
                  {overview.topTasks.map(task => {
                    const tsScore = task.userScore ?? task.agentScore
                    return (
                      <button
                        key={task.id}
                        type="button"
                        className={css.topTaskRow}
                        onClick={() => {
                          handleTopTask(task.tmSlug)
                        }}
                      >
                        <span className={`${css.topScore} ${TIER_CLASS[scoreTier(tsScore)]} ${base.mono}`}>{tsScore === null ? '—' : tsScore.toFixed(1)}</span>
                        <span className={css.topTaskBody}>
                          <span className={css.draftTitle}>{task.taskSummary}</span>
                          <span className={css.draftMeta}>
                            <span>{task.tmSlug}</span>
                            <span className={css.monoPill}>{task.tmVersion}</span>
                            {tsScore !== null ? <span>{task.userScore !== null ? t('task.scoreByUser') : t('task.scoreByMain')}</span> : null}
                          </span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  )
}
