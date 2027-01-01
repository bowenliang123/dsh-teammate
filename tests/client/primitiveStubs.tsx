import type {KeyboardEventHandler, ReactElement, ReactNode} from 'react'
import {createPortal} from 'react-dom'

export interface MarkdownTextStubProps {
  text: string
  streaming?: boolean
  labels?: unknown
  fileMentions?: unknown
  pathImages?: unknown
  variant?: 'body' | 'compact'
  omitHtml?: boolean
  textInteractionSource?: boolean
}

export function MarkdownText({text, variant, streaming}: MarkdownTextStubProps): ReactElement {
  return (
    <div className="dsh-markdown-stub" data-primitive="markdown" data-variant={variant ?? 'body'} data-streaming={streaming === true ? 'true' : 'false'}>
      {text}
    </div>
  )
}

export interface ModalStubProps {
  open: boolean
  onClose: () => void
  title: string
  tone?: 'warning'
  description?: string
  children?: ReactNode
  footer?: ReactNode
  className?: string
  contentClassName?: string
  onKeyDownCapture?: KeyboardEventHandler<HTMLDivElement>
  headless?: boolean
  closeLabel?: string
}

export function Modal(props: ModalStubProps): ReactElement | null {
  const {open, onClose, title, description, children, footer, className, contentClassName, onKeyDownCapture, headless, closeLabel} = props
  if (!open) return null
  const body = headless ? (
    children
  ) : (
    <>
      <h2 className="tm-modal-title">{title}</h2>
      {description === undefined ? null : <p className="tm-modal-desc">{description}</p>}
      <button type="button" aria-label={closeLabel ?? 'Close'} onClick={onClose}>
        {closeLabel ?? 'Close'}
      </button>
      {children}
      {footer === undefined ? null : <div className="tm-modal-footer">{footer}</div>}
    </>
  )
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title} data-primitive="modal" className={className} onKeyDownCapture={onKeyDownCapture}>
      <div className={contentClassName}>{body}</div>
    </div>,
    document.body,
  )
}

export interface ButtonStubProps {
  children?: ReactNode
  onClick?: () => void
  disabled?: boolean
  className?: string
  type?: 'button' | 'submit'
}

export function Button({children, onClick, disabled, className, type}: ButtonStubProps): ReactElement {
  return (
    <button type={type ?? 'button'} className={className} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  )
}
