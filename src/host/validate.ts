import {StoreError} from './errors'

function fail(message: string): never {
  throw new StoreError('tm/invalid-request', message)
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function asObject(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) fail(`Expected an object payload, got ${value === null ? 'null' : typeof value}`)
  return value
}

export function assertAllowedKeys(obj: Record<string, unknown>, keys: readonly string[]): void {
  const allowed = new Set<string>(keys)
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) fail(`Unexpected field: ${key}`)
  }
}

const checkStringValue = (value: unknown, key: string, nonEmpty: boolean, max?: number): string => {
  if (typeof value !== 'string') fail(`Field ${key} must be a string`)
  if (nonEmpty && value.trim() === '') fail(`Field ${key} must be a non-empty string`)
  if (max !== undefined && value.length > max) fail(`Field ${key} must be at most ${max} characters`)
  return value
}

const checkNumberValue = (value: unknown, key: string, min?: number, max?: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`Field ${key} must be a finite number`)
  if (min !== undefined && value < min) fail(`Field ${key} must be at least ${min}`)
  if (max !== undefined && value > max) fail(`Field ${key} must be at most ${max}`)
  return value
}

export function reqString(obj: Record<string, unknown>, key: string, max?: number): string {
  return checkStringValue(obj[key], key, true, max)
}

export function optString(obj: Record<string, unknown>, key: string, max?: number): string | undefined {
  const value = obj[key]
  if (value === undefined) return
  return checkStringValue(value, key, false, max)
}

export function reqNumber(obj: Record<string, unknown>, key: string, min?: number, max?: number): number {
  return checkNumberValue(obj[key], key, min, max)
}

export function optNumber(obj: Record<string, unknown>, key: string, min?: number, max?: number): number | undefined {
  const value = obj[key]
  if (value === undefined) return
  return checkNumberValue(value, key, min, max)
}

export function optBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const value = obj[key]
  if (value === undefined) return
  if (typeof value !== 'boolean') fail(`Field ${key} must be a boolean`)
  return value
}

export function optStringArray(obj: Record<string, unknown>, key: string, maxItems?: number): string[] | undefined {
  const value = obj[key]
  if (value === undefined) return
  if (!Array.isArray(value)) fail(`Field ${key} must be an array of strings`)
  if (maxItems !== undefined && value.length > maxItems) fail(`Field ${key} must have at most ${maxItems} items`)
  const items = value as readonly unknown[]
  const out: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') fail(`Field ${key} must be an array of strings`)
    out.push(item)
  }
  return out
}

export function validateScore(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > 10) {
    fail('Score must be a number from 1 to 10')
  }
  return value
}
