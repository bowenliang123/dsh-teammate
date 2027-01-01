import {useEffect, useRef, useState, type CSSProperties, type ReactElement, type ReactNode, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {cssMap} from './cssMap'
import {computePopoverPosition} from './format'
import type {Translate} from './i18n'
import cssMod from './styles/primitives.module.css'

const css = cssMap(cssMod)

export {computePopoverPosition}

export type PortalComp = (props: {children: ReactNode}) => ReactElement

export const DefaultPortal: PortalComp = ({children}) => createPortal(children, document.body)

const MENU_WIDTH = 260
const FALLBACK_RECT = {top: 12, bottom: 40, left: 12, right: 32, width: 20, height: 28}

export function Popover(props: {
  open: boolean
  onClose: () => void
  anchorRef?: RefObject<HTMLElement | null>
  anchorEl?: HTMLElement | null
  t?: Translate
  portal?: PortalComp
  align?: 'start' | 'end'
  className?: string
  children: ReactNode
  ariaLabel?: string
}): ReactElement | null {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [, setResizeTick] = useState(0)
  useEffect(() => {
    if (!props.open) return
    const anchor = props.anchorEl ?? props.anchorRef?.current ?? null
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      const menu = menuRef.current
      if (menu?.contains(target)) return
      if (anchor?.contains(target)) return
      props.onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        props.onClose()
        anchor?.focus()
      }
    }
    const onResize = (): void => {
      setResizeTick(n => n + 1)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [props.open, props.onClose, props.anchorEl, props.anchorRef])
  if (!props.open) return null
  const anchor = props.anchorEl ?? props.anchorRef?.current ?? null
  const rect = anchor === null ? FALLBACK_RECT : anchor.getBoundingClientRect()
  const pos = computePopoverPosition(rect, window.innerWidth, window.innerHeight, MENU_WIDTH, props.align ?? 'start')
  const style: CSSProperties =
    pos.placement === 'bottom' ? {position: 'fixed', left: pos.left, top: pos.top, maxHeight: pos.maxHeight} : {position: 'fixed', left: pos.left, bottom: pos.bottom, maxHeight: pos.maxHeight}
  const className = props.className === undefined ? css.menu : `${css.menu} ${props.className}`
  const Portal = props.portal ?? DefaultPortal
  return (
    <Portal>
      <div ref={menuRef} className={className} role="menu" aria-label={props.ariaLabel} style={style}>
        {props.children}
      </div>
    </Portal>
  )
}
