import {LIMITS} from '../shared/constants'
import type {SseChangeFrame} from '../shared/types'

export type SseFramePayload = SseChangeFrame

export interface SseHubOptions {
  maxQueue?: number
  heartbeatMs?: number
  setIntervalFn?: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  clearIntervalFn?: (h: ReturnType<typeof setInterval>) => void
}

interface Subscriber {
  controller: ReadableStreamDefaultController<Uint8Array>
  queue: Uint8Array[]
  closed: boolean
  timer: ReturnType<typeof setInterval> | null
  signal: AbortSignal
  onAbort: () => void
}

const encoder = new TextEncoder()
const HEARTBEAT_FRAME = encoder.encode(': ping\n\n')

export class SseHub {
  private readonly subscribers = new Set<Subscriber>()
  private readonly maxQueue: number
  private readonly heartbeatMs: number
  private readonly setIntervalFn: (cb: () => void, ms: number) => ReturnType<typeof setInterval>
  private readonly clearIntervalFn: (h: ReturnType<typeof setInterval>) => void

  constructor(options?: SseHubOptions) {
    this.maxQueue = options?.maxQueue ?? LIMITS.sseMaxQueue
    this.heartbeatMs = options?.heartbeatMs ?? LIMITS.sseHeartbeatMs
    this.setIntervalFn = options?.setIntervalFn ?? setInterval
    this.clearIntervalFn = options?.clearIntervalFn ?? clearInterval
  }

  get size(): number {
    return this.subscribers.size
  }

  subscribe(requestSignal: AbortSignal): {stream: ReadableStream<Uint8Array>; close: () => void} {
    const refs: Subscriber[] = []
    const stream = new ReadableStream<Uint8Array>({
      start: controller => {
        const created: Subscriber = {
          controller,
          queue: [],
          closed: false,
          timer: null,
          signal: requestSignal,
          onAbort: () => {
            this.closeSubscriber(created)
          },
        }
        refs.push(created)
        this.subscribers.add(created)
        this.sendRaw(created, encoder.encode(`data: ${JSON.stringify({type: 'ready'})}\n\n`))
        created.timer = this.setIntervalFn(this.sendRaw.bind(this, created, HEARTBEAT_FRAME), this.heartbeatMs)
        if (requestSignal.aborted) {
          this.closeSubscriber(created)
        } else {
          requestSignal.addEventListener('abort', created.onAbort, {once: true})
        }
      },
      pull: () => {
        this.flush(refs[0])
      },
      cancel: () => {
        this.closeSubscriber(refs[0])
      },
    })
    return {stream, close: this.closeSubscriber.bind(this, refs[0])}
  }

  publish(payload: SseFramePayload): void {
    const chunk = encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
    for (const sub of this.subscribers) {
      this.sendRaw(sub, chunk)
    }
  }

  closeAll(): void {
    for (const sub of [...this.subscribers]) {
      this.closeSubscriber(sub)
    }
    this.subscribers.clear()
  }

  private sendRaw(sub: Subscriber, chunk: Uint8Array): void {
    if (sub.closed) return
    sub.queue.push(chunk)
    const open = this.flush(sub)
    if (open && sub.queue.length > this.maxQueue) {
      this.closeSubscriber(sub)
    }
  }

  private flush(sub: Subscriber): boolean {
    while (!sub.closed && sub.queue.length > 0) {
      const desired = sub.controller.desiredSize
      if (desired === null || desired <= 0) return !sub.closed
      const next = sub.queue.shift()
      if (next !== undefined) sub.controller.enqueue(next)
    }
    return !sub.closed
  }

  private closeSubscriber(sub: Subscriber): void {
    if (sub.closed) return
    sub.closed = true
    if (sub.timer !== null) this.clearIntervalFn(sub.timer)
    sub.signal.removeEventListener('abort', sub.onAbort)
    this.subscribers.delete(sub)
    sub.queue.length = 0
    try {
      sub.controller.close()
    } catch {}
  }
}
