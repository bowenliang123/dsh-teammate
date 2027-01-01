export type MainView = 'home' | 'drafts' | 'board' | 'member' | 'memberSessions' | 'session'
export type MemberTab = 'resume' | 'training' | 'tasks'
export type DraftsMode = 'overview' | 'focus' | 'flat' | 'stack'

export interface SelectionState {
  view: MainView
  memberId: string
  tab: MemberTab
  sessionId: string
  draftsMode: DraftsMode
  draftsFocusId: string | null
  draftsFilterMember: string
  mobileDetail: boolean
}

export type SelectionAction =
  | {type: 'navFeature'; view: 'home' | 'drafts' | 'board'}
  | {type: 'selectMember'; memberId: string; tab?: MemberTab; hasDrafts: boolean; mobileDetail?: boolean}
  | {type: 'openDraftFocus'; draftId: string}
  | {type: 'openMemberSessions'; memberId: string}
  | {type: 'openSessionView'; sessionId: string; memberId: string}
  | {type: 'setTab'; tab: MemberTab}
  | {type: 'setDraftsMode'; mode: DraftsMode}
  | {type: 'setDraftsFocus'; draftId: string | null}
  | {type: 'setDraftsFilterMember'; memberId: string}
  | {type: 'backMobile'}

export function initialSelection(): SelectionState {
  return {view: 'home', memberId: '', tab: 'resume', sessionId: '', draftsMode: 'overview', draftsFocusId: null, draftsFilterMember: 'all', mobileDetail: false}
}

export function selectionReducer(state: SelectionState, action: SelectionAction): SelectionState {
  switch (action.type) {
    case 'navFeature':
      return {...state, view: action.view, mobileDetail: true}
    case 'selectMember':
      return {...state, view: 'member', memberId: action.memberId, tab: action.tab ?? (action.hasDrafts ? 'training' : 'resume'), mobileDetail: action.mobileDetail ?? true}
    case 'openDraftFocus':
      return {...state, view: 'drafts', draftsMode: 'focus', draftsFocusId: action.draftId, mobileDetail: true}
    case 'openMemberSessions':
      return {...state, view: 'memberSessions', memberId: action.memberId, mobileDetail: true}
    case 'openSessionView':
      return {...state, view: 'session', sessionId: action.sessionId, memberId: action.memberId, mobileDetail: true}
    case 'setTab':
      return {...state, tab: action.tab}
    case 'setDraftsMode':
      return {...state, draftsMode: action.mode}
    case 'setDraftsFocus':
      return {...state, draftsFocusId: action.draftId}
    case 'setDraftsFilterMember':
      return {...state, draftsFilterMember: action.memberId}
    case 'backMobile':
      return {...state, mobileDetail: false}
  }
}
