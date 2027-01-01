import {useState, type ReactElement} from 'react'
import {cssMap} from '../cssMap'
import {Icon} from '../icons'
import {TmModal} from '../uiAtoms'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/modals.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

export interface ConfirmModalProps {
  open: boolean
  title: string
  desc?: string
  confirmLabel: string
  cancelLabel: string
  closeLabel: string
  tone?: 'warning' | 'default'
  onClose: () => void
  onConfirm: () => Promise<void>
}

export function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  if (typeof err === 'number' || typeof err === 'boolean') return String(err)
  return 'Request failed'
}

export function ConfirmModal(props: ConfirmModalProps): ReactElement {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleClose = (): void => {
    if (busy) return
    setError('')
    props.onClose()
  }

  const runConfirm = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      await props.onConfirm()
      props.onClose()
    } catch (err: unknown) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const handleConfirmClick = (): void => {
    void runConfirm()
  }

  const warning = props.tone === 'warning'
  const confirmClass = warning ? `${base.btn} ${base.btnMd} ${css.dangerBtn}` : `${base.btn} ${base.btnMd} ${base.btnPrimary}`
  const footer = (
    <div className={css.footer}>
      <button type="button" className={`${base.btn} ${base.btnOutline} ${base.btnMd}`} aria-disabled={busy} onClick={handleClose}>
        {props.cancelLabel}
      </button>
      <button type="button" className={confirmClass} disabled={busy} onClick={handleConfirmClick}>
        {props.confirmLabel}
      </button>
    </div>
  )

  return (
    <TmModal open={props.open} onClose={handleClose} title={props.title} closeLabel={props.closeLabel} description={props.desc} tone={warning ? 'warning' : undefined} footer={footer}>
      {error !== '' ? (
        <p role="alert" className={css.error}>
          <Icon name="warning" size={14} />
          <span>{error}</span>
        </p>
      ) : null}
    </TmModal>
  )
}
