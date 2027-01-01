import {useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactElement, type RefObject, type UIEvent} from 'react'
import {CHANGE_KIND_ORDER, type ChangeKind, type HueKey} from '../../shared/constants'
import type {DraftDetailDto, SessionBindingDto, TranscriptItem} from '../../shared/types'
import {Avatar, hueVars} from '../avatar'
import {AcceptModal} from '../components/AcceptExportModals'
import {cssMap} from '../cssMap'
import {FileDiffList} from '../diffView'
import {sendSessionPrompt} from '../dom'
import {filterChangesByKind, selectedKeysFor, showThinkingIndicator} from '../format'
import {tx, type Translate} from '../i18n'
import {Icon} from '../icons'
import {Popover, type PortalComp} from '../popover'
import type {FlowDeps} from '../sessionFlows'
import type {StoreSnapshot, TeamStore} from '../store'
import {SegPills, Tag, TmMarkdown, TmModal} from '../uiAtoms'
import {ChangeCards, kindLabelKey} from './ChangeCards'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/workbench.module.css'

const css = cssMap(cssMod)
const base = cssMap(baseMod)

const EMPTY_TRANSCRIPT: readonly TranscriptItem[] = []
const SUGGESTION_KEYS = ['wb.newSuggestion1', 'wb.newSuggestion2', 'wb.newSuggestion3'] as const

type DraftActionItem = Extract<TranscriptItem, {kind: 'draft-action'}>
type DraftMode = 'semantic' | 'file'

export interface TrainingWorkbenchProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  flows: FlowDeps
  sessionId: string
}

export interface SessionMenuItem {
  sessionId: string
  title: string
  tmSlug: string
  current: boolean
  kind: SessionBindingDto['kind']
}

export function shouldSendOnKey(key: string, shiftKey: boolean, isComposing: boolean, keyCode: number): boolean {
  return key === 'Enter' && !shiftKey && !isComposing && keyCode !== 229
}

export function pickTranscriptScrollTarget(list: HTMLElement | null): void {
  if (list !== null) list.scrollTop = list.scrollHeight
}

export function shouldLoadOlderOnScroll(scrollTop: number, loadingOlder: boolean, hasMoreBefore: boolean): boolean {
  return scrollTop < 40 && !loadingOlder && hasMoreBefore
}

export function errorMessageOf(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message !== '') return err.message
  return fallback
}

export function sessionMenuItems(bindings: readonly SessionBindingDto[], tmSlug: string, currentSessionId: string, currentTitle: string): SessionMenuItem[] {
  const filtered = bindings.filter(b => b.tmSlug === tmSlug || (tmSlug === '' && b.purpose === 'create'))
  const items = filtered.map((b): SessionMenuItem => ({
    sessionId: b.sessionId,
    title: b.title !== '' ? b.title : b.sessionId,
    tmSlug: b.tmSlug,
    current: b.sessionId === currentSessionId,
    kind: b.kind,
  }))
  if (!items.some(item => item.sessionId === currentSessionId)) {
    const curBinding = bindings.find(b => b.sessionId === currentSessionId)
    items.push({sessionId: currentSessionId, title: currentTitle !== '' ? currentTitle : currentSessionId, tmSlug, current: true, kind: curBinding?.kind ?? 'training'})
  }
  return items
}

export function findDraftCard(root: ParentNode | null, path: string | null): HTMLElement | null {
  if (root === null) return null
  const cards = Array.from(root.querySelectorAll<HTMLElement>('[data-chg-key]'))
  const first = cards.at(0) ?? null
  if (path === null) return first
  return cards.find(card => card.getAttribute('data-chg-key') === path || card.textContent.includes(path)) ?? first
}

export function parseKindFilter(raw: string): ChangeKind | 'all' {
  if (raw === 'all') return 'all'
  const found = CHANGE_KIND_ORDER.find(kind => kind === raw)
  return found ?? 'all'
}

function TranscriptRow(props: {item: TranscriptItem; t: Translate; hue: HueKey; slug: string; active: boolean; onDraftAction: (item: DraftActionItem) => void}): ReactElement {
  const {item, t} = props
  switch (item.kind) {
    case 'user':
      return (
        <div className={css.msgRowUser} data-msg-kind="user">
          <div className={css.userBubble}>{item.text}</div>
        </div>
      )
    case 'assistant':
      return (
        <div className={css.msgRowAssistant} data-msg-kind="assistant">
          <Avatar slug={props.slug} hue={props.hue} title={t('wb.coachName')} size={22} />
          <div className={css.assistantCol}>
            <span className={css.coachLabel}>{t('wb.coachName')}</span>
            <div className={css.assistantBubble}>
              <TmMarkdown text={item.text} t={t} variant="compact" />
            </div>
          </div>
        </div>
      )
    case 'draft-action':
      return (
        <div className={css.msgRowAction} data-msg-kind="draft-action">
          <button
            type="button"
            className={props.active ? `${css.actionPill} ${css.actionPillActive}` : css.actionPill}
            data-action-key={item.key}
            onClick={() => {
              props.onDraftAction(item)
            }}
          >
            <Icon name="tool" size={12} />
            <span className={base.mono}>{item.toolName}</span>
            <span className={css.actionHint}>{t('wb.draftActionHint')}</span>
            {item.path !== null ? <span className={`${base.mono} ${css.actionPath}`}>{item.path}</span> : null}
          </button>
        </div>
      )
  }
}

function Composer(props: {store: TeamStore; t: Translate; flows: FlowDeps; sessionId: string; listRef: RefObject<HTMLDivElement | null>}): ReactElement {
  const {store, t, flows, sessionId, listRef} = props
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const doSend = async (): Promise<void> => {
    const trimmed = text.trim()
    if (trimmed === '' || sending) return
    const prev = text
    setSending(true)
    setSendError('')
    try {
      await sendSessionPrompt(flows.sessions, sessionId, trimmed)
      setText('')
      void store.ensureTranscript(sessionId, true)
      void store.ensureWorkbench(sessionId, true)
      pickTranscriptScrollTarget(listRef.current)
    } catch (err: unknown) {
      setText(prev)
      setSendError(errorMessageOf(err, t('wb.send')))
    } finally {
      setSending(false)
    }
  }

  const handleSendClick = (): void => {
    void doSend()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    const nativeShape: {keyCode?: number} = e.nativeEvent
    if (!shouldSendOnKey(e.key, e.shiftKey, e.nativeEvent.isComposing, nativeShape.keyCode ?? 0)) return
    e.preventDefault()
    void doSend()
  }

  const applySuggestion = (value: string): void => {
    setText(value)
    setSendError('')
    textareaRef.current?.focus()
  }

  return (
    <div className={css.composer} data-testid="wb-composer">
      <div className={css.chipRow}>
        {SUGGESTION_KEYS.map(key => (
          <button
            key={key}
            type="button"
            className={css.chip}
            data-suggestion-key={key}
            onClick={() => {
              applySuggestion(tx(t, key))
            }}
          >
            {tx(t, key)}
          </button>
        ))}
      </div>
      <div className={css.inputRow}>
        <textarea
          ref={textareaRef}
          className={css.textarea}
          rows={3}
          value={text}
          placeholder={t('wb.placeholder')}
          aria-label={t('wb.placeholder')}
          data-testid="wb-composer-input"
          onInput={e => {
            setText(e.currentTarget.value)
          }}
          onKeyDown={handleKeyDown}
        />
      </div>
      <div className={css.sendRow}>
        {sendError !== '' ? (
          <span className={css.errorLine} role="alert" data-testid="wb-send-error">
            {sendError}
          </span>
        ) : null}
        <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`} disabled={text.trim() === '' || sending} data-testid="wb-send" onClick={handleSendClick}>
          <Icon name="send" size={13} />
          <span>{t('wb.send')}</span>
        </button>
      </div>
    </div>
  )
}

function ArchivedNotice(props: {store: TeamStore; t: Translate; sessionId: string; memberSlug: string}): ReactElement {
  const {store, t, sessionId, memberSlug} = props
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState('')

  const handleRestore = async (): Promise<void> => {
    setRestoring(true)
    setRestoreError('')
    try {
      await store.restoreMember(memberSlug)
      store.pushNotice(t('wb.archiveRestored'))
      await store.ensureWorkbench(sessionId, true)
    } catch (err: unknown) {
      setRestoreError(errorMessageOf(err, t('wb.restore')))
    } finally {
      setRestoring(false)
    }
  }

  return (
    <div className={css.archivedBox} data-testid="wb-archived">
      <p className={css.archivedText}>{t('wb.archivedNotice')}</p>
      <div className={css.archivedActions}>
        <button
          type="button"
          className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
          disabled={restoring}
          data-testid="wb-restore"
          onClick={() => {
            void handleRestore()
          }}
        >
          {restoring ? t('common.loading') : t('wb.restore')}
        </button>
      </div>
      {restoreError !== '' ? (
        <div className={css.errorLine} role="alert" data-testid="wb-restore-error">
          {restoreError}
        </div>
      ) : null}
    </div>
  )
}

function ActiveDraftBody(props: {draft: DraftDetailDto; store: TeamStore; t: Translate; snap: StoreSnapshot; sessionId: string}): ReactElement {
  const {draft, store, t, snap, sessionId} = props
  const draftId = draft.meta.id
  const mode: DraftMode = snap.perDraftUi[draftId]?.mode ?? 'semantic'
  const kindFilter = parseKindFilter(snap.perDraftUi[draftId]?.kindFilter ?? 'all')
  const itemKeys = draft.items.map(item => item.changeKey)
  const selectedKeys = selectedKeysFor(itemKeys, snap.draftSelection[draftId])
  const allSelected = itemKeys.length > 0 && selectedKeys.length === itemKeys.length
  const visibleItems = filterChangesByKind(draft.items, kindFilter)
  const [onlyChanges, setOnlyChanges] = useState(false)

  const [acceptOpen, setAcceptOpen] = useState(false)

  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardBusy, setDiscardBusy] = useState(false)
  const [discardError, setDiscardError] = useState('')

  const modeOptions: Array<{value: DraftMode; label: string}> = [
    {value: 'semantic', label: t('diff.semanticMode')},
    {value: 'file', label: t('diff.fileMode')},
  ]

  const handleModeChange = (next: DraftMode): void => {
    store.setDraftUi(draftId, {mode: next})
  }

  const handleToggleKey = (key: string): void => {
    store.toggleDraftKey(draftId, key)
  }

  const handleToggleAll = (): void => {
    store.setAllDraftKeys(draftId, !allSelected)
  }

  const closeAccept = (): void => {
    setAcceptOpen(false)
  }

  const openAccept = (): void => {
    setAcceptOpen(true)
  }

  const submitAccept = async (req: {draftId: string; changeKeys: string[]; newVersion?: string; note?: string}): Promise<unknown> => {
    const allSelectedNow = req.changeKeys.length === itemKeys.length
    const res = await store.acceptDraft({
      draftId: req.draftId,
      ...(allSelectedNow ? {} : {changeKeys: req.changeKeys}),
      ...(req.newVersion !== undefined ? {newVersion: req.newVersion} : {}),
      ...(req.note !== undefined ? {note: req.note} : {}),
    })
    await Promise.all([store.ensureWorkbench(sessionId, true), store.ensureTranscript(sessionId, true)])
    store.pushNotice(t('notice.accepted'))
    return res
  }

  const closeDiscard = (): void => {
    if (!discardBusy) setDiscardOpen(false)
  }

  const openDiscard = (): void => {
    setDiscardError('')
    setDiscardOpen(true)
  }

  const confirmDiscard = async (): Promise<void> => {
    setDiscardBusy(true)
    setDiscardError('')
    try {
      await store.discardDraft(draftId)
      await store.ensureWorkbench(sessionId, true)
      store.pushNotice(t('notice.discarded'))
      setDiscardOpen(false)
    } catch (err: unknown) {
      setDiscardError(errorMessageOf(err, t('wb.discardThis')))
    } finally {
      setDiscardBusy(false)
    }
  }

  return (
    <div className={css.draftBody}>
      <div className={css.draftMetaRow}>
        {draft.meta.baseVersion !== null ? <Tag tone="neutral">{`${t('draft.baseTag')} v${draft.meta.baseVersion}`}</Tag> : <Tag tone="neutral">{t('draft.baseTag')}</Tag>}
        {draft.currentVersion !== null ? <Tag tone="live">{`v${draft.currentVersion}`}</Tag> : <Tag tone="neutral">{t('draft.alignedTag')}</Tag>}
      </div>
      {draft.stats.overlapCount > 0 ? (
        <div className={css.overlapBanner} data-testid="wb-overlap-banner">
          {t('draft.overlapBanner')}
        </div>
      ) : null}
      <div className={css.draftToolbar}>
        <SegPills options={modeOptions} value={mode} onChange={handleModeChange} ariaLabel={t('wb.currentDraft')} />
        <select
          className={css.kindSelect}
          aria-label={t('common.filter')}
          value={kindFilter}
          data-testid="wb-kind-filter"
          onChange={e => {
            store.setDraftUi(draftId, {kindFilter: e.currentTarget.value})
          }}
        >
          <option value="all">{t('common.all')}</option>
          {CHANGE_KIND_ORDER.map(kind => (
            <option key={kind} value={kind}>
              {t(kindLabelKey[kind])}
            </option>
          ))}
        </select>
      </div>
      <div className={css.selectionRow}>
        <span className={css.selectedCount} data-testid="wb-selected-count">{`${t('draft.selectedLabel')}: ${selectedKeys.length} / ${itemKeys.length}`}</span>
        <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="wb-select-all" onClick={handleToggleAll}>
          {allSelected ? t('common.clear') : t('common.all')}
        </button>
        <label className={css.checkLabel}>
          <input
            type="checkbox"
            checked={onlyChanges}
            data-testid="wb-only-changes"
            onChange={e => {
              setOnlyChanges(e.currentTarget.checked)
            }}
          />
          <span>{t('diff.onlyChanges')}</span>
        </label>
      </div>
      {mode === 'file' ? (
        <div className={css.diffScroll} data-testid="wb-file-diffs">
          <FileDiffList files={draft.fileDiffs} t={t} />
        </div>
      ) : (
        <div className={css.semanticScroll} data-testid="wb-semantic-cards">
          <ChangeCards items={visibleItems} t={t} selectable={false} selectedKeys={selectedKeys} onlyChanges={onlyChanges} />
        </div>
      )}
      <div className={css.actionBar}>
        <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="wb-open-discard" onClick={openDiscard}>
          {t('wb.discardThis')}
        </button>
        <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnSm} ${css.acceptBtn}`} data-testid="wb-open-accept" onClick={openAccept}>
          {t('wb.acceptThis')}
        </button>
      </div>
      {acceptOpen ? (
        <AcceptModal
          key={draftId}
          open={acceptOpen}
          draftId={draftId}
          draftTitle={draft.meta.title}
          items={draft.items}
          suggestedVersion={draft.suggestedVersion}
          selectedKeys={selectedKeys}
          t={t}
          closeLabel={t('common.close')}
          onClose={closeAccept}
          onToggleKey={handleToggleKey}
          onSubmit={submitAccept}
          testIdPrefix="wb-accept"
        />
      ) : null}
      <TmModal
        open={discardOpen}
        onClose={closeDiscard}
        title={t('modal.discardTitle')}
        closeLabel={t('common.close')}
        description={t('modal.discardDesc')}
        tone="warning"
        footer={
          <div className={css.modalFooter}>
            <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="wb-discard-cancel" onClick={closeDiscard}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className={`${base.btn} ${base.btnPrimary} ${base.btnSm}`}
              disabled={discardBusy}
              data-testid="wb-discard-confirm"
              onClick={() => {
                void confirmDiscard()
              }}
            >
              {t('common.confirm')}
            </button>
          </div>
        }
      >
        <div className={css.discardBody}>
          <span>{draft.meta.title}</span>
          {discardError !== '' ? (
            <div className={css.errorLine} role="alert" data-testid="wb-discard-error">
              {discardError}
            </div>
          ) : null}
        </div>
      </TmModal>
    </div>
  )
}

export function TrainingWorkbench(props: TrainingWorkbenchProps): ReactElement {
  const {store, t, portal, flows, sessionId} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const wb = snap.workbench[sessionId]?.data ?? null
  const tr = snap.transcripts[sessionId]
  const activeDraft = wb?.activeDraft ?? null
  const draftId = activeDraft !== null ? activeDraft.meta.id : null
  const transcriptItems: readonly TranscriptItem[] = tr?.items ?? EMPTY_TRANSCRIPT
  const running = tr?.running ?? false

  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [diffOpen, setDiffOpen] = useState(true)
  const [activeActionKey, setActiveActionKey] = useState<string | null>(null)
  const switcherRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const rightRef = useRef<HTMLElement | null>(null)
  const initialScrollSidRef = useRef('')
  const pendingActionPathRef = useRef<string | null>(null)

  useEffect(() => {
    void store.ensureWorkbench(sessionId)
    void store.ensureTranscript(sessionId)
    void store.ensureSessionBindings()
    void store.ensureOverview()
    void store.ensureMode(sessionId)
  }, [store, sessionId])

  useEffect(() => {
    if (draftId !== null) void store.ensureDraftDetail(draftId)
  }, [store, draftId])

  useEffect(() => {
    if (transcriptItems.length === 0 || initialScrollSidRef.current === sessionId) return
    initialScrollSidRef.current = sessionId
    pickTranscriptScrollTarget(listRef.current)
  }, [sessionId, transcriptItems])

  useEffect(() => {
    const path = pendingActionPathRef.current
    if (path === null || !diffOpen) return
    const card = findDraftCard(rightRef.current, path)
    if (card !== null) {
      pendingActionPathRef.current = null
      card.scrollIntoView({block: 'center'})
    }
  }, [diffOpen, activeDraft])

  const binding = wb?.binding ?? null
  const fallbackBinding = snap.sessionBindings.find(b => b.sessionId === sessionId)
  const bindingRow = binding ?? fallbackBinding
  const bindingTitle = bindingRow?.title ?? ''
  const sessionTitle = bindingTitle !== '' ? bindingTitle : sessionId
  const fallbackSlug = activeDraft !== null ? activeDraft.meta.tmSlug : snap.selection.memberId
  const memberSlug = bindingRow?.tmSlug ?? fallbackSlug
  const memberSummary = snap.overview?.teammates.find(m => m.slug === memberSlug)
  const summaryTitle = memberSummary?.title ?? ''
  const memberTitle = activeDraft?.memberTitle ?? (summaryTitle !== '' ? summaryTitle : memberSlug)
  const memberHue: HueKey = activeDraft?.memberHue ?? memberSummary?.hue ?? 'mist'
  const modeDto = snap.modes[sessionId]
  const currentVersion = activeDraft?.currentVersion ?? memberSummary?.version ?? null
  const versionLabel = currentVersion !== null ? `v${currentVersion}` : t('detail.factVersion')
  const menuItems = sessionMenuItems(snap.sessionBindings, memberSlug, sessionId, sessionTitle)

  const closeSwitcher = (): void => {
    setSwitcherOpen(false)
  }

  const toggleSwitcher = (): void => {
    setSwitcherOpen(!switcherOpen)
  }

  const toggleDiffOpen = (): void => {
    setDiffOpen(!diffOpen)
  }

  const closeDiff = (): void => {
    setDiffOpen(false)
  }

  const handlePickSession = (item: SessionMenuItem): void => {
    setSwitcherOpen(false)
    if (item.current) return
    if (item.kind === 'chat') {
      const ui = flows.uiWorkspace
      if (ui === undefined) {
        store.pushNotice(t('notice.noWorkspace'))
      } else {
        ui.openSession(item.sessionId)
      }
      return
    }
    store.dispatchSelection({type: 'openSessionView', sessionId: item.sessionId, memberId: item.tmSlug})
  }

  const handleViewAllSessions = (): void => {
    setSwitcherOpen(false)
    store.dispatchSelection({type: 'openMemberSessions', memberId: memberSlug})
  }

  const handleAllDrafts = (): void => {
    store.dispatchSelection({type: 'selectMember', memberId: memberSlug, tab: 'training', hasDrafts: true})
  }

  const handleOpenNative = (): void => {
    const ui = flows.uiWorkspace
    if (ui === undefined) {
      store.pushNotice(t('notice.noWorkspace'))
    } else {
      ui.openSession(sessionId)
    }
  }

  const handleTranscriptScroll = (e: UIEvent<HTMLDivElement>): void => {
    const el = e.currentTarget
    if (shouldLoadOlderOnScroll(el.scrollTop, tr?.loadingOlder ?? false, tr?.hasMoreBefore ?? false)) void store.loadOlderTranscript(sessionId)
  }

  const handleDraftAction = (item: DraftActionItem): void => {
    setActiveActionKey(item.key)
    setDiffOpen(true)
    if (diffOpen) {
      const card = findDraftCard(rightRef.current, item.path)
      if (card !== null) card.scrollIntoView({block: 'center'})
    } else {
      pendingActionPathRef.current = item.path
    }
  }

  return (
    <div className={css.workbench} style={hueVars(memberHue)} data-testid="wb-root">
      <header className={css.contextBar} data-testid="wb-context-bar">
        <div className={css.contextLeft}>
          <Avatar slug={memberSlug} hue={memberHue} title={memberTitle} size={28} />
          <div className={css.switcherWrap}>
            <button
              ref={switcherRef}
              type="button"
              className={css.switcherBtn}
              aria-label={t('wb.sessionSwitcher')}
              aria-expanded={switcherOpen}
              aria-haspopup="menu"
              data-testid="wb-switcher"
              onClick={toggleSwitcher}
            >
              <span className={css.sessionTitle}>{sessionTitle}</span>
              <Icon name="chevronDown" size={14} />
            </button>
            <Popover open={switcherOpen} onClose={closeSwitcher} anchorRef={switcherRef} portal={portal} t={t} align="start" ariaLabel={t('wb.sessionSwitcher')}>
              <div className={css.menuList}>
                {menuItems.map(item => (
                  <button
                    key={item.sessionId}
                    type="button"
                    role="menuitem"
                    data-session-option={item.sessionId}
                    data-current={item.current ? 'true' : 'false'}
                    className={item.current ? `${css.menuItem} ${css.menuItemActive}` : css.menuItem}
                    onClick={() => {
                      handlePickSession(item)
                    }}
                  >
                    <Icon name="training" size={13} />
                    <span>{item.title}</span>
                    {item.current ? <Icon name="check" size={12} /> : null}
                  </button>
                ))}
              </div>
              <div className={css.menuFooter}>
                <button type="button" role="menuitem" className={css.menuFooterBtn} data-testid="wb-view-all-sessions" onClick={handleViewAllSessions}>
                  {t('wb.viewAllSessions')}
                </button>
              </div>
            </Popover>
          </div>
          <Tag tone="hue">{bindingRow?.kind === 'chat' ? t('kind.chat') : t('kind.training')}</Tag>
          <Tag tone="neutral" className={base.mono}>
            {versionLabel}
          </Tag>
          {modeDto?.locked === true ? (
            <span data-testid="wb-lock-tag">
              <Tag tone="draft">{t('mode.trainingLocked')}</Tag>
            </span>
          ) : null}
        </div>
        <div className={css.contextRight}>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} aria-pressed={diffOpen} data-testid="wb-toggle-draft" onClick={toggleDiffOpen}>
            <span>{t('wb.currentDraft')}</span>
            {activeDraft !== null ? <span className={base.mono}>{activeDraft.items.length}</span> : null}
          </button>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="wb-all-drafts" onClick={handleAllDrafts}>
            {t('wb.allDrafts')}
          </button>
          <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnSm}`} data-testid="wb-open-native" onClick={handleOpenNative}>
            <Icon name="external" size={13} />
            <span>{t('wb.openNative')}</span>
          </button>
        </div>
      </header>
      {wb === null ? (
        <div className={css.loadingState} data-testid="wb-loading">
          {t('common.loading')}
        </div>
      ) : (
        <div className={css.bodyGrid} data-diff-open={diffOpen ? 'true' : 'false'}>
          <section className={css.leftPane} data-testid="wb-chat-pane" data-readonly={wb.archived ? 'true' : 'false'}>
            <div ref={listRef} className={css.transcriptScroll} data-testid="wb-transcript-list" onScroll={handleTranscriptScroll}>
              {tr?.hasMoreBefore === true ? (
                <div className={css.olderRow} data-testid="wb-load-older" data-loading={tr.loadingOlder ? 'true' : 'false'}>
                  {tr.loadingOlder ? t('common.loadingMore') : ''}
                </div>
              ) : null}
              {transcriptItems.length === 0 ? (
                <div className={css.emptyHint} data-testid="wb-empty-hint">
                  {t('wb.emptyHint')}
                </div>
              ) : null}
              {transcriptItems.map(item => (
                <TranscriptRow key={item.key} item={item} t={t} hue={memberHue} slug={memberSlug} active={item.key === activeActionKey} onDraftAction={handleDraftAction} />
              ))}
              {showThinkingIndicator(running, transcriptItems) ? (
                <div className={css.shimmer} data-testid="wb-thinking">
                  {t('wb.thinking')}
                </div>
              ) : null}
            </div>
            {wb.archived ? (
              <ArchivedNotice store={store} t={t} sessionId={sessionId} memberSlug={memberSlug} />
            ) : (
              <Composer key={sessionId} store={store} t={t} flows={flows} sessionId={sessionId} listRef={listRef} />
            )}
          </section>
          {diffOpen && !wb.archived ? (
            <aside ref={rightRef} className={css.rightPane} data-testid="wb-draft-pane">
              <div className={css.draftHead}>
                <h3 className={css.draftTitle}>{activeDraft !== null ? activeDraft.meta.title : t('wb.noDraftYet')}</h3>
                <button type="button" className={base.iconBtn} aria-label={t('common.close')} data-testid="wb-close-draft" onClick={closeDiff}>
                  <Icon name="close" size={14} />
                </button>
              </div>
              {activeDraft !== null ? (
                <ActiveDraftBody key={activeDraft.meta.id} draft={activeDraft} store={store} t={t} snap={snap} sessionId={sessionId} />
              ) : (
                <div className={css.noDraft} data-testid="wb-no-draft">
                  <div className={css.noDraftTitle}>{t('wb.noDraftYet')}</div>
                  <p className={css.noDraftHint}>{t('wb.emptyHint')}</p>
                </div>
              )}
            </aside>
          ) : null}
        </div>
      )}
    </div>
  )
}
