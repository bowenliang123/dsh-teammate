import {parseDocument} from 'yaml'
import {StoreError} from './errors'

const stripCr = (line: string): string => (line.endsWith('\r') ? line.slice(0, -1) : line)

export function splitFrontMatter(raw: string): {hasFront: boolean; yamlText: string; rawFrontBlock: string; body: string} {
  const lines = raw.split('\n')
  if (stripCr(lines[0]) !== '---') {
    return {hasFront: false, yamlText: '', rawFrontBlock: '', body: raw}
  }
  const openEnd = lines[0].length + 1
  let offset = openEnd
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    const lineWithEol = i < lines.length - 1 ? `${line}\n` : line
    if (stripCr(line) === '---') {
      const afterClose = offset + lineWithEol.length
      return {hasFront: true, yamlText: raw.slice(openEnd, offset), rawFrontBlock: raw.slice(0, afterClose), body: raw.slice(afterClose)}
    }
    offset += lineWithEol.length
  }
  throw new StoreError('tm/invalid-spec', 'Front matter is missing closing --- delimiter')
}

export function parseYamlMap(text: string): Record<string, unknown> {
  const doc = parseDocument(text)
  if (doc.errors.length > 0) {
    throw new StoreError('tm/invalid-spec', `Invalid YAML: ${doc.errors[0].message}`)
  }
  const value: unknown = doc.toJS()
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new StoreError('tm/invalid-spec', 'Expected a non-null YAML mapping object')
  }
  return value as Record<string, unknown>
}

export function replaceFrontMatterFields(rawMd: string, updates: Record<string, unknown>, deleteKeys: string[]): string {
  const parts = splitFrontMatter(rawMd)
  const doc = parseDocument(parts.yamlText)
  if (doc.errors.length > 0) {
    throw new StoreError('tm/invalid-spec', `Invalid front matter YAML: ${doc.errors[0].message}`)
  }
  for (const key of deleteKeys) {
    doc.delete(key)
  }
  for (const [key, value] of Object.entries(updates)) {
    doc.set(key, value)
  }
  const serialized = doc.contents === null ? '{}\n' : String(doc)
  const hasCrlf = parts.rawFrontBlock.includes('\r\n')
  const eol = hasCrlf ? '\r\n' : '\n'
  const bodyYaml = hasCrlf ? serialized.replace(/\r?\n/g, eol) : serialized
  const openLine = `---${eol}`
  const closeLine = parts.hasFront && !parts.rawFrontBlock.endsWith('\n') ? '---' : `---${eol}`
  return `${openLine}${bodyYaml}${closeLine}${parts.body}`
}

export function replaceBody(rawMd: string, body: string): string {
  const parts = splitFrontMatter(rawMd)
  if (!parts.hasFront) return body
  const prefix = parts.rawFrontBlock.endsWith('\n') ? parts.rawFrontBlock : `${parts.rawFrontBlock}\n`
  return `${prefix}${body}`
}
