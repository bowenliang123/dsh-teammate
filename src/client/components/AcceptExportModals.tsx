import {useId, useState, type FormEvent, type ReactElement} from 'react'
import {CLIENT_ROUTES, type ChangeKind} from '../../shared/constants'
import type {ChangeItemDto} from '../../shared/types'
import {cssMap} from '../cssMap'
import {downloadFile} from '../dom'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import {Tag, TmModal} from '../uiAtoms'
import {messageOf} from './ConfirmModal'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/modals.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const KIND_LABEL_KEY: Record<ChangeKind, string> = {
  prompt: 'change.promptKind',
  context: 'change.contextKind',
  skill: 'change.skillKind',
  resource: 'change.resourceKind',
  permission: 'change.permissionKind',
  profile: 'change.profileKind',
}

export interface KindCount {
  kind: ChangeKind
  count: number
}

export interface AcceptModalProps {
  open: boolean
  draftId: string
  draftTitle: string
  items: readonly ChangeItemDto[]
  suggestedVersion: string
  selectedKeys: readonly string[]
  t: Translate
  closeLabel: string
  onClose: () => void
  onToggleKey: (changeKey: string) => void
  onSubmit: (req: {draftId: string; changeKeys: string[]; newVersion?: string; note?: string}) => Promise<unknown>
  onAccepted?: (result: unknown) => void
  testIdPrefix?: string
}

export interface ExportModalProps {
  open: boolean
  slug: string
  hasLocalResources: boolean
  t: Translate
  closeLabel: string
  memberTitle?: string
  onClose: () => void
}

export function summarizeSelectedKinds(selectedItems: readonly ChangeItemDto[]): KindCount[] {
  const counts = new Map<ChangeKind, number>()
  for (const item of selectedItems) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
  }
  const out: KindCount[] = []
  for (const [kind, count] of counts) {
    out.push({kind, count})
  }
  return out
}

export function buildExportDownloadUrl(slug: string, mode: 'package' | 'archive', includeResources: boolean): string {
  const params = new URLSearchParams()
  params.set('slug', slug)
  params.set('mode', mode)
  params.set('includeResources', includeResources ? 'true' : 'false')
  return `${CLIENT_ROUTES.export}?${params.toString()}`
}

export function AcceptModal(props: AcceptModalProps): ReactElement {
  const [version, setVersion] = useState(() => props.suggestedVersion)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idPrefix = props.testIdPrefix ?? 'accept-modal'
  const formId = useId()

  const selectedItems = props.items.filter(item => props.selectedKeys.includes(item.changeKey))
  const summary = summarizeSelectedKinds(selectedItems)
  const canSubmit = !busy && props.selectedKeys.length > 0
  let overlapCount = 0
  for (const item of props.items) {
    if (item.overlap) overlapCount += 1
  }

  const handleClose = (): void => {
    if (busy) return
    setError(null)
    props.onClose()
  }

  const submitAccept = async (): Promise<void> => {
    if (!canSubmit) return
    setBusy(true)
    setError(null)
    const trimmedVersion = version.trim()
    const trimmedNote = note.trim()
    try {
      const result = await props.onSubmit({
        draftId: props.draftId,
        changeKeys: [...props.selectedKeys],
        ...(trimmedVersion !== '' ? {newVersion: trimmedVersion} : {}),
        ...(trimmedNote !== '' ? {note: trimmedNote} : {}),
      })
      props.onAccepted?.(result)
      props.onClose()
    } catch (err: unknown) {
      setError(messageOf(err) || props.t('modal.acceptTitle'))
    } finally {
      setBusy(false)
    }
  }

  const handleConfirmClick = (): void => {
    void submitAccept()
  }

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submitAccept()
  }

  const footer = (
    <div className={css.footer}>
      <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnMd}`} aria-disabled={busy} data-testid={`${idPrefix}-cancel`} onClick={handleClose}>
        {props.t('modal.cancel')}
      </button>
      <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`} disabled={!canSubmit} data-testid={`${idPrefix}-confirm`} onClick={handleConfirmClick}>
        {props.t('modal.confirmPublish')}
      </button>
    </div>
  )

  return (
    <TmModal open={props.open} onClose={handleClose} title={props.t('modal.acceptTitle')} closeLabel={props.closeLabel} description={props.t('modal.acceptDesc')} wide footer={footer}>
      <form id={formId} className={css.stack} onSubmit={handleFormSubmit}>
        <div className={css.draftBar}>
          <span className={css.draftName}>{props.draftTitle}</span>
          <span className={`${css.countMono} ${base.mono}`}>{`${props.t('draft.selectedLabel')} ${props.selectedKeys.length} / ${props.items.length}`}</span>
        </div>
        <div className={css.chips} data-role="kind-summary">
          {summary.map(entry => (
            <Tag key={entry.kind} tone="hue">
              {`${props.t(KIND_LABEL_KEY[entry.kind])} · ${entry.count}`}
            </Tag>
          ))}
        </div>
        {overlapCount > 0 ? (
          <div className={css.overlapBox} data-role="overlap-banner">
            <Icon name="warning" size={14} />
            <span>{props.t('draft.overlapBanner')}</span>
          </div>
        ) : null}
        <div className={css.fieldsGrid}>
          <label className={css.field} htmlFor={`${formId}-version`}>
            <span className={css.label}>{props.t('modal.versionLabel')}</span>
            <input
              id={`${formId}-version`}
              type="text"
              data-field="version"
              data-testid={`${idPrefix}-version`}
              className={`${css.input} ${base.mono}`}
              value={version}
              placeholder={props.suggestedVersion}
              onInput={event => {
                setVersion(event.currentTarget.value)
              }}
            />
          </label>
          <label className={css.field} htmlFor={`${formId}-note`}>
            <span className={css.label}>{props.t('modal.noteLabel')}</span>
            <textarea
              id={`${formId}-note`}
              data-field="note"
              data-testid={`${idPrefix}-note`}
              className={css.textarea}
              rows={3}
              value={note}
              onInput={event => {
                setNote(event.currentTarget.value)
              }}
            />
          </label>
        </div>
        <span className={css.listLabel}>{props.t('modal.selectChanges')}</span>
        {props.items.length === 0 ? <p className={css.empty}>{props.t('draft.emptyOpen')}</p> : null}
        <div className={css.itemList}>
          {props.items.map(item => {
            const checked = props.selectedKeys.includes(item.changeKey)
            return (
              <label key={item.changeKey} className={css.itemRow}>
                <input
                  type="checkbox"
                  checked={checked}
                  data-change-key={item.changeKey}
                  onChange={() => {
                    props.onToggleKey(item.changeKey)
                  }}
                />
                <span className={css.itemBody}>
                  <span className={css.itemTitle}>{item.title}</span>
                  <span className={css.itemTags}>
                    <Tag>{props.t(KIND_LABEL_KEY[item.kind])}</Tag>
                    {item.overlap ? <Tag tone="draft">{props.t('draft.overlapTag')}</Tag> : null}
                  </span>
                </span>
              </label>
            )
          })}
        </div>
        {error !== null ? (
          <p role="alert" className={css.error} data-testid={`${idPrefix}-error`}>
            <Icon name="warning" size={14} />
            <span>{error}</span>
          </p>
        ) : null}
      </form>
    </TmModal>
  )
}

export function ExportModal(props: ExportModalProps): ReactElement {
  const [mode, setMode] = useState<'package' | 'archive'>('package')
  const [includeResources, setIncludeResources] = useState(false)
  const groupId = useId()
  const effectiveInclude = props.hasLocalResources && includeResources

  const handleDownload = (): void => {
    downloadFile(buildExportDownloadUrl(props.slug, mode, effectiveInclude))
    props.onClose()
  }

  const footer = (
    <div className={css.footer}>
      <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnMd}`} onClick={props.onClose}>
        {props.t('modal.cancel')}
      </button>
      <button type="button" className={`${base.btn} ${base.btnPrimary} ${base.btnMd}`} onClick={handleDownload}>
        <Icon name="download" size={14} />
        <span>{props.t('modal.download')}</span>
      </button>
    </div>
  )

  return (
    <TmModal open={props.open} onClose={props.onClose} title={props.t('modal.exportTitle')} closeLabel={props.closeLabel} footer={footer}>
      <div className={css.stack}>
        <div className={css.memberLine}>
          <span className={css.draftName}>{props.memberTitle ?? props.slug}</span>
          <span className={`${css.slugMono} ${base.mono}`}>{props.slug}</span>
        </div>
        <div className={css.modeGroup} role="radiogroup" aria-label={props.t('modal.exportTitle')}>
          <label className={css.modeOption}>
            <input
              type="radio"
              name={`${groupId}-mode`}
              value="package"
              checked={mode === 'package'}
              onChange={() => {
                setMode('package')
              }}
            />
            <Icon name="file" size={15} />
            <span>{props.t('modal.exportModePackage')}</span>
          </label>
          <label className={css.modeOption}>
            <input
              type="radio"
              name={`${groupId}-mode`}
              value="archive"
              checked={mode === 'archive'}
              onChange={() => {
                setMode('archive')
              }}
            />
            <Icon name="archive" size={15} />
            <span>{props.t('modal.exportModeArchive')}</span>
          </label>
        </div>
        {props.hasLocalResources ? (
          <label className={css.checkRow}>
            <input
              type="checkbox"
              checked={includeResources}
              onChange={event => {
                setIncludeResources(event.target.checked)
              }}
            />
            <span className={css.checkText}>{props.t('modal.includeResources')}</span>
          </label>
        ) : null}
      </div>
    </TmModal>
  )
}
