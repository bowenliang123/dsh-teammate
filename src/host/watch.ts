import {watch, type FSWatcher} from 'node:fs'
import {isValidSlug} from './paths'

const DEFAULT_DEBOUNCE_MS = 300

export interface WorkingTreeWatcherOptions {
  rootDir: string
  onExternalChange: (slug: string) => Promise<void>
  debounceMs?: number
  setTimeoutFn?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutFn?: (h: ReturnType<typeof setTimeout>) => void
  watchFn?: typeof watch
}

export class WorkingTreeWatcher {
  private readonly rootDir: string
  private readonly onExternalChange: (slug: string) => Promise<void>
  private readonly debounceMs: number
  private readonly setTimeoutFn: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimeoutFn: (h: ReturnType<typeof setTimeout>) => void
  private readonly watchFn: typeof watch
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private watcher: FSWatcher | null = null
  private closed = false

  constructor(options: WorkingTreeWatcherOptions) {
    this.rootDir = options.rootDir
    this.onExternalChange = options.onExternalChange
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.setTimeoutFn = options.setTimeoutFn ?? setTimeout
    this.clearTimeoutFn = options.clearTimeoutFn ?? clearTimeout
    this.watchFn = options.watchFn ?? watch
  }

  start(): void {
    if (this.watcher !== null || this.closed) return
    this.watcher = this.watchFn(this.rootDir, {recursive: true}, (_event, filename) => {
      this.handleFilename(filename)
    })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const handle of this.timers.values()) {
      this.clearTimeoutFn(handle)
    }
    this.timers.clear()
    const watcher = this.watcher
    if (watcher !== null) {
      this.watcher = null
      try {
        watcher.close()
      } catch (err) {
        void err
      }
    }
  }

  private handleFilename(filename: string | Buffer | null): void {
    if (this.closed || filename === null) return
    const rel = typeof filename === 'string' ? filename : filename.toString()
    const parts = rel.split(/[\\/]/)
    if (parts.some(part => part.startsWith('.'))) return
    const slug = parts.at(0) ?? ''
    if (!isValidSlug(slug)) return
    const existing = this.timers.get(slug)
    if (existing !== undefined) {
      this.clearTimeoutFn(existing)
    }
    const handle = this.setTimeoutFn(() => {
      this.timers.delete(slug)
      void this.run(slug)
    }, this.debounceMs)
    this.timers.set(slug, handle)
  }

  private async run(slug: string): Promise<void> {
    if (this.closed) return
    try {
      await this.onExternalChange(slug)
    } catch (err) {
      void err
    }
  }
}
