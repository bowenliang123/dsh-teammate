import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {boundedPut, mapWithConcurrency} from '../../src/client/storeMap'

const tick = (): Promise<void> => new Promise<void>(resolve => setTimeout(resolve, 0))

describe('boundedPut', () => {
  test('returns new Map moving existing key to end and leaves input map untouched', () => {
    const input = new Map([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
    const out = boundedPut(input, 'a', 99, 10)
    assert.notEqual(out, input)
    assert.deepEqual([...out.keys()], ['b', 'c', 'a'])
    assert.deepEqual([...out.values()], [2, 3, 99])
    assert.deepEqual(
      [...input.entries()],
      [
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ],
    )
  })

  test('appends new key at end and evicts oldest keys without protect up to max', () => {
    const out = boundedPut(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
      'c',
      3,
      2,
    )
    assert.deepEqual(
      [...out.entries()],
      [
        ['b', 2],
        ['c', 3],
      ],
    )
    const keep = boundedPut(new Map([['a', 1]]), 'b', 2, 5)
    assert.deepEqual([...keep.keys()], ['a', 'b'])
  })

  test('skips protected keys while evicting oldest unprotected keys', () => {
    const out = boundedPut(
      new Map([
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ]),
      'd',
      4,
      2,
      new Set(['a', 'c']),
    )
    assert.deepEqual([...out.keys()], ['a', 'c'])
    const oneProtected = boundedPut(
      new Map([
        ['a', 1],
        ['b', 2],
        ['c', 3],
      ]),
      'd',
      4,
      3,
      new Set(['a']),
    )
    assert.deepEqual([...oneProtected.keys()], ['a', 'c', 'd'])
    const protectEqualsCap = boundedPut(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
      'c',
      3,
      2,
      new Set(['a', 'b']),
    )
    assert.deepEqual([...protectEqualsCap.keys()], ['a', 'b'])
  })

  test('evicts oldest even when protected only when all remaining keys are protected and size exceeds max', () => {
    const out = boundedPut(
      new Map([
        ['a', 1],
        ['b', 2],
      ]),
      'c',
      3,
      1,
      new Set(['a', 'b', 'c']),
    )
    assert.deepEqual([...out.keys()], ['c'])
    const protectedOnlyBase = boundedPut(new Map([['a', 1]]), 'a', 10, 0, new Set(['a']))
    assert.equal(protectedOnlyBase.size, 0)
  })

  test('clamps max to non-negative integer floor (max 0 evicts everything)', () => {
    assert.equal(boundedPut(new Map([['a', 1]]), 'b', 2, 0).size, 0)
    assert.equal(boundedPut(new Map(), 'x', 1, -4).size, 0)
    assert.deepEqual([...boundedPut(new Map([['a', 1]]), 'b', 2, 1.9).keys()], ['b'])
  })
})

describe('mapWithConcurrency', () => {
  test('empty input resolves to empty array without invoking fn', async () => {
    let calls = 0
    const out = await mapWithConcurrency([], 4, item => {
      calls += 1
      return Promise.resolve(item)
    })
    assert.deepEqual(out, [])
    assert.equal(calls, 0)
  })

  test('preserves input order even when later items resolve earlier', async () => {
    const delays = [40, 30, 20, 10]
    const out = await mapWithConcurrency(delays, 4, async delay => {
      await new Promise<void>(resolve => setTimeout(resolve, delay))
      return delay / 10
    })
    assert.deepEqual(out, [4, 3, 2, 1])
  })

  test('never exceeds concurrency limit while processing all items', async () => {
    let active = 0
    let peak = 0
    const gates: Array<() => void> = []
    const started: number[] = []
    const done = mapWithConcurrency([1, 2, 3, 4, 5, 6], 3, item => {
      started.push(item)
      active += 1
      peak = Math.max(peak, active)
      return new Promise<number>(resolve => {
        gates.push(() => {
          active -= 1
          resolve(item * 10)
        })
      })
    })
    assert.deepEqual(started, [1, 2, 3])
    for (let step = 0; step < 6; step += 1) {
      const release = gates.shift()
      assert.ok(release !== undefined)
      release()
      await tick()
    }
    assert.equal(peak, 3)
    assert.deepEqual(started, [1, 2, 3, 4, 5, 6])
    assert.deepEqual(await done, [10, 20, 30, 40, 50, 60])
  })

  test('clamps limit below 1 up to 1 and floors fractional limits and caps at items length', async () => {
    const measurePeak = async (items: readonly number[], limit: number): Promise<{peak: number; out: number[]}> => {
      let active = 0
      let peak = 0
      const out = await mapWithConcurrency(items, limit, async item => {
        active += 1
        peak = Math.max(peak, active)
        await tick()
        active -= 1
        return item + 1
      })
      return {peak, out}
    }
    for (const limit of [0, -5, 1]) {
      const r = await measurePeak([1, 2, 3], limit)
      assert.equal(r.peak, 1)
      assert.deepEqual(r.out, [2, 3, 4])
    }
    assert.equal((await measurePeak([1, 2, 3, 4], 2.9)).peak, 2)
    assert.equal((await measurePeak([1, 2], 100)).peak, 2)
  })

  test('rejects with original error and leaves no unhandled rejections when other tasks also fail or continue', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      const boom = new Error('boom')
      const seen: number[] = []
      let caught: unknown
      try {
        await mapWithConcurrency([1, 2, 3, 4], 1, async item => {
          seen.push(item)
          if (item === 2) throw boom
          return item
        })
      } catch (err) {
        caught = err
      }
      assert.equal(caught, boom)
      assert.deepEqual(seen, [1, 2])

      const slowReject = mapWithConcurrency([1, 2, 3, 4, 5], 3, async item => {
        await new Promise<void>(resolve => setTimeout(resolve, item === 1 ? 5 : 20))
        if (item === 1) throw boom
        if (item === 3 || item === 4) throw new Error(`later-${item}`)
        return item
      })
      await assert.rejects(slowReject, (err: unknown) => err === boom)
      await new Promise<void>(resolve => setTimeout(resolve, 60))
      assert.deepEqual(unhandled, [])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
