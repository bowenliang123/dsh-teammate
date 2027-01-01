import type {ReactElement} from 'react'
import type {FileDiffDto} from '../shared/types'
import type {ClientApi} from './api'
import type {CreateTab} from './components/TopBar'
import type {Translate} from './i18n'
import type {PortalComp} from './popover'
import type {MainView} from './selection'
import {openSessionByKind, startChatFlow, startTrainingFlow, type FlowDeps} from './sessionFlows'
import type {TeamStore} from './store'
import {DraftsInbox} from './views/DraftsInbox'
import {HomeView} from './views/HomeView'
import {MemberDetail} from './views/MemberDetail'
import {MemberSessions, type LiveSessionLike} from './views/MemberSessions'
import {TaskBoard} from './views/TaskBoard'
import {TrainingWorkbench} from './views/TrainingWorkbench'

export interface ActiveViewDeps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  flows: FlowDeps
  api: ClientApi
  liveSessions: ReadonlyMap<string, LiveSessionLike>
  onOpenCreate: (tab: CreateTab) => void
  onStartGuide: () => void
}

export interface ActiveViewProps extends ActiveViewDeps {
  view: MainView
}

export function ActiveView(props: ActiveViewProps): ReactElement {
  const {store, t, portal, flows, liveSessions} = props
  const sel = store.getSnapshot().selection

  const handleOpenMember = (slug: string): void => {
    store.dispatchSelection({type: 'selectMember', memberId: slug, hasDrafts: false})
  }
  const handleOpenDraft = (draftId: string): void => {
    store.dispatchSelection({type: 'openDraftFocus', draftId})
  }
  const handleOpenSession = (sessionId: string): void => {
    openSessionByKind(store, flows.uiWorkspace, sessionId, sel.memberId)
  }
  const handleOpenDraftSourceSession = (sessionId: string): void => {
    store.dispatchSelection({type: 'openSessionView', sessionId, memberId: sel.memberId})
  }
  const handleOpenMemberSessions = (slug: string): void => {
    store.dispatchSelection({type: 'openMemberSessions', memberId: slug})
  }
  const handleLoadVersionDiff = async (fromVersion: string): Promise<{files: FileDiffDto[]}> => {
    const res = await props.api.diffVersion({tmSlug: sel.memberId, fromVersion})
    return {files: res.files}
  }
  const handleMemberSessionsBack = (): void => {
    store.dispatchSelection({type: 'selectMember', memberId: sel.memberId, hasDrafts: false})
  }
  const runMemberTraining = async (): Promise<void> => {
    try {
      const sessionId = await startTrainingFlow(props.flows, {tmSlug: sel.memberId, title: `${sel.memberId} · ${t('kind.training')}`})
      store.dispatchSelection({type: 'openSessionView', sessionId, memberId: sel.memberId})
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('sessions.newTraining'))
    }
  }
  const runMemberChat = async (): Promise<void> => {
    try {
      const result = await startChatFlow(props.flows, {tmSlug: sel.memberId, title: sel.memberId, prefillText: `${t('kind.chat')} · ${sel.memberId}`})
      if (result === 'no-prefill') store.pushNotice(t('notice.noPrefill'))
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('sessions.newChat'))
    }
  }
  const handleMemberStartTraining = (): void => {
    void runMemberTraining()
  }
  const handleMemberStartChat = (): void => {
    void runMemberChat()
  }
  const handleOpenNative = (sessionId: string): void => {
    const ui = props.flows.uiWorkspace
    if (ui === undefined) {
      store.pushNotice(t('notice.noWorkspace'))
      return
    }
    ui.openSession(sessionId)
  }
  const handleImportZipBytes = async (bytes: Uint8Array): Promise<void> => {
    const res = await props.api.importZipBytes(bytes, {conflictPolicy: 'rename'})
    await store.ensureOverview(true)
    handleOpenMember(res.slug)
  }
  const handleOpenVersions = (): void => {
    store.dispatchSelection({type: 'selectMember', memberId: sel.memberId, tab: 'training', hasDrafts: false})
  }

  switch (props.view) {
    case 'home':
      return (
        <HomeView
          store={store}
          t={t}
          portal={portal}
          flows={flows}
          onOpenCreate={props.onOpenCreate}
          onOpenMember={handleOpenMember}
          onOpenDraft={handleOpenDraft}
          onImportZipBytes={handleImportZipBytes}
        />
      )
    case 'drafts':
      return <DraftsInbox store={store} t={t} portal={portal} onOpenSession={handleOpenDraftSourceSession} />
    case 'board':
      return <TaskBoard store={store} t={t} portal={portal} onOpenSession={handleOpenSession} onOpenMember={handleOpenMember} />
    case 'member':
      return (
        <MemberDetail
          store={store}
          t={t}
          tmSlug={sel.memberId}
          flows={flows}
          api={props.api}
          liveSessions={liveSessions}
          onOpenMemberSessions={handleOpenMemberSessions}
          onLoadVersionDiff={handleLoadVersionDiff}
        />
      )
    case 'memberSessions':
      return (
        <MemberSessions
          store={store}
          t={t}
          tmSlug={sel.memberId}
          liveSessions={liveSessions}
          onBack={handleMemberSessionsBack}
          onStartTraining={handleMemberStartTraining}
          onStartChat={handleMemberStartChat}
          onOpenWorkbench={handleOpenSession}
          onOpenNative={handleOpenNative}
          onOpenDraft={handleOpenDraft}
          onOpenVersions={handleOpenVersions}
        />
      )
    case 'session':
      return <TrainingWorkbench store={store} t={t} portal={portal} flows={flows} sessionId={sel.sessionId} />
  }
}

export function renderMainView(props: ActiveViewProps): ReactElement {
  return <ActiveView {...props} />
}
