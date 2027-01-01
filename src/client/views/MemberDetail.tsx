import {useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement} from 'react'
import {CLIENT_ROUTES} from '../../shared/constants'
import type {FileDiffDto, MemberDetailDto, ResourceKind} from '../../shared/types'
import type {ClientApi} from '../api'
import {Avatar, hueVars} from '../avatar'
import {ExportModal} from '../components/AcceptExportModals'
import {ConfirmModal} from '../components/ConfirmModal'
import {cssMap} from '../cssMap'
import {copyText} from '../dom'
import {makePackageImageResolver, nextTabKey} from '../format'
import type {Translate} from '../i18n'
import {Icon, type IconName} from '../icons'
import {DefaultPortal, Popover} from '../popover'
import type {MemberTab} from '../selection'
import {openSessionByKind, startChatFlow, startTrainingFlow, type FlowDeps} from '../sessionFlows'
import type {TeamStore} from '../store'
import {Tag, TmMarkdown} from '../uiAtoms'
import type {LiveSessionLike} from './MemberSessions'
import {TasksTab} from './TasksTab'
import {TrainingRecords} from './TrainingRecords'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/team.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const IMAGE_TARGET_RE = /\.(?:png|jpe?g|gif|webp|svg|avif|ico)$/i
const TAB_KEYS: readonly MemberTab[] = ['resume', 'training', 'tasks']
const TAB_ITEMS: ReadonlyArray<{value: MemberTab; labelKey: string}> = [
  {value: 'resume', labelKey: 'detail.tabResume'},
  {value: 'training', labelKey: 'detail.tabTraining'},
  {value: 'tasks', labelKey: 'detail.tabTasks'},
]

export interface MemberDetailProps {
  store: TeamStore
  t: Translate
  tmSlug: string
  flows: FlowDeps
  api: ClientApi
  liveSessions: ReadonlyMap<string, LiveSessionLike>
  onOpenMemberSessions: (slug: string) => void
  onLoadVersionDiff: (fromVersion: string) => Promise<{files: FileDiffDto[]}>
}

export function memberAvatarUrl(slug: string): string {
  return `${CLIENT_ROUTES.asset}?slug=${encodeURIComponent(slug)}&path=avatar.svg`
}

export function imagePathsForDetail(d: MemberDetailDto): string[] {
  return d.resources
    .filter(r => r.bundled && IMAGE_TARGET_RE.test(r.target))
    .map(r => r.target)
    .sort()
}

function resourceIcon(kind: ResourceKind): IconName {
  if (kind === 'url') return 'globe'
  if (kind === 'dir') return 'folder'
  return 'file'
}

export function MemberDetail(props: MemberDetailProps): ReactElement {
  const {store, t, tmSlug} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [exportOpen, setExportOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [openSections, setOpenSections] = useState<ReadonlySet<string>>(() => new Set<string>(['prompts']))
  const menuBtnRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    void store.ensureMember(tmSlug)
    void store.ensureOverview()
  }, [store, tmSlug])
  const detail = snap.memberDetails[tmSlug]?.data ?? null
  const summary = detail?.summary ?? snap.overview?.teammates.find(m => m.slug === tmSlug)

  if (summary === undefined) {
    return (
      <div className={css.detailWrap} data-testid="member-detail-skeleton" aria-busy="true">
        <div className={css.skeletonHero} />
        <div className={css.skeletonBody} />
      </div>
    )
  }

  const activeTab = snap.selection.tab
  const doTrain = async (): Promise<void> => {
    try {
      const sessionId = await startTrainingFlow(props.flows, {tmSlug, title: `${summary.title} · ${t('kind.training')}`})
      store.dispatchSelection({type: 'openSessionView', sessionId, memberId: tmSlug})
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('sessions.newTraining'))
    }
  }
  const doChat = async (): Promise<void> => {
    try {
      const result = await startChatFlow(props.flows, {tmSlug, title: summary.title, prefillText: `${t('kind.chat')} · ${summary.title}`})
      if (result === 'no-prefill') store.pushNotice(t('notice.noPrefill'))
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('sessions.newChat'))
    }
  }
  const doDuplicate = async (): Promise<void> => {
    try {
      const res = await store.duplicateMember(tmSlug)
      store.dispatchSelection({type: 'selectMember', memberId: res.slug, hasDrafts: false})
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('action.duplicate'))
    }
  }
  const doCopyPath = async (): Promise<void> => {
    const ok = await copyText(detail?.packagePath ?? '')
    store.pushNotice(ok ? t('notice.copiedPath') : t('notice.copyFailed'))
  }
  const onTrainClick = (): void => {
    void doTrain()
  }
  const onChatClick = (): void => {
    void doChat()
  }
  const onSessionsClick = (): void => {
    props.onOpenMemberSessions(tmSlug)
  }
  const toggleMenu = (): void => {
    setMenuOpen(prev => !prev)
  }
  const closeMenu = (): void => {
    setMenuOpen(false)
  }
  const onExportClick = (): void => {
    setMenuOpen(false)
    setExportOpen(true)
  }
  const onDuplicateClick = (): void => {
    setMenuOpen(false)
    void doDuplicate()
  }
  const onCopyPathClick = (): void => {
    setMenuOpen(false)
    void doCopyPath()
  }
  const onDeleteClick = (): void => {
    setMenuOpen(false)
    setDeleteOpen(true)
  }
  const closeExport = (): void => {
    setExportOpen(false)
  }
  const closeDelete = (): void => {
    setDeleteOpen(false)
  }
  const confirmDelete = async (): Promise<void> => {
    await props.store.deleteMember(tmSlug)
    props.store.dispatchSelection({type: 'navFeature', view: 'home'})
    setDeleteOpen(false)
  }
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const next = nextTabKey(TAB_KEYS, activeTab, event.key)
    if (next === null) return
    event.preventDefault()
    store.dispatchSelection({type: 'setTab', tab: next})
  }
  const toggleSection = (id: string): void => {
    setOpenSections(prev => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })
  }
  const togglePrompts = (): void => {
    toggleSection('prompts')
  }
  const toggleContext = (): void => {
    toggleSection('context')
  }
  const toggleSkills = (): void => {
    toggleSection('skills')
  }
  const handleOpenTaskSession = (sessionId: string): void => {
    openSessionByKind(store, props.flows.uiWorkspace, sessionId, tmSlug)
  }
  const handleOpenDraftSession = (sessionId: string): void => {
    store.dispatchSelection({type: 'openSessionView', sessionId, memberId: tmSlug})
  }
  const handleContinueDraft = (draftId: string): void => {
    const draftSummary = detail?.openDrafts.find(d => d.id === draftId)
    if (draftSummary !== undefined && draftSummary.sourceSessionId !== null) {
      store.dispatchSelection({type: 'openSessionView', sessionId: draftSummary.sourceSessionId, memberId: tmSlug})
    } else {
      store.dispatchSelection({type: 'openDraftFocus', draftId})
    }
  }
  let tabBody: ReactElement
  if (activeTab === 'tasks') {
    tabBody = <TasksTab store={store} t={t} portal={DefaultPortal} tmSlug={tmSlug} currentVersion={summary.version} onOpenSession={handleOpenTaskSession} />
  } else if (detail === null) {
    tabBody = <div className={css.skeletonBody} data-testid="md-body-loading" aria-busy="true" />
  } else if (activeTab === 'training') {
    tabBody = (
      <TrainingRecords
        store={store}
        t={t}
        member={detail}
        onOpenSession={handleOpenDraftSession}
        onContinueDraft={handleContinueDraft}
        onStartTraining={onTrainClick}
        onLoadVersionDiff={props.onLoadVersionDiff}
      />
    )
  } else {
    tabBody = (
      <div className={css.resumeGrid} data-testid="md-resume-pane">
        <div className={css.resumeCard}>
          <TmMarkdown text={detail.resumeBody} t={t} resolveImage={makePackageImageResolver(tmSlug, imagePathsForDetail(detail))} />
        </div>
        <div className={css.rail}>
          <section className={css.sideCard}>
            <h3 className={css.sideTitle}>{t('detail.baseInfo')}</h3>
            <dl className={css.kvList}>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('detail.factVersion')}</dt>
                <dd className={`${css.kvVal} ${base.mono}`}>{detail.frontMatter.version}</dd>
              </div>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('create.titleLabel')}</dt>
                <dd className={css.kvValMono} title={detail.frontMatter.name}>
                  {detail.frontMatter.name}
                </dd>
              </div>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('detail.modelPref')}</dt>
                <dd className={css.kvVal}>{detail.frontMatter.model ?? '—'}</dd>
              </div>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('detail.reasoningEffort')}</dt>
                <dd className={css.kvVal}>{detail.frontMatter.reasoningEffort ?? '—'}</dd>
              </div>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('create.hueLabel')}</dt>
                <dd className={css.kvVal}>{t(`hue.${summary.hue}`)}</dd>
              </div>
              <div className={css.kvRow}>
                <dt className={css.kvKey}>{t('detail.skills')}</dt>
                <dd className={css.kvVal}>{detail.frontMatter.tags.length > 0 ? detail.frontMatter.tags.join(', ') : t('common.none')}</dd>
              </div>
            </dl>
            <div className={css.pathRow}>
              <span className={`${css.pathText} ${base.mono}`} title={detail.packagePath}>
                {detail.packagePath}
              </span>
              <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="md-base-copy-path" onClick={onCopyPathClick}>
                <Icon name="copy" size={12} />
                <span>{t('action.copyPath')}</span>
              </button>
            </div>
          </section>

          <section className={css.sideCard}>
            <h3 className={css.sideTitle}>{t('detail.composition')}</h3>
            <div className={css.secGroup}>
              <button type="button" className={css.secToggle} aria-expanded={openSections.has('prompts')} data-testid="md-sec-prompts" onClick={togglePrompts}>
                <span className={css.secLeft}>
                  <Icon name="file" size={13} />
                  <span>{t('detail.promptBlocks')}</span>
                </span>
                <span className={`${css.muted} ${base.mono}`}>{detail.prompts.length}</span>
              </button>
              {openSections.has('prompts') ? (
                <div className={css.secBody} data-testid="md-prompts-list">
                  {detail.prompts.length === 0 ? <p className={css.muted}>{t('common.none')}</p> : null}
                  {detail.prompts.map(p => (
                    <div key={p.file} className={css.compItem}>
                      <div className={css.compHead}>
                        <span>{p.title}</span>
                        <span className={`${css.muted} ${base.mono}`}>{`#${p.order}`}</span>
                      </div>
                      <p className={css.compText}>{p.text}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className={css.secGroup}>
              <button type="button" className={css.secToggle} aria-expanded={openSections.has('context')} data-testid="md-sec-context" onClick={toggleContext}>
                <span className={css.secLeft}>
                  <Icon name="layers" size={13} />
                  <span>{t('change.contextKind')}</span>
                </span>
                <span className={`${css.muted} ${base.mono}`}>{detail.contextFiles.length}</span>
              </button>
              {openSections.has('context') ? (
                <div className={css.secBody} data-testid="md-context-list">
                  {detail.contextFiles.length === 0 ? <p className={css.muted}>{t('common.none')}</p> : null}
                  {detail.contextFiles.map(c => (
                    <div key={c.file} className={css.compItem}>
                      <div className={css.compHead}>
                        <span>{c.file}</span>
                        <span className={`${css.muted} ${base.mono}`}>{c.slug}</span>
                      </div>
                      <p className={css.compText}>{c.text}</p>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
            <div className={css.secGroup}>
              <button type="button" className={css.secToggle} aria-expanded={openSections.has('skills')} data-testid="md-sec-skills" onClick={toggleSkills}>
                <span className={css.secLeft}>
                  <Icon name="sparkles" size={13} />
                  <span>{t('detail.skills')}</span>
                </span>
                <span className={`${css.muted} ${base.mono}`}>{detail.skills.length}</span>
              </button>
              {openSections.has('skills') ? (
                <div className={css.secBody} data-testid="md-skills-list">
                  {detail.skills.length === 0 ? <p className={css.muted}>{t('common.none')}</p> : null}
                  {detail.skills.map(s => (
                    <div key={s.path} className={css.compItem}>
                      <div className={css.compHead}>
                        <span>{s.name}</span>
                      </div>
                      <p className={css.compText}>{s.description}</p>
                      {s.whenToUse !== null ? <p className={css.compText}>{s.whenToUse}</p> : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <section className={css.sideCard}>
            <h3 className={css.sideTitle}>{t('detail.resourcesAndPermissions')}</h3>
            {detail.resources.length === 0 ? <p className={css.muted}>{t('common.none')}</p> : null}
            {detail.resources.map(r => (
              <div key={`${r.kind}:${r.target}`} className={css.resItem} data-exists={r.exists ? 'true' : 'false'}>
                <div className={css.resHead}>
                  <Icon name={resourceIcon(r.kind)} size={13} />
                  <span>{r.name}</span>
                  <Tag tone="neutral">{r.mode === 'preload' ? t('change.resourceModePreload') : t('change.resourceModeOnDemand')}</Tag>
                  {r.exists ? null : <Tag tone="draft">{t('detail.missing')}</Tag>}
                </div>
                <span className={`${css.resMeta} ${base.mono}`}>{r.target}</span>
                <span className={css.resMeta}>{r.usage}</span>
              </div>
            ))}
            <div className={css.permBlock}>
              <div className={css.permLabel}>
                <span>{t('detail.allowList')}</span>
                <span className={base.mono}>{detail.permissions.allow.length}</span>
              </div>
              <div className={css.chipGroup}>
                {detail.permissions.allow.map(tool => (
                  <span key={tool} className={`${css.chip} ${base.mono}`}>
                    {tool}
                  </span>
                ))}
              </div>
            </div>
            <div className={css.permBlock}>
              <div className={css.permLabel}>
                <span>{t('detail.denyList')}</span>
                <span className={base.mono}>{detail.permissions.deny.length}</span>
              </div>
              <div className={css.chipGroup}>
                {detail.permissions.deny.map(tool => (
                  <span key={tool} className={`${css.chip} ${css.denyChip} ${base.mono}`}>
                    {tool}
                  </span>
                ))}
              </div>
            </div>
            {detail.permissions.allow.length + detail.permissions.deny.length === 0 ? <p className={css.muted}>{t('common.none')}</p> : null}
            <p className={css.muted} data-testid="md-perm-exempt">
              {t('detail.permissionExemptNote')}
            </p>
          </section>
        </div>
      </div>
    )
  }

  return (
    <div className={css.detailWrap} style={hueVars(summary.hue)} data-testid="member-detail" data-live-sessions={props.liveSessions.size}>
      <section className={css.heroCard}>
        <div className={css.heroTop}>
          <Avatar slug={tmSlug} hue={summary.hue} title={summary.title} size={56} {...(summary.hasCustomAvatar ? {customSrc: memberAvatarUrl(tmSlug)} : {})} />
          <div className={css.heroMain}>
            <div className={css.heroTitleRow}>
              <h2 className={css.heroTitle}>{summary.title}</h2>
              <span className={`${css.versionPill} ${base.mono}`}>{`v${summary.version}`}</span>
              {summary.openDraftCount > 0 ? (
                <button
                  type="button"
                  className={`${base.tag} ${base.tagDraft} ${css.draftPillBtn}`}
                  data-testid="md-draft-pill"
                  onClick={() => {
                    store.dispatchSelection({type: 'setTab', tab: 'training'})
                  }}
                >
                  {`${summary.openDraftCount} ${t('draft.draftsUnit')} · ${summary.openDraftItemCount} ${t('draft.itemsUnit')}`}
                </button>
              ) : (
                <Tag tone="live">{t('version.currentEffective')}</Tag>
              )}
            </div>
            <p className={css.heroSummary}>{summary.summary}</p>
            <div className={css.heroBadges}>
              {summary.tags.map(tag => (
                <Tag key={tag}>{tag}</Tag>
              ))}
              {summary.model !== null ? <Tag tone="hue">{summary.model}</Tag> : null}
              {summary.reasoningEffort !== null ? <Tag tone="neutral">{`${t('detail.reasoningEffort')}: ${summary.reasoningEffort}`}</Tag> : null}
            </div>
          </div>
          <div className={css.factsCard} data-testid="md-facts-card">
            <div className={css.factsTitle}>{t('detail.factsTitle')}</div>
            <div className={css.factLine}>
              <span>{t('detail.factVersion')}</span>
              <span className={`${css.factVal} ${base.mono}`}>{`v${summary.version}`}</span>
            </div>
            <div className={css.factLine}>
              <span>{t('detail.factAvgScore')}</span>
              <span className={`${css.factVal} ${base.mono}`}>{summary.avg === null ? '—' : summary.avg.toFixed(1)}</span>
            </div>
            <div className={css.factLine}>
              <span>{t('detail.factTasks')}</span>
              <span className={`${css.factVal} ${base.mono}`}>{summary.taskCount}</span>
            </div>
            <div className={css.factLine}>
              <span>{t('detail.factHue')}</span>
              <span className={css.factHueVal}>
                <i className={css.factHueDot} />
                <span>{t(`hue.${summary.hue}`)}</span>
              </span>
            </div>
          </div>
        </div>
        <div className={css.heroActions}>
          <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`} data-testid="md-train" onClick={onTrainClick}>
            <Icon name="training" size={14} />
            <span>{t('action.train')}</span>
          </button>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnMd}`} data-testid="md-chat" onClick={onChatClick}>
            <Icon name="chat" size={14} />
            <span>{t('action.communicate')}</span>
          </button>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="md-sessions" onClick={onSessionsClick}>
            <Icon name="history" size={14} />
            <span>{`${t('member.sessions')} (${snap.sessionBindings.filter(b => b.tmSlug === tmSlug).length})`}</span>
          </button>
          <div className={css.menuWrap}>
            <button
              ref={menuBtnRef}
              type="button"
              className={`${base.btn} ${base.btnOutline} ${base.btnMd}`}
              aria-label={t('action.more')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              data-testid="md-more"
              onClick={toggleMenu}
            >
              <Icon name="more" size={14} />
            </button>
            <Popover open={menuOpen} onClose={closeMenu} anchorRef={menuBtnRef} align="end" portal={DefaultPortal} ariaLabel={t('action.more')}>
              <button type="button" role="menuitem" className={css.menuItem} data-testid="md-menu-export" onClick={onExportClick}>
                <Icon name="download" size={14} />
                <span>{t('action.export')}</span>
              </button>
              <button type="button" role="menuitem" className={css.menuItem} data-testid="md-menu-duplicate" onClick={onDuplicateClick}>
                <Icon name="copy" size={14} />
                <span>{t('action.duplicate')}</span>
              </button>
              <button type="button" role="menuitem" className={css.menuItem} data-testid="md-menu-copy-path" onClick={onCopyPathClick}>
                <Icon name="link" size={14} />
                <span>{t('action.copyPath')}</span>
              </button>
              <div className={css.menuSep} role="separator" />
              <button type="button" role="menuitem" className={`${css.menuItem} ${css.menuDanger}`} data-testid="md-menu-delete" onClick={onDeleteClick}>
                <Icon name="trash" size={14} />
                <span>{t('action.delete')}</span>
              </button>
            </Popover>
          </div>
        </div>
      </section>

      {detail !== null && detail.validationWarnings.length > 0 ? (
        <div role="alert" className={css.warnBanner} data-testid="md-warnings">
          {detail.validationWarnings.map(w => (
            <p key={w} className={css.warnLine}>
              {w}
            </p>
          ))}
        </div>
      ) : null}

      <div className={css.tabsBar} role="tablist" aria-label={summary.title}>
        {TAB_ITEMS.map(item => {
          const active = activeTab === item.value
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              className={active ? `${css.tabBtn} ${css.tabBtnActive}` : css.tabBtn}
              data-testid={`md-tab-${item.value}`}
              onClick={() => {
                store.dispatchSelection({type: 'setTab', tab: item.value})
              }}
              onKeyDown={handleTabKeyDown}
            >
              {t(item.labelKey)}
              {item.value === 'training' && summary.openDraftCount > 0 ? (
                <span className={css.tabCountBadge} data-testid="md-tab-draft-count">
                  {summary.openDraftCount}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>

      {tabBody}

      <ExportModal open={exportOpen} slug={tmSlug} hasLocalResources={summary.hasLocalResources} t={t} closeLabel={t('common.close')} memberTitle={summary.title} onClose={closeExport} />
      <ConfirmModal
        open={deleteOpen}
        title={t('action.deleteConfirmTitle')}
        desc={t('action.deleteConfirmDesc')}
        confirmLabel={t('action.delete')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        tone="warning"
        onClose={closeDelete}
        onConfirm={confirmDelete}
      />
    </div>
  )
}
