import {DRAFT_TOOLS} from '../shared/constants'
import type {TranscriptItem} from '../shared/types'
import type {SessionEventLike} from './dshTypes'

const PATH_KEYS = ['path', 'key', 'changeKey', 'unitKey']

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function textFromContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    const rec = asRecord(block)
    if (rec !== null && rec.type === 'text' && typeof rec.text === 'string' && rec.text !== '') parts.push(rec.text)
  }
  return parts.join('\n')
}

function extractDraftPath(rawArgs: unknown): string | null {
  let parsed: unknown = rawArgs
  if (typeof rawArgs === 'string') {
    try {
      parsed = JSON.parse(rawArgs) as unknown
    } catch {
      return null
    }
  }
  const rec = asRecord(parsed)
  if (rec === null) return null
  for (const key of PATH_KEYS) {
    const value = rec[key]
    if (typeof value === 'string') return value
  }
  return null
}

export function eventsToTranscript(events: readonly SessionEventLike[]): TranscriptItem[] {
  const items: TranscriptItem[] = []
  for (const event of events) {
    const data = asRecord(event.data)
    if (data === null) continue
    const key = `ev-${event.seq}`
    if (event.type === 'user/message') {
      const source = asRecord(data.source)
      const kind = source === null ? null : source.kind
      const catalog = source !== null && source.form === 'catalog'
      if ((kind === 'user' || kind === 'agent-message') && !catalog) {
        const text = textFromContent(data.content)
        if (text !== '') {
          items.push({key, kind: 'user', text, at: event.time})
        }
      }
    } else if (event.type === 'assistant/message') {
      const message = asRecord(data.message)
      const text = textFromContent(message === null ? null : message.content)
      if (text !== '') {
        items.push({key, kind: 'assistant', text, at: event.time})
      }
    } else if (event.type === 'tool/call') {
      const name = data.name
      if (typeof name === 'string' && DRAFT_TOOLS.includes(name)) {
        items.push({key, kind: 'draft-action', toolName: name, path: extractDraftPath(data.arguments), at: event.time})
      }
    }
  }
  return items
}
