import {useEffect, useState, useSyncExternalStore, type ReactElement} from 'react'
import type {FileDiffDto, MemberDetailDto} from '../../shared/types'
import {ConfirmModal, messageOf} from '../components/ConfirmModal'
import {cssMap} from '../cssMap'
import {FileDiffList} from '../diffView'
import type {Translate} from '../i18n'
import type {TeamStore} from '../store'
import {Tag} from '../uiAtoms'
import {DraftCard, ensureDraftsSequentially} from './DraftCard'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/drafts.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

export interface TrainingRecordsProps {
  store: TeamStore
  t: Translate
  member: MemberDetailDto
  onOpenSession: (sessionId: string) => void
  onContinueDraft: (draftId: string) => void
  onStartTraining: () => void
  onLoadVersionDiff: (fromVersion: string) => Promise<{files: FileDiffDto[]}>
}

export function TrainingRecords(props: TrainingRecordsProps): ReactElement {
  const {store, t, member} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [diffMap, setDiffMap] = useState<Record<string, FileDiffDto[] | undefined>>({})
  const [openVer, setOpenVer] = useState<string | null>(null)
  const [loadingVer, setLoadingVer] = useState<string | null>(null)
  const [diffErr, setDiffErr] = useState<{version: string; message: string} | null>(null)
  const [rollbackVer, setRollbackVer] = useState<string | null>(null)

  const openIdsKey = member.openDrafts.map(d => d.id).join(',')
  useEffect(() => {
    const ids = openIdsKey === '' ? [] : openIdsKey.split(',')
    void ensureDraftsSequentially(store, ids)
  }, [store, openIdsKey])

  const openSettled = member.openDrafts.every(d => {
    const e = snap.draftDetails[d.id]
    return e !== undefined && e.status !== 'loading'
  })

  const toggleVersionDiff = (version: string): void => {
    if (openVer === version) {
      setOpenVer(null)
      return
    }
    setDiffErr(null)
    const cached = diffMap[version]
    if (cached !== undefined) {
      setOpenVer(version)
      return
    }
    setLoadingVer(version)
    props.onLoadVersionDiff(version).then(
      res => {
        setDiffMap(prev => ({...prev, [version]: res.files}))
        setOpenVer(version)
        setLoadingVer(null)
      },
      (err: unknown) => {
        setDiffErr({version, message: messageOf(err)})
        setLoadingVer(null)
      },
    )
  }

  return (
    <div className={css.section} data-role="training-records">
      <div className={css.sectionHead}>
        <h3 className={css.sectionTitle}>{t('draft.openDrafts')}</h3>
        <span data-role="open-drafts-count">
          <Tag tone={member.openDrafts.length > 0 ? 'draft' : 'neutral'}>{member.openDrafts.length}</Tag>
        </span>
      </div>
      {member.openDrafts.length === 0 ? (
        <div className={css.emptyPanel} data-role="open-drafts-empty">
          <span>{t('draft.emptyOpen')}</span>
          <button
            type="button"
            className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
            data-role="start-training"
            onClick={() => {
              props.onStartTraining()
            }}
          >
            {t('action.train')}
          </button>
        </div>
      ) : openSettled ? (
        member.openDrafts.map(d => <DraftCard key={d.id} store={store} t={t} draft={d} onOpenSession={props.onOpenSession} onContinueDraft={props.onContinueDraft} />)
      ) : (
        <div className={css.skeleton} data-role="records-preloading" aria-busy="true">
          {t('common.loading')}
        </div>
      )}
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('version.history')}</h3>
        <div className={css.timeline}>
          {member.versions.map(v => {
            const diffFiles = openVer === v.version ? diffMap[v.version] : undefined
            return (
              <div key={v.version} className={css.versionRow} data-role="version-row" data-version={v.version}>
                <div className={css.versionHead}>
                  <span className={`${css.versionId} ${base.mono}`}>{v.version}</span>
                  {v.current ? (
                    <span data-role="current-version-tag">
                      <Tag tone="live">{t('version.current')}</Tag>
                    </span>
                  ) : null}
                  <span className={css.versionNote}>{v.note}</span>
                </div>
                <div className={css.versionStats}>
                  {v.avg !== null ? <span data-role="version-avg">{`${t('version.avgLabel')} ${v.avg.toFixed(1)}`}</span> : <span data-role="version-avg">{t('version.unrated')}</span>}
                  <span className={base.mono}>{`${v.ratedCount} / ${v.taskCount} ${t('task.tasksUnit')}`}</span>
                  {v.delta !== null ? (
                    <span className={v.delta >= 0 ? css.deltaPos : css.deltaNeg} data-role="version-delta">
                      {`${v.delta >= 0 ? '+' : ''}${v.delta.toFixed(1)}`}
                    </span>
                  ) : null}
                </div>
                <div className={css.footerGroup}>
                  <button
                    type="button"
                    className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                    data-role="compare-version"
                    data-version={v.version}
                    aria-expanded={openVer === v.version}
                    onClick={() => {
                      toggleVersionDiff(v.version)
                    }}
                  >
                    {openVer === v.version ? t('version.hideDiff') : t('version.compareCurrent')}
                  </button>
                  {!v.current ? (
                    <button
                      type="button"
                      className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                      data-role="rollback-version"
                      data-version={v.version}
                      onClick={() => {
                        setRollbackVer(v.version)
                      }}
                    >
                      {t('version.rollback')}
                    </button>
                  ) : null}
                </div>
                {loadingVer === v.version ? (
                  <span className={css.muted} data-role="diff-loading">
                    {t('common.loading')}
                  </span>
                ) : null}
                {diffErr !== null && diffErr.version === v.version ? (
                  <p role="alert" className={css.errorText} data-role="diff-error">
                    {diffErr.message}
                  </p>
                ) : null}
                {diffFiles !== undefined ? (
                  <div className={css.diffWrap} data-role="version-diff" data-version={v.version}>
                    <FileDiffList files={diffFiles} t={t} />
                  </div>
                ) : null}
                {!v.current ? (
                  <ConfirmModal
                    open={rollbackVer === v.version}
                    title={t('version.rollbackConfirmTitle')}
                    desc={t('version.rollbackConfirmDesc')}
                    confirmLabel={t('version.rollback')}
                    cancelLabel={t('common.cancel')}
                    closeLabel={t('common.close')}
                    onClose={() => {
                      setRollbackVer(null)
                    }}
                    onConfirm={async () => {
                      await store.rollbackVersion(member.summary.slug, v.version)
                    }}
                  />
                ) : null}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
