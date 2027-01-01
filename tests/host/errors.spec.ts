import {describe, expect, test} from 'vitest'
import {StoreError, errorCode, errorMessage} from '../../src/host/errors'

describe('StoreError and error helpers', () => {
  test('StoreError sets name, code, message and prototype chain', () => {
    const err = new StoreError('tm/not-found', 'missing teammate')
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(StoreError)
    expect(err.name).toBe('StoreError')
    expect(err.code).toBe('tm/not-found')
    expect(err.message).toBe('missing teammate')
  })

  test('errorMessage handles Error, message objects, strings and primitives', () => {
    expect(errorMessage(new Error('plain'))).toBe('plain')
    expect(errorMessage(new StoreError('tm/io-error', 'io boom'))).toBe('io boom')
    expect(errorMessage({message: 'obj msg'})).toBe('obj msg')
    expect(errorMessage('str')).toBe('str')
    expect(errorMessage('')).toBe('')
    expect(errorMessage(42)).toBe('42')
    expect(errorMessage(false)).toBe('false')
  })

  test('errorMessage falls back for values without readable message', () => {
    expect(errorMessage({code: 'x'})).toBe('Unknown error')
    expect(errorMessage({message: 123})).toBe('Unknown error')
    expect(errorMessage(null)).toBe('Unknown error')
    expect(errorMessage(undefined)).toBe('Unknown error')
    expect(errorMessage(Symbol('s'))).toBe('Unknown error')
  })

  test('errorCode reads string codes from StoreError and code objects with default and custom fallback', () => {
    expect(errorCode(new StoreError('tm/slug-exists', 'dup'))).toBe('tm/slug-exists')
    expect(errorCode({code: 'x'})).toBe('x')
    expect(errorCode({code: 'ENOENT'}, 'tm/io-error')).toBe('ENOENT')
    expect(errorCode(new Error('plain'))).toBe('tm/io-error')
    expect(errorCode({code: ''})).toBe('tm/io-error')
    expect(errorCode({code: 500})).toBe('tm/io-error')
    expect(errorCode('str')).toBe('tm/io-error')
    expect(errorCode(null)).toBe('tm/io-error')
    expect(errorCode(undefined)).toBe('tm/io-error')
    expect(errorCode({code: 'x'}, 'tm/invalid-request')).toBe('x')
    expect(errorCode('str', 'tm/invalid-request')).toBe('tm/invalid-request')
  })
})
