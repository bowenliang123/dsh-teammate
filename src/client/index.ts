import {createElement as h, type ReactElement} from 'react'
import {createPortal} from 'react-dom'
import {PLUGIN_NAME} from './meta'
import type {ClientCtx} from './services'
import {installFallbackStyles} from './styleSheets'
import './styles/badge.css'

const HELLO_TEXT = 'hello dsh-teamate'
const OVERLAY_SLOT = 'conversation.input.overlay'

function HelloBadge(): ReactElement {
  return createPortal(h('div', {className: 'dsh-teammate-badge', 'data-plugin': PLUGIN_NAME}, HELLO_TEXT), document.body)
}

export function apply(ctx: ClientCtx): void {
  installFallbackStyles(ctx)
  ctx.effect(() => ctx.slots.inject(OVERLAY_SLOT, () => ctx.slots.register({name: OVERLAY_SLOT, id: PLUGIN_NAME, order: 100}, HelloBadge)), `${PLUGIN_NAME}: chat bottom-right greeting`)
}

export const name = PLUGIN_NAME
export const inject = ['slots']
