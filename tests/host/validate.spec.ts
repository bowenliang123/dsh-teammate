import {describe, expect, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {asObject, assertAllowedKeys, optBool, optNumber, optString, optStringArray, reqNumber, reqString, validateScore} from '../../src/host/validate'

const expectInvalid = (fn: () => unknown): void => {
  try {
    fn()
  } catch (err) {
    expect(err).toBeInstanceOf(StoreError)
    expect((err as StoreError).code).toBe('tm/invalid-request')
    expect((err as StoreError).message.length).toBeGreaterThan(0)
    return
  }
  throw new Error('Expected StoreError to be thrown')
}

describe('validate', () => {
  test('asObject accepts plain objects and rejects arrays, null, primitives', () => {
    const obj = {a: 1}
    expect(asObject(obj)).toBe(obj)
    expect(asObject({})).toEqual({})
    for (const bad of [null, undefined, [], [1], 1, 's', true, NaN]) {
      expectInvalid(() => {
        asObject(bad)
      })
    }
  })

  test('assertAllowedKeys accepts subsets and empty object and rejects unknown keys', () => {
    expect(() => {
      assertAllowedKeys({}, ['a', 'b'])
    }).not.toThrow()
    expect(() => {
      assertAllowedKeys({a: 1}, ['a', 'b'])
    }).not.toThrow()
    expect(() => {
      assertAllowedKeys({a: 1, b: 2}, ['a', 'b'])
    }).not.toThrow()
    expectInvalid(() => {
      assertAllowedKeys({c: 3}, ['a', 'b'])
    })
    expectInvalid(() => {
      assertAllowedKeys({a: 1, extra: true}, ['a'])
    })
  })

  test('reqString validates type, non-empty trimmed text, and optional max length', () => {
    expect(reqString({name: 'abc'}, 'name')).toBe('abc')
    expect(reqString({name: 'abcde'}, 'name', 5)).toBe('abcde')
    expect(reqString({name: ' pad '}, 'name', 10)).toBe(' pad ')
    for (const bad of [{}, {name: 1}, {name: null}, {name: ''}, {name: '   '}]) {
      expectInvalid(() => {
        reqString(bad, 'name')
      })
    }
    expectInvalid(() => {
      reqString({name: 'abcdef'}, 'name', 5)
    })
  })

  test('optString allows undefined and validates present strings and max length', () => {
    expect(optString({}, 'k')).toBeUndefined()
    expect(optString({k: ''}, 'k')).toBe('')
    expect(optString({k: 'abc'}, 'k', 3)).toBe('abc')
    expectInvalid(() => {
      optString({k: 5}, 'k')
    })
    expectInvalid(() => {
      optString({k: null}, 'k')
    })
    expectInvalid(() => {
      optString({k: 'abcd'}, 'k', 3)
    })
  })

  test('reqNumber validates finite numbers and min/max bounds', () => {
    expect(reqNumber({n: 0}, 'n')).toBe(0)
    expect(reqNumber({n: 5}, 'n', 1, 10)).toBe(5)
    expect(reqNumber({n: 1}, 'n', 1)).toBe(1)
    expect(reqNumber({n: 10}, 'n', undefined, 10)).toBe(10)
    for (const bad of [{}, {n: '5'}, {n: NaN}, {n: Infinity}, {n: -Infinity}, {n: null}]) {
      expectInvalid(() => {
        reqNumber(bad, 'n')
      })
    }
    expectInvalid(() => {
      reqNumber({n: 0}, 'n', 1)
    })
    expectInvalid(() => {
      reqNumber({n: 11}, 'n', undefined, 10)
    })
  })

  test('optNumber allows undefined and validates bounds when present', () => {
    expect(optNumber({}, 'n')).toBeUndefined()
    expect(optNumber({n: 3}, 'n', 1, 5)).toBe(3)
    expect(optNumber({n: 0}, 'n')).toBe(0)
    expectInvalid(() => {
      optNumber({n: '1'}, 'n')
    })
    expectInvalid(() => {
      optNumber({n: NaN}, 'n')
    })
    expectInvalid(() => {
      optNumber({n: 0}, 'n', 1)
    })
    expectInvalid(() => {
      optNumber({n: 6}, 'n', 1, 5)
    })
  })

  test('optBool allows undefined and only booleans', () => {
    expect(optBool({}, 'b')).toBeUndefined()
    expect(optBool({b: true}, 'b')).toBe(true)
    expect(optBool({b: false}, 'b')).toBe(false)
    expectInvalid(() => {
      optBool({b: 'true'}, 'b')
    })
    expectInvalid(() => {
      optBool({b: 0}, 'b')
    })
  })

  test('optStringArray allows undefined and validates arrays, items, and maxItems', () => {
    expect(optStringArray({}, 'a')).toBeUndefined()
    const src = ['x', 'y']
    const out = optStringArray({a: src}, 'a', 2)
    expect(out).toEqual(src)
    expect(out).not.toBe(src)
    expect(optStringArray({a: []}, 'a')).toEqual([])
    expectInvalid(() => {
      optStringArray({a: 'x'}, 'a')
    })
    expectInvalid(() => {
      optStringArray({a: ['x', 1]}, 'a')
    })
    expectInvalid(() => {
      optStringArray({a: ['x', 'y', 'z']}, 'a', 2)
    })
  })

  test('validateScore accepts 1..10 including decimals and rejects all other values', () => {
    for (const s of [1, 2, 5, 8.5, 10]) expect(validateScore(s)).toBe(s)
    for (const bad of [0, 11, -1, 0.5, 10.5, NaN, Infinity, -Infinity, '5', null, undefined, true, {}]) {
      expectInvalid(() => {
        validateScore(bad)
      })
    }
  })
})
