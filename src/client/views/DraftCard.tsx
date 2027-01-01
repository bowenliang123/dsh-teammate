import {useEffect, useState, useSyncExternalStore, type ReactElement} from 'react'
import {CHANGE_KIND_ORDER, type ChangeKind} from '../../shared/constants'
import type {DraftSummary} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {AcceptModal} from '../components/AcceptExportModals'
import {ConfirmModal} from '../components/ConfirmModal'
import {cssMap} from '../cssMap'
import {DiffRows} from '../diffView'
import {formatRelativeTimeText, selectedKeysFor} from '../format'
import type {Translate} from '../i18n'
import type {TeamStore} from '../store'
import {Tag} from '../uiAtoms'
import {ChangeCards, kindLabelKey} from './ChangeCards'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/drafts.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

export interface DraftCardProps {
  store: TeamStore
  t: Translate
  draft: DraftSummary
  onOpenSession: (sessionId: string) => void
  onContinueDraft: (draftId: string) => void
  onAccepted?: (draftId: string) => void
}

export function draftRelativeTime(t: Translate, ts: number, now: number): string {
  return formatRelativeTimeText(t, ts, now)
}

export async function ensureDraftsSequentially(store: TeamStore, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await store.ensureDraftDetail(id)
  }
}

export function DraftCard(props: DraftCardProps): ReactElement {
  const {store, t, draft} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [acceptOpen, setAcceptOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(() => new Set<string>())

  useEffect(() => {
    void store.ensureDraftDetail(draft.id)
  }, [store, draft.id])

  const handleToggleKey = (key: string): void => {
    store.toggleDraftKey(draft.id, key)
  }

  const handleToggleFile = (path: string): void => {
    setCollapsedFiles(prev => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }

  const entry = snap.draftDetails[draft.id]
  const data = entry?.data ?? null
  const status = entry?.status ?? 'idle'
  if (data === null) {
    if (status === 'error') {
      return (
        <section className={css.errorCard} style={hueVars(draft.memberHue)} data-role="draft-error">
          <p className={css.errorText}>{entry?.error ?? ''}</p>
          <button
            type="button"
            className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
            data-role="retry-draft"
            onClick={() => {
              void store.ensureDraftDetail(draft.id, true)
            }}
          >
            {t('common.retry')}
          </button>
        </section>
      )
    }
    return (
      <section className={css.skeleton} style={hueVars(draft.memberHue)} data-role="draft-skeleton" aria-busy="true">
        {t('common.loading')}
      </section>
    )
  }

  const detail = data
  const ui = snap.perDraftUi[draft.id]
  const mode = ui?.mode ?? 'semantic'
  const kindFilter = ui?.kindFilter ?? 'all'
  const versionValue = ui?.versionInput ?? detail.suggestedVersion
  const allKeys = detail.items.map(item => item.changeKey)
  const selectedKeys = selectedKeysFor(allKeys, snap.draftSelection[draft.id])
  const baseVersion = detail.meta.baseVersion
  const sourceSessionId = draft.sourceSessionId
  const kindCounts = new Map<ChangeKind, number>()
  for (const item of detail.items) {
    kindCounts.set(item.kind, (kindCounts.get(item.kind) ?? 0) + 1)
  }
  const activeKinds = CHANGE_KIND_ORDER.filter(kind => kindCounts.has(kind))
  const filteredItems = kindFilter === 'all' ? detail.items : detail.items.filter(item => item.kind === kindFilter)

  return (
    <article className={css.card} style={hueVars(draft.memberHue)} data-role="draft-card" data-draft-id={draft.id}>
      <div className={css.header} data-role="draft-header">
        <Avatar slug={draft.tmSlug} hue={draft.memberHue} title={draft.memberTitle} size={28} />
        <span className={css.title}>{draft.title}</span>
        <div className={css.headerTags}>
          <Tag>{`${t('draft.baseTag')} ${baseVersion ?? '—'}`}</Tag>
          {baseVersion !== detail.currentVersion ? <Tag tone="hue">{t('draft.alignedTag')}</Tag> : null}
          {detail.stats.overlapCount > 0 ? <Tag tone="draft">{t('draft.overlapTag')}</Tag> : null}
          <Tag>{`${detail.stats.itemCount} ${t('draft.itemsUnit')}`}</Tag>
        </div>
        <div className={css.modeBar}>
          <button
            type="button"
            data-role="mode-semantic"
            aria-pressed={mode === 'semantic'}
            className={mode === 'semantic' ? css.kindPillActive : css.kindPill}
            onClick={() => {
              store.setDraftUi(draft.id, {mode: 'semantic'})
            }}
          >
            {t('diff.semanticMode')}
          </button>
          <button
            type="button"
            data-role="mode-file"
            aria-pressed={mode === 'file'}
            className={mode === 'file' ? css.kindPillActive : css.kindPill}
            onClick={() => {
              store.setDraftUi(draft.id, {mode: 'file'})
            }}
          >
            {t('diff.fileMode')}
          </button>
        </div>
      </div>
      <div className={css.metaRow}>
        <span>{draft.memberTitle}</span>
        <span>{`${t('draft.updatedAtLabel')} ${draftRelativeTime(t, draft.updatedAt, Date.now())}`}</span>
        {sourceSessionId !== null ? (
          <button
            type="button"
            className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
            data-role="source-session"
            onClick={() => {
              props.onOpenSession(sourceSessionId)
            }}
          >
            {t('draft.sourceSession')}
          </button>
        ) : null}
        <button
          type="button"
          className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
          data-role="continue-draft"
          onClick={() => {
            props.onContinueDraft(draft.id)
          }}
        >
          {t('draft.continue')}
        </button>
      </div>
      {mode === 'semantic' ? (
        <>
          <div className={css.kindPills} role="group" aria-label={t('common.filter')}>
            <button
              type="button"
              data-role="kind-filter"
              data-kind="all"
              aria-pressed={kindFilter === 'all'}
              className={kindFilter === 'all' ? css.kindPillActive : css.kindPill}
              onClick={() => {
                store.setDraftUi(draft.id, {kindFilter: 'all'})
              }}
            >
              {`${t('common.all')} ${detail.items.length}`}
            </button>
            {activeKinds.map(kind => {
              const active = kindFilter === kind
              return (
                <button
                  key={kind}
                  type="button"
                  data-role="kind-filter"
                  data-kind={kind}
                  aria-pressed={active}
                  className={active ? css.kindPillActive : css.kindPill}
                  onClick={() => {
                    store.setDraftUi(draft.id, {kindFilter: kind})
                  }}
                >
                  {`${t(kindLabelKey[kind])} ${kindCounts.get(kind) ?? 0}`}
                </button>
              )
            })}
          </div>
          <div className={css.body}>
            <ChangeCards items={filteredItems} t={t} selectable={true} selectedKeys={selectedKeys} onToggleKey={handleToggleKey} onlyChanges={false} />
          </div>
        </>
      ) : (
        <div className={css.body}>
          {detail.fileDiffs.length === 0 ? (
            <p className={css.muted}>{t('diff.noChanges')}</p>
          ) : (
            <div className={css.fileList}>
              {detail.fileDiffs.map(fd => {
                const closed = collapsedFiles.has(fd.path)
                return (
                  <div key={fd.path} className={css.fileBlock} data-file={fd.path}>
                    <button
                      type="button"
                      className={css.fileHead}
                      data-role="file-head"
                      data-path={fd.path}
                      aria-expanded={!closed}
                      onClick={() => {
                        handleToggleFile(fd.path)
                      }}
                    >
                      <span className={`${css.filePath} ${base.mono}`}>{fd.path}</span>
                      <span className={css.fileStats}>
                        <span className={css.fileAdded}>{`+${fd.added}`}</span>
                        <span className={css.fileRemoved}>{`-${fd.removed}`}</span>
                      </span>
                    </button>
                    {closed ? null : <DiffRows rows={fd.lines} t={t} />}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      <div className={css.footer}>
        <div className={css.footerGroup}>
          <span className={base.mono} data-role="selected-count">
            {`${t('draft.selectedLabel')} ${selectedKeys.length} / ${allKeys.length}`}
          </span>
          <button
            type="button"
            className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
            data-role="toggle-all"
            onClick={() => {
              store.setAllDraftKeys(draft.id, selectedKeys.length !== allKeys.length)
            }}
          >
            {t('common.all')}
          </button>
        </div>
        <div className={css.footerGroup}>
          <label className={css.footerGroup}>
            <span className={css.muted}>{t('draft.versionLabel')}</span>
            <input
              type="text"
              className={`${css.versionInput} ${base.mono}`}
              data-role="version-input"
              aria-label={t('draft.versionLabel')}
              value={versionValue}
              onInput={event => {
                store.setDraftUi(draft.id, {versionInput: event.currentTarget.value})
              }}
            />
          </label>
          <button
            type="button"
            className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
            data-role="discard-draft"
            onClick={() => {
              setDiscardOpen(true)
            }}
          >
            {t('draft.discard')}
          </button>
          <button
            type="button"
            className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
            data-role="accept-draft"
            disabled={selectedKeys.length === 0}
            onClick={() => {
              setAcceptOpen(true)
            }}
          >
            {t('draft.accept')}
          </button>
        </div>
      </div>
      <ConfirmModal
        open={discardOpen}
        title={t('modal.discardTitle')}
        desc={t('modal.discardDesc')}
        confirmLabel={t('draft.discard')}
        cancelLabel={t('common.cancel')}
        closeLabel={t('common.close')}
        onClose={() => {
          setDiscardOpen(false)
        }}
        onConfirm={async () => {
          await store.discardDraft(draft.id)
          setDiscardOpen(false)
        }}
      />
      {acceptOpen ? (
        <AcceptModal
          key={draft.id}
          open={acceptOpen}
          draftId={draft.id}
          draftTitle={draft.title}
          items={detail.items}
          suggestedVersion={versionValue}
          selectedKeys={selectedKeys}
          t={t}
          closeLabel={t('common.close')}
          onClose={() => {
            setAcceptOpen(false)
          }}
          onToggleKey={handleToggleKey}
          onSubmit={req => store.acceptDraft(req)}
          onAccepted={() => {
            props.onAccepted?.(draft.id)
          }}
        />
      ) : null}
    </article>
  )
}
