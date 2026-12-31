import {createElement as h, type ReactElement} from 'react'
import {createPortal} from 'react-dom'
import {DICTS} from './i18n'
import {PLUGIN_NAME} from './meta'
import type {ClientCtx} from './services'
import {installFallbackStyles} from './styleSheets'
import {TeamPage, TeamPanelIcon} from './teamPanel'
import './styles/badge.css'
import './styles/teamPage.css'

const HELLO_TEXT = 'hello dsh-teamate'
const OVERLAY_SLOT = 'conversation.input.overlay'
const PANEL_ORDER = 30

function HelloBadge(): ReactElement {
  return createPortal(h('div', {className: 'dsh-teammate-badge', 'data-plugin': PLUGIN_NAME}, HELLO_TEXT), document.body)
}

export function apply(ctx: ClientCtx): void {
  installFallbackStyles(ctx)
  ctx.effect(() => ctx.slots.inject(OVERLAY_SLOT, () => ctx.slots.register({name: OVERLAY_SLOT, id: PLUGIN_NAME, order: 100}, HelloBadge)), `${PLUGIN_NAME}: chat bottom-right greeting`)
  ctx.effect(() => ctx.locale.register(PLUGIN_NAME, DICTS), `${PLUGIN_NAME}: dictionaries`)
  const t = ctx.locale.bind(PLUGIN_NAME)
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({name: 'main', key: PLUGIN_NAME, locale: PLUGIN_NAME}, TeamPage)), `${PLUGIN_NAME}: team page`)
  ctx.effect(
    () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name: 'sidebar.panellist', id: PLUGIN_NAME, order: PANEL_ORDER, label: () => t('title')}, TeamPanelIcon)),
    `${PLUGIN_NAME}: sidebar entry`,
  )
}

export const name = PLUGIN_NAME
export const inject = ['slots', 'locale']
