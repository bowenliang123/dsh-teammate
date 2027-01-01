import assert from 'node:assert/strict'
import {test} from 'vitest'
import {cssMap} from '../../src/client/cssMap'

test('cssMap returns record identity for css module maps', () => {
  const m = {btn: 'btn_hash'}
  assert.equal(cssMap(m), m)
})
