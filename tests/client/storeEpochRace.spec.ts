import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import type {DraftDetailDto} from '../../src/shared/types'
import {makeDraftDetail, setup} from './storeSpecHelpers'

describe('concurrent cold detail epoch race regression', () => {
  test('concurrent ensureDraftDetails keeps every sibling epoch so all reach ready out of order', async () => {
    const deferreds = new Map<string, {resolve: (v: DraftDetailDto) => void}>()
    const {store} = setup({
      getDraft: req =>
        req.draftId.startsWith('e')
          ? Promise.resolve(makeDraftDetail(req.draftId))
          : new Promise<DraftDetailDto>(resolve => {
              deferreds.set(req.draftId, {resolve})
            }),
    })
    const p = store.ensureDraftDetails(['d1', 'd2', 'd3', 'd4'])
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
    assert.equal(deferreds.size, 4)
    deferreds.get('d3')?.resolve(makeDraftDetail('d3'))
    deferreds.get('d1')?.resolve(makeDraftDetail('d1'))
    deferreds.get('d4')?.resolve(makeDraftDetail('d4'))
    deferreds.get('d2')?.resolve(makeDraftDetail('d2'))
    await p
    const snap = store.getSnapshot()
    for (const id of ['d1', 'd2', 'd3', 'd4']) {
      assert.equal(snap.draftDetails[id]?.status, 'ready')
      assert.equal(snap.draftDetails[id]?.data?.meta.id, id)
    }
    for (const id of ['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'e10']) await store.ensureDraftDetail(id)
    assert.ok(Object.keys(store.getSnapshot().draftDetails).length <= 8)
  })
})
