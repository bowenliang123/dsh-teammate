import type {SseChangeFrame} from '../shared/types'

export interface ReaderLike {
  read(): Promise<{done: boolean; value?: Uint8Array}>
  cancel(): Promise<void>
}

export interface BodyLike {
  getReader(): ReaderLike
}

export interface ResponseLike {
  ok: boolean
  status?: number
  body: BodyLike | null
}

export interface SseClientOptions {
  url: string
  fetchImpl?: (input: string, init?: {signal?: AbortSignal}) => Promise<ResponseLike>
  setTimeoutImpl?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutImpl?: (h: ReturnType<typeof setTimeout>) => void
  backoffMs?: readonly number[]
  onFrame: (frame: SseChangeFrame) => void
  onStatus?: (status: 'open' | 'reconnecting') => void
}

export const DEFAULT_BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 10000]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

export function parseSseBuffer(buffer: string, chunkText: string): {frames: string[]; rest: string} {
  const combined = buffer + chunkText
  const holdTrailingCr = combined.endsWith('\r')
  const body = holdTrailingCr ? combined.slice(0, -1) : combined
  const normalized = body.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const parts = normalized.split('\n\n')
  const tail = parts.pop() ?? ''
  const rest = holdTrailingCr ? `${tail}\r` : tail
  return {frames: parts, rest}
}

export function frameDataLines(frame: string): string {
  const out: string[] = []
  for (const line of frame.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.startsWith('data:')) continue
    const value = line.slice(5)
    out.push(value.startsWith(' ') ? value.slice(1) : value)
  }
  return out.join('\n')
}

export function createSseClient(opts: SseClientOptions): {start(): void; dispose(): void} {
  const state = {started: false, disposed: false, attempt: 0, timer: null as ReturnType<typeof setTimeout> | null, controller: null as AbortController | null, reader: null as ReaderLike | null}
  const isDisposed = (): boolean => state.disposed
  const schedule = opts.setTimeoutImpl ?? ((cb: () => void, ms: number): ReturnType<typeof setTimeout> => setTimeout(cb, ms))
  const cancelTimer =
    opts.clearTimeoutImpl ??
    ((h: ReturnType<typeof setTimeout>): void => {
      clearTimeout(h)
    })
  const defaultFetch = (input: string, init?: {signal?: AbortSignal}): Promise<ResponseLike> => globalThis.fetch(input, init)
  const doFetch = opts.fetchImpl ?? defaultFetch
  const backoff = opts.backoffMs ?? DEFAULT_BACKOFF_MS

  const handleFrame = (rawFrame: string): void => {
    const data = frameDataLines(rawFrame)
    if (data === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(data) as unknown
    } catch (err) {
      void err
      return
    }
    if (!isRecord(parsed)) return
    if (parsed.type === 'ready') {
      state.attempt = 0
      opts.onStatus?.('open')
      opts.onFrame({type: 'ready'})
      return
    }
    if (parsed.type !== 'change' || !isUnknownArray(parsed.topics)) return
    const topics: string[] = []
    for (const item of parsed.topics) {
      if (typeof item === 'string') topics.push(item)
    }
    const frame: {type: 'change'; topics: string[]; id?: string; sessionId?: string} = {type: 'change', topics}
    if (typeof parsed.id === 'string') frame.id = parsed.id
    if (typeof parsed.sessionId === 'string') frame.sessionId = parsed.sessionId
    opts.onFrame(frame)
  }

  const scheduleReconnect = (): void => {
    if (isDisposed()) return
    opts.onStatus?.('reconnecting')
    const delay = backoff.at(Math.min(state.attempt, backoff.length - 1)) ?? 0
    state.attempt += 1
    state.timer = schedule(() => {
      state.timer = null
      void connect()
    }, delay)
  }

  const connect = async (): Promise<void> => {
    if (isDisposed()) return
    if (state.controller !== null) {
      try {
        state.controller.abort()
      } catch (err) {
        void err
      }
    }
    const ac = new AbortController()
    state.controller = ac
    let activeReader: ReaderLike | null = null
    try {
      const res = await doFetch(opts.url, {signal: ac.signal})
      if (isDisposed()) return
      if (!res.ok || res.body === null) {
        scheduleReconnect()
        return
      }
      const reader = res.body.getReader()
      activeReader = reader
      state.reader = reader
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        if (isDisposed()) break
        const chunk = await reader.read()
        if (isDisposed()) break
        if (chunk.done) break
        if (chunk.value !== undefined) {
          const text = decoder.decode(chunk.value, {stream: true})
          const parsed = parseSseBuffer(buffer, text)
          buffer = parsed.rest
          for (const frame of parsed.frames) {
            if (isDisposed()) break
            handleFrame(frame)
          }
        }
      }
      scheduleReconnect()
    } catch {
      scheduleReconnect()
    } finally {
      if (activeReader !== null && state.reader === activeReader) {
        state.reader = null
      }
    }
  }

  const start = (): void => {
    if (state.started || isDisposed()) return
    state.started = true
    void connect()
  }

  const dispose = (): void => {
    if (state.disposed) return
    state.disposed = true
    if (state.timer !== null) {
      cancelTimer(state.timer)
      state.timer = null
    }
    if (state.controller !== null) {
      try {
        state.controller.abort()
      } catch (err) {
        void err
      }
    }
    const r = state.reader
    if (r !== null) {
      state.reader = null
      void r.cancel().catch((err: unknown) => {
        void err
      })
    }
  }

  return {start, dispose}
}
