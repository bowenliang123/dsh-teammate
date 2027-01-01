import {diffLines} from 'diff'
import type {DiffRow, DiffSpan, TextDiffDto} from '../shared/types'

export type CapabilityTreeView = Record<string, Uint8Array>

export const LCS_MATRIX_CAP = 160000

const TOKEN_RE = /[A-Za-z0-9_]+|[ \t]+|[^\x00-\x7F]|[\s\S]/g
const PAIR_MIN_RATIO = 0.38
const GAP_MIN_LINES = 4
const TINY_EQUAL_MAX_CHARS = 3
const textDecoder = new TextDecoder('utf-8')

type TokenOp = {kind: DiffSpan['kind']; text: string}

type LineEntry = {no: number; text: string}

function nonSpaceLength(text: string): number {
  return text.replace(/\s/g, '').length
}

function pushOp(ops: TokenOp[], kind: DiffSpan['kind'], text: string): void {
  const last = ops.at(-1)
  if (last?.kind === kind) {
    last.text = `${last.text}${text}`
  } else {
    ops.push({kind, text})
  }
}

function mergeOps(ops: readonly TokenOp[]): TokenOp[] {
  const merged: TokenOp[] = []
  for (const op of ops) pushOp(merged, op.kind, op.text)
  return merged
}

function cleanupTinyEquals(ops: TokenOp[]): TokenOp[] {
  const kinds = ops.map(op => op.kind)
  for (let i = 1; i < ops.length - 1; i++) {
    const cur = ops[i]
    if (kinds[i] === 'same' && kinds[i - 1] !== 'same' && kinds[i + 1] !== 'same' && nonSpaceLength(cur.text) <= TINY_EQUAL_MAX_CHARS) {
      cur.kind = kinds[i - 1]
    }
  }
  return mergeOps(ops)
}

function lcsOps(a: readonly string[], b: readonly string[]): TokenOp[] {
  const n = a.length
  const m = b.length
  const width = m + 1
  const dp = new Uint16Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j] ? dp[(i + 1) * width + (j + 1)] + 1 : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)])
    }
  }
  const ops: TokenOp[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      pushOp(ops, 'same', a[i])
      i++
      j++
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      pushOp(ops, 'del', a[i])
      i++
    } else {
      pushOp(ops, 'add', b[j])
      j++
    }
  }
  while (i < n) {
    pushOp(ops, 'del', a[i])
    i++
  }
  while (j < m) {
    pushOp(ops, 'add', b[j])
    j++
  }
  return ops
}

export function inlineTokens(oldStr: string, newStr: string): DiffSpan[] {
  if (oldStr === newStr) return oldStr === '' ? [] : [{kind: 'same', text: oldStr}]
  if (oldStr === '') return [{kind: 'add', text: newStr}]
  if (newStr === '') return [{kind: 'del', text: oldStr}]
  const a = oldStr.match(TOKEN_RE) ?? []
  const b = newStr.match(TOKEN_RE) ?? []
  const raw: TokenOp[] =
    a.length * b.length > LCS_MATRIX_CAP
      ? [
          {kind: 'del', text: oldStr},
          {kind: 'add', text: newStr},
        ]
      : cleanupTinyEquals(lcsOps(a, b))
  return raw.map(op => ({kind: op.kind, text: op.text}))
}

function splitChunkLines(value: string): string[] {
  const parts = value.split('\n')
  if (parts.at(-1) === '') parts.pop()
  return parts
}

function pairRow(oldLine: LineEntry, newLine: LineEntry): DiffRow | null {
  const spans = inlineTokens(oldLine.text, newLine.text)
  const eqNonSpace = spans.reduce((sum, s) => sum + (s.kind === 'same' ? nonSpaceLength(s.text) : 0), 0)
  const ratio = eqNonSpace / Math.max(nonSpaceLength(oldLine.text), nonSpaceLength(newLine.text), 1)
  if (ratio < PAIR_MIN_RATIO) return null
  return {
    kind: 'pair',
    on: oldLine.no,
    nn: newLine.no,
    text: newLine.text,
    oldText: oldLine.text,
    newText: newLine.text,
    spans,
    oldSpans: spans.filter(s => s.kind !== 'add'),
    newSpans: spans.filter(s => s.kind !== 'del'),
  }
}

function emitChange(dels: readonly LineEntry[], adds: readonly LineEntry[]): DiffRow[] {
  const out: DiffRow[] = []
  const paired = Math.min(dels.length, adds.length)
  for (let k = 0; k < paired; k++) {
    const pair = pairRow(dels[k], adds[k])
    if (pair !== null) {
      out.push(pair)
    } else {
      out.push({kind: 'del', on: dels[k].no, nn: null, text: dels[k].text})
      out.push({kind: 'add', on: null, nn: adds[k].no, text: adds[k].text})
    }
  }
  for (let k = paired; k < dels.length; k++) {
    out.push({kind: 'del', on: dels[k].no, nn: null, text: dels[k].text})
  }
  for (let k = paired; k < adds.length; k++) {
    out.push({kind: 'add', on: null, nn: adds[k].no, text: adds[k].text})
  }
  return out
}

function foldGaps(rows: readonly DiffRow[]): DiffRow[] {
  const out: DiffRow[] = []
  let i = 0
  while (i < rows.length) {
    const row = rows[i]
    if (row.kind !== 'ctx') {
      out.push(row)
      i++
      continue
    }
    const run: DiffRow[] = []
    while (i < rows.length && rows[i].kind === 'ctx') {
      run.push(rows[i])
      i++
    }
    if (run.length >= GAP_MIN_LINES) {
      out.push({kind: 'gap', count: run.length, lines: run})
    } else {
      out.push(...run)
    }
  }
  return out
}

export function computeTextDiff(oldText: string | null, newText: string | null, path: string): TextDiffDto {
  const oldNorm = oldText === null ? null : oldText.replace(/\r\n/g, '\n')
  const newNorm = newText === null ? null : newText.replace(/\r\n/g, '\n')
  const chunks = diffLines(oldNorm ?? '', newNorm ?? '', {ignoreNewlineAtEof: true})
  const rows: DiffRow[] = []
  let dels: LineEntry[] = []
  let adds: LineEntry[] = []
  let on = 1
  let nn = 1
  let addedTotal = 0
  let removedTotal = 0
  const flush = (): void => {
    if (dels.length + adds.length === 0) return
    rows.push(...emitChange(dels, adds))
    dels = []
    adds = []
  }
  for (const chunk of chunks) {
    if (chunk.added) {
      const lines = splitChunkLines(chunk.value)
      for (const text of lines) {
        adds.push({no: nn, text})
        nn++
      }
      addedTotal += lines.length
    } else if (chunk.removed) {
      const lines = splitChunkLines(chunk.value)
      for (const text of lines) {
        dels.push({no: on, text})
        on++
      }
      removedTotal += lines.length
    } else {
      flush()
      for (const text of splitChunkLines(chunk.value)) {
        rows.push({kind: 'ctx', on, nn, text})
        on++
        nn++
      }
    }
  }
  flush()
  return {path, oldText: oldNorm, newText: newNorm, added: addedTotal, removed: removedTotal, lines: foldGaps(rows)}
}

function treeBytes(tree: CapabilityTreeView, path: string): Uint8Array | undefined {
  if (!Object.hasOwn(tree, path)) return
  return tree[path]
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function isBinaryText(text: string): boolean {
  return text.includes('\0')
}

export function computeFileDiffs(oldTree: CapabilityTreeView, newTree: CapabilityTreeView): TextDiffDto[] {
  const paths = [...new Set([...Object.keys(oldTree), ...Object.keys(newTree)])].sort()
  const out: TextDiffDto[] = []
  for (const path of paths) {
    const oldBytes = treeBytes(oldTree, path)
    const newBytes = treeBytes(newTree, path)
    if (oldBytes !== undefined && newBytes !== undefined && bytesEqual(oldBytes, newBytes)) continue
    const oldText = oldBytes === undefined ? null : textDecoder.decode(oldBytes)
    const newText = newBytes === undefined ? '' : textDecoder.decode(newBytes)
    if ((oldText !== null && isBinaryText(oldText)) || isBinaryText(newText)) {
      out.push({path, oldText: null, newText: null, added: 0, removed: 0, lines: []})
    } else {
      out.push(computeTextDiff(oldText, newText, path))
    }
  }
  return out
}
