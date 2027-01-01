import assert from 'node:assert/strict'
import {test} from 'vitest'
import {makeDraftDetail, setup} from './storeSpecHelpers'

test('partial accept resets explicit draftSelection so remaining items default to all selected', async () => {
  const {store} = setup({
    getDraft: () => Promise.resolve(makeDraftDetail('d-part', 'm1', ['k-remain'])),
    acceptDraft: () => Promise.resolve({version: '0.2.0', remainingChangeCount: 1, draftDeleted: false, tmSlug: 'm1', slug: 'd-part'}),
  })
  await store.ensureDraftDetail('d-part')
  store.toggleDraftKey('d-part', 'k-remain')
  store.toggleDraftKey('d-part', 'k-other')
  assert.notEqual(store.getSnapshot().draftSelection['d-part'], undefined)
  await store.acceptDraft({draftId: 'd-part', changeKeys: ['k-other']})
  assert.equal(store.getSnapshot().draftSelection['d-part'], undefined)
  assert.equal(store.getSnapshot().draftDetails['d-part']?.status, 'ready')
})
