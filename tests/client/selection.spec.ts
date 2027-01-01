import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {initialSelection, selectionReducer, type DraftsMode, type SelectionAction, type SelectionState} from '../../src/client/selection'

function sampleState(): SelectionState {
  return {view: 'member', memberId: 'm1', tab: 'training', sessionId: 's-old', draftsMode: 'flat', draftsFocusId: 'old-draft', draftsFilterMember: 'm0', mobileDetail: false}
}

describe('initialSelection', () => {
  test('returns exact default state and fresh object each call', () => {
    assert.deepEqual(initialSelection(), {view: 'home', memberId: '', tab: 'resume', sessionId: '', draftsMode: 'overview', draftsFocusId: null, draftsFilterMember: 'all', mobileDetail: false})
    assert.notEqual(initialSelection(), initialSelection())
  })
})

describe('selectionReducer', () => {
  test('navFeature sets view and mobileDetail true for all three feature views and preserves rest', () => {
    const state = sampleState()
    const snapshot = {...state}
    for (const view of ['home', 'drafts', 'board'] as const) {
      const next = selectionReducer(state, {type: 'navFeature', view})
      assert.notEqual(next, state)
      assert.deepEqual(next, {...snapshot, view, mobileDetail: true})
    }
    assert.deepEqual(state, snapshot)
  })

  test('selectMember uses explicit tab when given, else training when hasDrafts else resume, and mobileDetail default true', () => {
    const state = sampleState()
    assert.deepEqual(selectionReducer(state, {type: 'selectMember', memberId: 'm2', hasDrafts: true}), {...state, view: 'member', memberId: 'm2', tab: 'training', mobileDetail: true})
    assert.deepEqual(selectionReducer(state, {type: 'selectMember', memberId: 'm3', hasDrafts: false}), {...state, view: 'member', memberId: 'm3', tab: 'resume', mobileDetail: true})
    assert.deepEqual(selectionReducer(state, {type: 'selectMember', memberId: 'm4', tab: 'tasks', hasDrafts: true, mobileDetail: false}), {
      ...state,
      view: 'member',
      memberId: 'm4',
      tab: 'tasks',
      mobileDetail: false,
    })
    assert.deepEqual(selectionReducer(state, {type: 'selectMember', memberId: 'm5', tab: 'resume', hasDrafts: true, mobileDetail: true}), {
      ...state,
      view: 'member',
      memberId: 'm5',
      tab: 'resume',
      mobileDetail: true,
    })
  })

  test('openDraftFocus switches to drafts focus mode with draftId and mobileDetail true', () => {
    const state = sampleState()
    assert.deepEqual(selectionReducer(state, {type: 'openDraftFocus', draftId: 'd9'}), {...state, view: 'drafts', draftsMode: 'focus', draftsFocusId: 'd9', mobileDetail: true})
  })

  test('openMemberSessions sets memberSessions view and memberId and mobileDetail true', () => {
    const state = sampleState()
    assert.deepEqual(selectionReducer(state, {type: 'openMemberSessions', memberId: 'm8'}), {...state, view: 'memberSessions', memberId: 'm8', mobileDetail: true})
  })

  test('openSessionView sets session view, sessionId, memberId and mobileDetail true', () => {
    const state = sampleState()
    assert.deepEqual(selectionReducer(state, {type: 'openSessionView', sessionId: 's9', memberId: 'm9'}), {...state, view: 'session', sessionId: 's9', memberId: 'm9', mobileDetail: true})
  })

  test('setTab, setDraftsMode, setDraftsFocus, setDraftsFilterMember update only their own field', () => {
    const state = sampleState()
    for (const tab of ['resume', 'training', 'tasks'] as const) {
      assert.deepEqual(selectionReducer(state, {type: 'setTab', tab}), {...state, tab})
    }
    const modes: DraftsMode[] = ['overview', 'focus', 'flat', 'stack']
    for (const mode of modes) {
      assert.deepEqual(selectionReducer(state, {type: 'setDraftsMode', mode}), {...state, draftsMode: mode})
    }
    assert.deepEqual(selectionReducer(state, {type: 'setDraftsFocus', draftId: 'd-new'}), {...state, draftsFocusId: 'd-new'})
    assert.deepEqual(selectionReducer(state, {type: 'setDraftsFocus', draftId: null}), {...state, draftsFocusId: null})
    assert.deepEqual(selectionReducer(state, {type: 'setDraftsFilterMember', memberId: 'm-filter'}), {...state, draftsFilterMember: 'm-filter'})
    assert.deepEqual(selectionReducer(state, {type: 'setDraftsFilterMember', memberId: 'all'}), {...state, draftsFilterMember: 'all'})
  })

  test('backMobile sets mobileDetail false while keeping view and all other fields', () => {
    const state = {...sampleState(), mobileDetail: true}
    assert.deepEqual(selectionReducer(state, {type: 'backMobile'}), {...state, mobileDetail: false})
  })

  test('action union supports exhaustive list of exactly 10 action shapes', () => {
    const actions: SelectionAction[] = [
      {type: 'navFeature', view: 'drafts'},
      {type: 'selectMember', memberId: 'x', hasDrafts: false},
      {type: 'openDraftFocus', draftId: 'd'},
      {type: 'openMemberSessions', memberId: 'm'},
      {type: 'openSessionView', sessionId: 's', memberId: 'm'},
      {type: 'setTab', tab: 'resume'},
      {type: 'setDraftsMode', mode: 'stack'},
      {type: 'setDraftsFocus', draftId: null},
      {type: 'setDraftsFilterMember', memberId: 'all'},
      {type: 'backMobile'},
    ]
    assert.equal(actions.length, 10)
    let state = initialSelection()
    for (const action of actions) {
      const next = selectionReducer(state, action)
      assert.notEqual(next, state)
      state = next
    }
    assert.equal(state.mobileDetail, false)
    assert.equal(state.view, 'session')
  })
})
