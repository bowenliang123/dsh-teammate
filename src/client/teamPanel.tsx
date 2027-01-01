import {createElement as h, useState, useSyncExternalStore, type ReactElement, useMemo} from 'react'
import sheetMarkup from '../../icon.svg?raw'
import {LIMITS} from '../shared/constants'
import type {ClientApi} from './api'
import {hueVars} from './avatar'
import {CreateModal, type CreateTab} from './components/CreateModals'
import {TopBar} from './components/TopBar'
import {cssMap} from './cssMap'
import type {Translate} from './i18n'
import {Icon} from './icons'
import {DefaultPortal} from './popover'
import type {LiveSessionsSource} from './serviceGuards'
import {startGuidedCreateFlow, type FlowDeps} from './sessionFlows'
import type {TeamStore} from './store'
import {useContainerWidth} from './useContainerWidth'
import {renderMainView} from './viewRegistry'
import {NavColumn, type LiveSessionSummary} from './views/NavColumn'
import baseMod from './styles/base.module.css'
import cssMod from './styles/team.module.css'

const base = cssMap(baseMod)
const css = cssMap(cssMod)

const svgStart = sheetMarkup.indexOf('<svg')
const innerStart = sheetMarkup.indexOf('>', svgStart) + 1
const viewBox = /viewBox="([^"]+)"/.exec(sheetMarkup.slice(svgStart, innerStart))?.[1] ?? '0 0 64 64'
const INNER_MARKUP = sheetMarkup.slice(innerStart, sheetMarkup.lastIndexOf('</svg>')).replace(/\s+id="[^"]*"/g, '')

export function TeamPanelIcon({size = 16}: {size?: number}): ReactElement {
  return h('svg', {width: size, height: size, viewBox, 'aria-hidden': true, dangerouslySetInnerHTML: {__html: INNER_MARKUP}})
}

export interface TeamPageProps {
  store: TeamStore
  api: ClientApi
  t: Translate
  flows: FlowDeps
  liveSource: LiveSessionsSource
}

export function handleCreatedNavigation(store: TeamStore, slug: string, sessionId?: string): void {
  if (sessionId !== undefined) {
    store.dispatchSelection({type: 'openSessionView', sessionId, memberId: slug})
    return
  }
  store.dispatchSelection({type: 'selectMember', memberId: slug, hasDrafts: false})
}

export function TeamPage(props: TeamPageProps): ReactElement {
  const {store, api, t, flows, liveSource} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const liveMap = useSyncExternalStore(liveSource.subscribe, liveSource.getSnapshot)
  const {ref, narrow, compact} = useContainerWidth()
  const [createModal, setCreateModal] = useState<{open: boolean; tab: CreateTab; key: number}>({open: false, tab: 'quick', key: 0})

  const openCreate = (tab: CreateTab): void => {
    setCreateModal(prev => ({open: true, tab, key: prev.key + 1}))
  }
  const openQuickCreate = (): void => {
    openCreate('quick')
  }
  const closeCreate = (): void => {
    setCreateModal(prev => ({...prev, open: false}))
  }
  const runGuide = async (): Promise<void> => {
    try {
      const sessionId = await startGuidedCreateFlow(flows, t('action.guidedCreate'))
      store.dispatchSelection({type: 'openSessionView', sessionId, memberId: ''})
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('action.guidedCreate'))
    }
  }
  const onStartGuide = (): void => {
    void runGuide()
  }
  const onImportZip = async (bytes: Uint8Array): Promise<void> => {
    const res = await api.importZipBytes(bytes)
    store.dispatchSelection({type: 'selectMember', memberId: res.slug, hasDrafts: false})
    await store.refreshActive(true)
  }
  const onCreated = (slug: string, sessionId?: string): void => {
    handleCreatedNavigation(store, slug, sessionId)
    void store.refreshActive(true)
  }
  const onGuideStarted = (sessionId: string): void => {
    store.dispatchSelection({type: 'openSessionView', sessionId, memberId: ''})
  }
  const navLiveMap = useMemo(() => toNavLiveSessions(liveMap), [liveMap])
  const dismissNotice = (): void => {
    store.clearNotice()
  }

  return (
    <div ref={ref} className={compact ? `${css.shell} ${css.shellCompact}` : css.shell} data-narrow={narrow ? 'true' : 'false'} data-compact={compact ? 'true' : 'false'} data-testid="team-shell">
      <TopBar
        store={store}
        t={t}
        portal={DefaultPortal}
        flows={flows}
        narrow={narrow}
        onOpenCreate={openCreate}
        onStartGuide={onStartGuide}
        onImportZip={onImportZip}
        maxZipBytes={LIMITS.maxZipBytes}
      />
      <div className={css.shellBody}>
        {!narrow || !snap.selection.mobileDetail ? (
          <NavColumn store={store} t={t} portal={DefaultPortal} flows={flows} narrow={narrow} onOpenCreate={openQuickCreate} liveSessions={navLiveMap} />
        ) : null}
        <main className={css.mainPane} data-testid="team-main-pane">
          {renderMainView({view: snap.selection.view, store, t, portal: DefaultPortal, flows, api, liveSessions: liveMap, onOpenCreate: openCreate, onStartGuide})}
        </main>
      </div>
      {snap.notice !== null ? (
        <div role="status" className={css.noticeToast} style={hueVars('mist')} data-testid="team-notice">
          <span className={css.noticeText}>{snap.notice.text}</span>
          <button type="button" className={base.iconBtn} aria-label={t('common.close')} data-testid="notice-dismiss" onClick={dismissNotice}>
            <Icon name="close" size={13} />
          </button>
        </div>
      ) : null}
      <CreateModal
        key={createModal.key}
        open={createModal.open}
        initialTab={createModal.tab}
        instanceKey={createModal.key}
        t={t}
        closeLabel={t('common.close')}
        store={store}
        api={api}
        flows={flows}
        maxZipBytes={LIMITS.maxZipBytes}
        onClose={closeCreate}
        onCreated={onCreated}
        onGuideStarted={onGuideStarted}
      />
    </div>
  )
}

export function toNavLiveSessions(map: ReadonlyMap<string, {title?: string; displayTitle?: string; running?: boolean; updatedAt?: number}>): Map<string, LiveSessionSummary> {
  const result = new Map<string, LiveSessionSummary>()
  for (const [id, item] of map) result.set(id, {...item, id})
  return result
}
