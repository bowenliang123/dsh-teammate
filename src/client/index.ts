import {createElement as h, type ReactElement} from 'react'
import {COMPOSER_SLOT, PLUGIN_NAME} from '../shared/constants'
import {createApi} from './api'
import {createComposerPillComponent} from './composerPill'
import {DICTS, type Translate} from './i18n'
import {buildFlowDeps, createLiveSessionsSource, createRpcCaller, getConnectionClient} from './serviceGuards'
import type {ClientCtx} from './services'
import {TeamStore} from './store'
import {installFallbackStyles} from './styleSheets'
import {TeamPage, TeamPanelIcon} from './teamPanel'

export const name = PLUGIN_NAME
export const inject = ['slots', 'locale']

export function apply(ctx: ClientCtx): void {
  installFallbackStyles(ctx)
  ctx.effect(() => ctx.locale.register(PLUGIN_NAME, DICTS), `${PLUGIN_NAME}: dictionaries`)
  const tBound = ctx.locale.bind(PLUGIN_NAME)
  ctx.effect(
    () => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({name: 'sidebar.panellist', id: PLUGIN_NAME, order: 30, label: () => tBound('title'), locale: PLUGIN_NAME}, TeamPanelIcon)),
    `${PLUGIN_NAME}: sidebar entry`,
  )

  const wireRuntime = (scope: ClientCtx): void => {
    const conn = getConnectionClient(scope.get('connection'))
    const api = createApi(createRpcCaller(conn))
    const flows = buildFlowDeps(serviceName => scope.get(serviceName), api)
    const liveSource = createLiveSessionsSource(scope.get('sessions'))
    const store = new TeamStore({api})
    scope.effect(() => {
      store.start()
      return () => {
        store.dispose()
      }
    }, `${PLUGIN_NAME}: store`)

    const PageComp = (p: {t?: Translate}): ReactElement => h(TeamPage, {store, api, t: p.t ?? tBound, flows, liveSource})
    scope.effect(() => scope.slots.inject('main', () => scope.slots.register({name: 'main', key: PLUGIN_NAME, locale: PLUGIN_NAME}, PageComp)), `${PLUGIN_NAME}: main page`)

    const PillComp = createComposerPillComponent({store, api})
    scope.effect(
      () => scope.slots.inject(COMPOSER_SLOT, () => scope.slots.register({name: COMPOSER_SLOT, id: 'teammate-mode', order: 50, locale: PLUGIN_NAME}, PillComp)),
      `${PLUGIN_NAME}: composer pill`,
    )
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions', 'connection', 'uiWorkspace', 'conversation'], scope => {
      wireRuntime(scope)
    })
  } else {
    wireRuntime(ctx)
  }
}
