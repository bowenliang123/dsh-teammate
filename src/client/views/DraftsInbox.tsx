import {useEffect, useMemo, useState, useSyncExternalStore, type ReactElement} from 'react'
import type {DraftDetailDto, DraftSummary} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {AcceptModal} from '../components/AcceptExportModals'
import {messageOf} from '../components/ConfirmModal'
import {cssMap} from '../cssMap'
import {memberDraftCounts, pickFocusedDraft, selectedKeysFor} from '../format'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import type {PortalComp} from '../popover'
import type {DraftsMode} from '../selection'
import type {DetailEntry, TeamStore} from '../store'
import {SegPills, Tag} from '../uiAtoms'
import {ChangeCards, kindLabelKey} from './ChangeCards'
import {DraftCard, draftRelativeTime, ensureDraftsSequentially} from './DraftCard'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/drafts.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const MODE_ORDER: readonly DraftsMode[] = ['overview', 'focus', 'flat', 'stack']
const MODE_LABEL_KEY: Record<DraftsMode, string> = {overview: 'inbox.modeOverview', focus: 'inbox.modeFocus', flat: 'inbox.modeFlat', stack: 'inbox.modeStack'}
const TABLE_HEADERS: readonly string[] = ['inbox.colOwner', 'inbox.colDraft', 'inbox.colBase', 'inbox.colCount']

export interface DraftsInboxProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  onOpenSession: (sessionId: string) => void
}

export function filterDraftsByMember(items: readonly DraftSummary[], memberId: string): DraftSummary[] {
  if (memberId === 'all') return [...items]
  return items.filter(d => d.tmSlug === memberId)
}

function sourceLabel(t: Translate, d: DraftSummary): string {
  if (d.sourceSessionTitle !== null) return d.sourceSessionTitle
  return d.sourceSessionId !== null ? t('inbox.fromTraining') : t('inbox.manualSource')
}

function draftIdsOf(items: readonly DraftSummary[]): string[] {
  return items.map(d => d.id)
}

function itemKeys(items: readonly {changeKey: string}[]): string[] {
  return items.map(item => item.changeKey)
}

function summarizeFlatSelection(
  items: readonly DraftSummary[],
  details: Record<string, DetailEntry<DraftDetailDto> | undefined>,
  selection: Record<string, string[] | undefined>,
): {groups: Array<{draftId: string; changeKeys: string[]}>; total: number} {
  const groups: Array<{draftId: string; changeKeys: string[]}> = []
  let total = 0
  for (const d of items) {
    const detail = details[d.id]?.data ?? null
    if (detail !== null) {
      const keys = selectedKeysFor(itemKeys(detail.items), selection[d.id])
      if (keys.length > 0) {
        groups.push({draftId: d.id, changeKeys: keys})
        total += keys.length
      }
    }
  }
  return {groups, total}
}

export function DraftsInbox(props: DraftsInboxProps): ReactElement {
  const {store, t, onOpenSession} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const mode = snap.selection.draftsMode
  const filterMember = snap.selection.draftsFilterMember
  const listItems = snap.draftsList.items
  const [flatBusy, setFlatBusy] = useState(false)
  const [flatError, setFlatError] = useState('')
  const [focusAcceptOpen, setFocusAcceptOpen] = useState(false)
  const filtered = useMemo(() => filterDraftsByMember(listItems, filterMember), [listItems, filterMember])
  const idsKey = draftIdsOf(filtered).join(',')

  useEffect(() => {
    void store.ensureDraftsList()
  }, [store])

  useEffect(() => {
    if (mode !== 'focus') {
      const ids = idsKey === '' ? [] : idsKey.split(',')
      void ensureDraftsSequentially(store, ids)
    }
  }, [store, mode, idsKey])

  const handleFilterMember = (memberId: string): void => {
    store.dispatchSelection({type: 'setDraftsFilterMember', memberId})
  }

  const openFocus = (draftId: string): void => {
    store.dispatchSelection({type: 'openDraftFocus', draftId})
  }
  const handleContinueDraft = (draftId: string): void => {
    const target = filtered.find(d => d.id === draftId)
    if (target !== undefined && target.sourceSessionId !== null) {
      onOpenSession(target.sourceSessionId)
    } else {
      openFocus(draftId)
    }
  }

  const backToOverview = (): void => {
    store.dispatchSelection({type: 'setDraftsMode', mode: 'overview'})
  }

  const goFocusIndex = (index: number): void => {
    const target = filtered.at(index)
    if (target !== undefined) {
      store.dispatchSelection({type: 'setDraftsFocus', draftId: target.id})
    }
  }

  const focusCur = pickFocusedDraft(filtered, snap.selection.draftsFocusId)
  const curIndex = focusCur === null ? -1 : filtered.findIndex(d => d.id === focusCur.id)
  const flatSummary = summarizeFlatSelection(filtered, snap.draftDetails, snap.draftSelection)
  const focusDetail = focusCur === null ? null : (snap.draftDetails[focusCur.id]?.data ?? null)
  const focusSelectedKeys = focusDetail === null ? [] : selectedKeysFor(itemKeys(focusDetail.items), snap.draftSelection[focusDetail.meta.id])

  const acceptFlat = async (): Promise<void> => {
    setFlatBusy(true)
    setFlatError('')
    try {
      for (const g of flatSummary.groups) {
        await store.acceptDraft({draftId: g.draftId, changeKeys: g.changeKeys})
      }
    } catch (err: unknown) {
      setFlatError(messageOf(err))
    } finally {
      setFlatBusy(false)
    }
  }

  return (
    <div className={css.inbox} data-role="drafts-inbox">
      <div className={css.inboxHead}>
        <div>
          <h2 className={css.inboxTitle}>{t('inbox.title')}</h2>
          <p className={css.inboxSub}>{t('inbox.subtitle')}</p>
        </div>
        <SegPills
          options={MODE_ORDER.map(value => ({value, label: t(MODE_LABEL_KEY[value])}))}
          value={mode}
          onChange={next => {
            store.dispatchSelection({type: 'setDraftsMode', mode: next})
          }}
          ariaLabel={t('inbox.title')}
        />
      </div>
      <div className={css.filterBar} role="group" aria-label={t('common.filter')}>
        <button
          type="button"
          data-role="member-filter"
          data-member="all"
          aria-pressed={filterMember === 'all'}
          className={filterMember === 'all' ? css.filterPillActive : css.filterPill}
          onClick={() => {
            handleFilterMember('all')
          }}
        >
          {`${t('common.all')} ${listItems.length}`}
        </button>
        {memberDraftCounts(listItems).map(c => {
          const active = filterMember === c.memberId
          return (
            <button
              key={c.memberId}
              type="button"
              data-role="member-filter"
              data-member={c.memberId}
              aria-pressed={active}
              className={active ? css.filterPillActive : css.filterPill}
              onClick={() => {
                handleFilterMember(c.memberId)
              }}
            >
              <Avatar slug={c.memberId} hue={c.hue} title={c.memberTitle} size={20} />
              <span>{c.memberTitle}</span>
              <span className={base.mono}>{c.count}</span>
            </button>
          )
        })}
      </div>
      {mode === 'overview' ? (
        <div className={css.section} data-role="overview-mode">
          {snap.draftsList.error !== null ? (
            <p role="alert" className={css.errorText} data-role="inbox-list-error">
              {snap.draftsList.error}
            </p>
          ) : null}
          {filtered.length === 0 ? (
            <div className={css.emptyPanel} data-role="inbox-empty">
              {filterMember === 'all' ? t('inbox.emptyAll') : t('inbox.emptyMember')}
            </div>
          ) : (
            <div className={css.tableWrap}>
              <table className={css.table} data-role="overview-table">
                <thead>
                  <tr>
                    {TABLE_HEADERS.map(h => (
                      <th key={h} className={css.th}>
                        {t(h)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(d => (
                    <tr
                      key={d.id}
                      className={css.tr}
                      data-role="overview-row"
                      data-draft-id={d.id}
                      onClick={() => {
                        openFocus(d.id)
                      }}
                    >
                      <td className={css.td}>
                        <div className={css.ownerCell}>
                          <Avatar slug={d.tmSlug} hue={d.memberHue} title={d.memberTitle} size={24} />
                          <div>
                            <div>{d.memberTitle}</div>
                            <div className={css.muted}>{draftRelativeTime(t, d.updatedAt, Date.now())}</div>
                          </div>
                        </div>
                      </td>
                      <td className={css.td}>
                        <div className={css.draftCellTitle}>{d.title}</div>
                        <div className={css.muted}>{sourceLabel(t, d)}</div>
                      </td>
                      <td className={css.td}>
                        <div className={css.tagList}>
                          <span className={`${css.muted} ${base.mono}`}>{`${d.baseVersion ?? '—'} -> ${d.currentVersion ?? '—'}`}</span>
                          {d.changeSummary.map(entry => (
                            <Tag key={entry.kind}>{`${t(kindLabelKey[entry.kind])} ${entry.count}`}</Tag>
                          ))}
                          {d.overlapCount > 0 ? <Tag tone="draft">{t('draft.overlapTag')}</Tag> : null}
                        </div>
                      </td>
                      <td className={css.td}>
                        <div className={base.mono}>{`${d.itemCount} ${t('draft.itemsUnit')}`}</div>
                        <div className={css.muted}>{`+${d.added} -${d.removed}`}</div>
                      </td>
                      <td className={css.td}>
                        <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-role="review-draft">
                          {t('common.review')}
                          <Icon name="chevronRight" size={12} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : mode === 'focus' ? (
        <div className={css.focusStage} data-role="focus-mode">
          {focusCur === null ? (
            <div className={css.emptyPanel} data-role="inbox-empty">
              {t('inbox.emptyMember')}
            </div>
          ) : (
            <>
              <div className={css.queueBar} role="group" aria-label={t('inbox.positionLabel')}>
                {filtered.map((d, i) => (
                  <button
                    key={d.id}
                    type="button"
                    data-role="queue-chip"
                    data-draft-id={d.id}
                    aria-pressed={d.id === focusCur.id}
                    className={d.id === focusCur.id ? css.queueChipActive : css.queueChip}
                    onClick={() => {
                      store.dispatchSelection({type: 'setDraftsFocus', draftId: d.id})
                    }}
                  >
                    <Avatar slug={d.tmSlug} hue={d.memberHue} title={d.memberTitle} size={20} />
                    <span>{d.title}</span>
                    <span className={base.mono}>{i + 1}</span>
                  </button>
                ))}
              </div>
              <DraftCard key={focusCur.id} store={store} t={t} draft={focusCur} onOpenSession={onOpenSession} onContinueDraft={handleContinueDraft} />
            </>
          )}
          <div className={css.focusBar}>
            <div className={css.footerGroup}>
              <button
                type="button"
                className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                data-role="focus-prev"
                disabled={focusCur === null || curIndex <= 0}
                onClick={() => {
                  goFocusIndex(curIndex - 1)
                }}
              >
                {t('inbox.prevDraft')}
              </button>
              <span className={css.muted} data-role="focus-position">
                {`${t('inbox.positionLabel')} ${focusCur === null ? 0 : curIndex + 1} / ${filtered.length}`}
              </span>
              <button
                type="button"
                className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                data-role="focus-next"
                disabled={focusCur === null || curIndex >= filtered.length - 1}
                onClick={() => {
                  goFocusIndex(curIndex + 1)
                }}
              >
                {t('common.next')}
              </button>
            </div>
            <div className={css.footerGroup}>
              <button
                type="button"
                className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
                data-role="focus-accept"
                data-testid="focus-accept"
                disabled={focusDetail === null || focusSelectedKeys.length === 0}
                onClick={() => {
                  setFocusAcceptOpen(true)
                }}
              >
                {t('draft.accept')}
              </button>
              <button
                type="button"
                className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                data-role="focus-skip"
                disabled={focusCur === null}
                onClick={() => {
                  goFocusIndex((curIndex + 1) % filtered.length)
                }}
              >
                {t('inbox.skipNext')}
              </button>
              <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-role="focus-overview" onClick={backToOverview}>
                {t('inbox.modeOverview')}
              </button>
            </div>
          </div>
          {focusAcceptOpen && focusCur !== null && focusDetail !== null ? (
            <AcceptModal
              key={focusCur.id}
              open={focusAcceptOpen}
              draftId={focusCur.id}
              draftTitle={focusCur.title}
              items={focusDetail.items}
              suggestedVersion={focusDetail.suggestedVersion}
              selectedKeys={focusSelectedKeys}
              t={t}
              closeLabel={t('common.close')}
              onClose={() => {
                setFocusAcceptOpen(false)
              }}
              onToggleKey={key => {
                store.toggleDraftKey(focusCur.id, key)
              }}
              onSubmit={req => store.acceptDraft(req)}
            />
          ) : null}
        </div>
      ) : mode === 'flat' ? (
        <div className={css.section} data-role="flat-mode">
          <div className={css.flatList}>
            {filtered.map(d => {
              const detail = snap.draftDetails[d.id]?.data ?? null
              const selKeys = detail === null ? [] : selectedKeysFor(itemKeys(detail.items), snap.draftSelection[d.id])
              return (
                <div key={d.id} className={css.flatRow} data-role="flat-row" data-draft-id={d.id}>
                  <button
                    type="button"
                    className={css.ownerCard}
                    style={hueVars(d.memberHue)}
                    onClick={() => {
                      store.dispatchSelection({type: 'openDraftFocus', draftId: d.id})
                    }}
                  >
                    <Avatar slug={d.tmSlug} hue={d.memberHue} title={d.memberTitle} size={28} />
                    <span className={css.draftCellTitle}>{d.title}</span>
                    <span className={css.muted}>{d.memberTitle}</span>
                    <span>{t('inbox.onlyThisDraft')}</span>
                  </button>
                  {detail === null ? (
                    <div className={css.emptyPanel} data-role="flat-loading">
                      {t('common.loading')}
                    </div>
                  ) : (
                    <ChangeCards
                      items={detail.items}
                      t={t}
                      selectable={true}
                      selectedKeys={selKeys}
                      onToggleKey={key => {
                        store.toggleDraftKey(d.id, key)
                      }}
                    />
                  )}
                </div>
              )
            })}
          </div>
          <div className={css.focusBar}>
            <span className={css.muted} data-role="flat-selected-count">
              {`${t('draft.selectedLabel')} ${flatSummary.total}`}
            </span>
            <button
              type="button"
              className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`}
              data-role="flat-accept"
              disabled={flatSummary.groups.length === 0 || flatBusy}
              onClick={() => {
                void acceptFlat()
              }}
            >
              {t('inbox.acceptFlat')}
            </button>
          </div>
          {flatError !== '' ? (
            <p role="alert" className={css.errorText} data-role="flat-error">
              {flatError}
            </p>
          ) : null}
        </div>
      ) : (
        <div className={css.flatList} data-role="stack-mode">
          {filtered.map(d => (
            <section key={d.id} className={css.stackGroup} data-role="stack-group" data-draft={d.id} data-member={d.tmSlug} style={hueVars(d.memberHue)}>
              <div className={css.stackGroupHead}>
                <Avatar slug={d.tmSlug} hue={d.memberHue} title={d.memberTitle} size={24} />
                <span>{d.title}</span>
                <span className={css.muted}>{d.memberTitle}</span>
                <button
                  type="button"
                  className={`${base.btn} ${base.btnOutline} ${base.btnSm}`}
                  data-role="stack-focus-btn"
                  style={{marginLeft: 'auto'}}
                  onClick={() => {
                    openFocus(d.id)
                  }}
                >
                  {t('common.review')}
                </button>
              </div>
              <DraftCard store={store} t={t} draft={d} onOpenSession={onOpenSession} onContinueDraft={handleContinueDraft} />
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
