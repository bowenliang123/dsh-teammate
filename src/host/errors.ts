export class StoreError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'StoreError'
    this.code = code
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  if (isRecord(err) && typeof err.message === 'string') return err.message
  if (typeof err === 'number' || typeof err === 'boolean') return String(err)
  return 'Unknown error'
}

export function errorCode(err: unknown, fallback = 'tm/io-error'): string {
  if (isRecord(err) && typeof err.code === 'string' && err.code !== '') return err.code
  return fallback
}
