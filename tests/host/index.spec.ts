import assert from 'node:assert/strict'
import type {Context} from '@deepseek-ai/cordis'
import {describe, test} from 'vitest'
import {apply, name} from '../../src/host/index'

describe('host plugin', () => {
  test('exports the package name and prints the greeting once on apply', () => {
    const calls: unknown[][] = []
    const original = console.log
    console.log = (...args: unknown[]): void => {
      calls.push(args)
    }
    try {
      apply({} as Context)
    } finally {
      console.log = original
    }
    assert.equal(name, 'dsh-teammate')
    assert.deepEqual(calls, [['hello dsh-teamate']])
  })
})
