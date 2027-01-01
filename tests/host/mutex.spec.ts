import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {KeyedMutex} from '../../src/host/mutex'

const tick = async (): Promise<void> => {
  await new Promise<void>(resolve => {
    setTimeout(resolve, 0)
  })
}

const makeDeferred = <T>() => {
  const {promise, resolve, reject} = Promise.withResolvers<T>()
  return {promise, resolve, reject}
}

describe('KeyedMutex', () => {
  test('serializes jobs on the same key in FIFO order and releases map entries', async () => {
    const mutex = new KeyedMutex()
    const d1 = makeDeferred<string>()
    const d2 = makeDeferred<string>()
    const order: string[] = []
    const p1 = mutex.runExclusive('k', async () => {
      order.push('start-1')
      const value = await d1.promise
      order.push('end-1')
      return value
    })
    const p2 = mutex.runExclusive('k', async () => {
      order.push('start-2')
      const value = await d2.promise
      return value
    })
    assert.equal(mutex.size(), 1)
    await tick()
    assert.deepEqual(order, ['start-1'])
    d1.resolve('first')
    assert.equal(await p1, 'first')
    await tick()
    assert.deepEqual(order, ['start-1', 'end-1', 'start-2'])
    assert.equal(mutex.size(), 1)
    d2.resolve('second')
    assert.equal(await p2, 'second')
    await tick()
    assert.equal(mutex.size(), 0)
  })

  test('runs different keys concurrently and supports structured generic results', async () => {
    const mutex = new KeyedMutex()
    const da = makeDeferred<number>()
    const db = makeDeferred<number>()
    const started: string[] = []
    const pa = mutex.runExclusive('a', async () => {
      started.push('a')
      const n = await da.promise
      return {n}
    })
    const pb = mutex.runExclusive('b', async () => {
      started.push('b')
      const n = await db.promise
      return {n: n * 2}
    })
    await tick()
    assert.deepEqual([...started].sort(), ['a', 'b'])
    assert.equal(mutex.size(), 2)
    da.resolve(3)
    db.resolve(5)
    assert.deepEqual(await Promise.all([pa, pb]), [{n: 3}, {n: 10}])
    await tick()
    assert.equal(mutex.size(), 0)
  })

  test('propagates rejection only to its caller while queued and later jobs continue', async () => {
    const mutex = new KeyedMutex()
    const d = makeDeferred<string>()
    const order: string[] = []
    const p1 = mutex.runExclusive('shared', async () => {
      order.push('first')
      const value = await d.promise
      return value
    })
    const p2 = mutex.runExclusive('shared', () => {
      order.push('second')
      return Promise.resolve('after-error')
    })
    const p3 = mutex.runExclusive('other', () => Promise.resolve(7))
    await tick()
    assert.deepEqual(order, ['first'])
    d.reject(new Error('boom'))
    await assert.rejects(p1, /boom/)
    assert.equal(await p2, 'after-error')
    assert.equal(await p3, 7)
    await tick()
    assert.deepEqual(order, ['first', 'second'])
    assert.equal(mutex.size(), 0)
  })

  test('handles synchronous throws from job callbacks and cleans up keys', async () => {
    const mutex = new KeyedMutex()
    const p = mutex.runExclusive('sync', () => {
      throw new Error('sync-boom')
    })
    await assert.rejects(p, /sync-boom/)
    await tick()
    assert.equal(mutex.size(), 0)
    const after = await mutex.runExclusive('sync', () => Promise.resolve('recovered'))
    assert.equal(after, 'recovered')
    await tick()
    assert.equal(mutex.size(), 0)
  })
})
