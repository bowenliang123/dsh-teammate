import {describe, expect, test} from 'vitest'
import {LCS_MATRIX_CAP, computeFileDiffs, computeTextDiff, inlineTokens} from '../../src/host/diff'
import type {DiffRow, DiffSpan} from '../../src/shared/types'

function cjkSeq(start: number, count: number): string {
  return Array.from({length: count}, (_, i) => String.fromCharCode(start + i)).join('')
}

function spanKinds(spans: DiffSpan[] | undefined): Array<DiffSpan['kind']> | undefined {
  return spans?.map(s => s.kind)
}

function spanTexts(spans: DiffSpan[] | undefined): string | undefined {
  return spans?.map(s => s.text).join('')
}

function filePaths(files: Array<{path: string}>): string[] {
  return files.map(f => f.path)
}

const textEncoder = new TextEncoder()

function encodeTree(entries: Record<string, string>): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {}
  for (const [key, value] of Object.entries(entries)) out[key] = textEncoder.encode(value)
  return out
}

function nonCtxRows(rows: DiffRow[]): DiffRow[] {
  return rows.filter(row => row.kind !== 'ctx')
}

describe('inlineTokens', () => {
  test('handles identical and empty strings without empty spans', () => {
    expect(inlineTokens('', '')).toEqual([])
    expect(inlineTokens('same text', 'same text')).toEqual([{kind: 'same', text: 'same text'}])
    expect(inlineTokens('', 'abc')).toEqual([{kind: 'add', text: 'abc'}])
    expect(inlineTokens('abc', '')).toEqual([{kind: 'del', text: 'abc'}])
  })

  test('tokenizes ASCII words, grouped spaces, CJK chars and punctuation', () => {
    expect(inlineTokens('hello world', 'hello brave world')).toEqual([
      {kind: 'same', text: 'hello '},
      {kind: 'add', text: 'brave '},
      {kind: 'same', text: 'world'},
    ])
    expect(inlineTokens('foo(bar)', 'foo(baz)')).toEqual([
      {kind: 'same', text: 'foo('},
      {kind: 'del', text: 'bar'},
      {kind: 'add', text: 'baz'},
      {kind: 'same', text: ')'},
    ])
    expect(inlineTokens('中文测试', '中文检查')).toEqual([
      {kind: 'same', text: '中文'},
      {kind: 'del', text: '测试'},
      {kind: 'add', text: '检查'},
    ])
  })

  test('cleans tiny equal spans between non-equal spans and merges again', () => {
    expect(inlineTokens('甲保留乙', '丙保留丁')).toEqual([
      {kind: 'del', text: '甲'},
      {kind: 'add', text: '丙保留'},
      {kind: 'del', text: '乙'},
      {kind: 'add', text: '丁'},
    ])
  })

  test('keeps equal spans longer than 3 non-whitespace chars and spans at boundaries', () => {
    expect(inlineTokens('甲保留核心乙', '丙保留核心丁')).toEqual([
      {kind: 'del', text: '甲'},
      {kind: 'add', text: '丙'},
      {kind: 'same', text: '保留核心'},
      {kind: 'del', text: '乙'},
      {kind: 'add', text: '丁'},
    ])
    expect(inlineTokens('a,x,b', 'a,y,b')).toEqual([
      {kind: 'same', text: 'a,'},
      {kind: 'del', text: 'x'},
      {kind: 'add', text: 'y'},
      {kind: 'same', text: ',b'},
    ])
  })

  test('cleans whitespace-only equal spans between non-equal spans and covers DP tails and add branch', () => {
    expect(inlineTokens('x 甲  y', 'p 甲  q')).toEqual([
      {kind: 'del', text: 'x'},
      {kind: 'add', text: 'p 甲  '},
      {kind: 'del', text: 'y'},
      {kind: 'add', text: 'q'},
    ])
    expect(inlineTokens('字', '文字')).toEqual([
      {kind: 'add', text: '文'},
      {kind: 'same', text: '字'},
    ])
    expect(inlineTokens('ab 字', 'ab')).toEqual([
      {kind: 'same', text: 'ab'},
      {kind: 'del', text: ' 字'},
    ])
    expect(inlineTokens('ab', 'ab 字')).toEqual([
      {kind: 'same', text: 'ab'},
      {kind: 'add', text: ' 字'},
    ])
  })

  test('runs LCS at exact matrix cap and falls back above LCS_MATRIX_CAP', () => {
    expect(LCS_MATRIX_CAP).toBe(160000)
    const a400 = cjkSeq(0x4e00, 400)
    const prefix399 = cjkSeq(0x4e00, 399)
    const b400 = `${prefix399}尾`
    const exactCap = inlineTokens(a400, b400)
    expect(exactCap).toEqual([
      {kind: 'same', text: prefix399},
      {kind: 'del', text: a400.slice(399)},
      {kind: 'add', text: '尾'},
    ])

    const a500 = cjkSeq(0x4e00, 500)
    const b500 = cjkSeq(0x5200, 500)
    expect(inlineTokens(a500, b500)).toEqual([
      {kind: 'del', text: a500},
      {kind: 'add', text: b500},
    ])
    expect(inlineTokens(a400, `${b400}甲`)).toEqual([
      {kind: 'del', text: a400},
      {kind: 'add', text: `${b400}甲`},
    ])
  })
})

describe('computeTextDiff', () => {
  test('handles null inputs, empty strings and trailing newline normalization', () => {
    expect(computeTextDiff(null, null, 'empty.md')).toEqual({path: 'empty.md', oldText: null, newText: null, added: 0, removed: 0, lines: []})
    const emptyToA = computeTextDiff('', 'a', 'f.txt')
    expect(emptyToA).toMatchObject({oldText: '', newText: 'a', added: 1, removed: 0, lines: [{kind: 'add', on: null, nn: 1, text: 'a'}]})
    const noTrailingNl = computeTextDiff('a', 'a\n', 'f.txt')
    expect(noTrailingNl).toMatchObject({added: 0, removed: 0})
    expect(noTrailingNl.lines).toEqual([{kind: 'ctx', on: 1, nn: 1, text: 'a'}])
    const doubleNl = computeTextDiff('a\n\n', 'a', 'f.txt')
    expect(doubleNl).toMatchObject({added: 0, removed: 1})
    expect(doubleNl.lines).toContainEqual({kind: 'del', on: 2, nn: null, text: ''})
    const blankOnly = computeTextDiff('a', 'a\n\n', 'f.txt')
    expect(blankOnly).toMatchObject({added: 1, removed: 0})
  })

  test('normalizes CRLF line endings before diffing', () => {
    const dto = computeTextDiff('one\r\ntwo\r\n', 'one\r\nthree\r\n', 'crlf.md')
    expect(dto.oldText).toBe('one\ntwo\n')
    expect(dto.newText).toBe('one\nthree\n')
    expect(dto.added).toBe(1)
    expect(dto.removed).toBe(1)
    for (const row of dto.lines) {
      if (row.kind === 'gap') continue
      expect('text' in row ? row.text : '').not.toContain('\r')
    }
  })

  test('emits pair rows with old and new spans when similarity ratio >= 0.38 including exact boundary', () => {
    const shared = '共'.repeat(19)
    const oldLine = shared + '旧'.repeat(31)
    const newLine = shared + '新'.repeat(31)
    const dto = computeTextDiff(oldLine, newLine, 'pair.txt')
    expect(dto.added).toBe(1)
    expect(dto.removed).toBe(1)
    expect(dto.lines).toHaveLength(1)
    const row = dto.lines[0]
    if (row.kind !== 'pair') throw new Error('expected pair row')
    expect(row.on).toBe(1)
    expect(row.nn).toBe(1)
    expect(row.text).toBe(newLine)
    expect(row.oldText).toBe(oldLine)
    expect(row.newText).toBe(newLine)
    expect(spanKinds(row.oldSpans)).toEqual(['same', 'del'])
    expect(spanKinds(row.newSpans)).toEqual(['same', 'add'])
    expect(spanTexts(row.oldSpans)).toBe(oldLine)
    expect(spanTexts(row.newSpans)).toBe(newLine)
    expect(row.spans?.some(s => s.kind === 'del' && s.text.length === 31)).toBe(true)
  })

  test('falls back to del then add when similarity ratio below 0.38', () => {
    const shared = '共'.repeat(18)
    const oldLine = shared + '旧'.repeat(32)
    const newLine = shared + '新'.repeat(32)
    const dto = computeTextDiff(oldLine, newLine, 'low.txt')
    expect(dto.lines).toEqual([
      {kind: 'del', on: 1, nn: null, text: oldLine},
      {kind: 'add', on: null, nn: 1, text: newLine},
    ])
    const spaces = computeTextDiff('   ', '    ', 'ws.txt')
    expect(spaces.lines).toEqual([
      {kind: 'del', on: 1, nn: null, text: '   '},
      {kind: 'add', on: null, nn: 1, text: '    '},
    ])
  })

  test('emits remaining unpaired dels then adds and handles pure add or pure del blocks', () => {
    const moreDels = computeTextDiff('x1\nx2\nx3\n', 'completely different long sentence\n', 'more-dels.txt')
    expect(moreDels.removed).toBe(3)
    expect(moreDels.added).toBe(1)
    expect(moreDels.lines.filter(r => r.kind === 'del')).toHaveLength(3)
    expect(moreDels.lines.filter(r => r.kind === 'add')).toHaveLength(1)

    const moreAdds = computeTextDiff('completely different long sentence\n', 'y1\ny2\ny3\n', 'more-adds.txt')
    expect(moreAdds.removed).toBe(1)
    expect(moreAdds.added).toBe(3)
    expect(moreAdds.lines.filter(r => r.kind === 'del')).toHaveLength(1)
    expect(moreAdds.lines.filter(r => r.kind === 'add')).toHaveLength(3)

    const pureDel = computeTextDiff('keep\ngone\n', 'keep\n', 'del.txt')
    expect(pureDel.lines).toEqual([
      {kind: 'ctx', on: 1, nn: 1, text: 'keep'},
      {kind: 'del', on: 2, nn: null, text: 'gone'},
    ])
    const pureAdd = computeTextDiff('keep\n', 'keep\nadded\n', 'add.txt')
    expect(pureAdd.lines).toEqual([
      {kind: 'ctx', on: 1, nn: 1, text: 'keep'},
      {kind: 'add', on: null, nn: 2, text: 'added'},
    ])
  })

  test('folds ctx runs of >=4 into gap rows and keeps shorter runs expanded', () => {
    const oldLines = ['c1', 'c2', 'c3', 'x', 'd1', 'd2', 'd3', 'd4', 'y', 'e1', 'e2', 'e3', 'e4', 'e5']
    const newLines = ['c1', 'c2', 'c3', 'z', 'd1', 'd2', 'd3', 'd4', 'q', 'e1', 'e2', 'e3', 'e4', 'e5']
    const dto = computeTextDiff(oldLines.join('\n'), newLines.join('\n'), 'gaps.txt')
    expect(dto.lines[0]).toEqual({kind: 'ctx', on: 1, nn: 1, text: 'c1'})
    const gaps = dto.lines.filter(r => r.kind === 'gap')
    expect(gaps).toHaveLength(2)
    expect(gaps.map(g => (g.kind === 'gap' ? g.count : 0))).toEqual([4, 5])
    const gapRows = nonCtxRows(dto.lines)
    expect(gapRows.some(r => r.kind === 'gap')).toBe(true)
    const innerCtx = dto.lines.flatMap(r => (r.kind === 'gap' ? r.lines : []))
    expect(innerCtx.length).toBeGreaterThanOrEqual(9)
  })

  test('handles leading and trailing context blocks and unchanged multi-line text', () => {
    const unchanged = computeTextDiff('u1\nu2\nu3\nu4\nu5', 'u1\nu2\nu3\nu4\nu5', 'same.txt')
    expect(unchanged.lines).toHaveLength(1)
    expect(unchanged.lines[0]).toMatchObject({kind: 'gap', count: 5})
    expect(unchanged.added).toBe(0)
  })
})

describe('computeFileDiffs', () => {
  test('returns sorted text file diffs with null oldText for added and empty newText for removed', () => {
    const oldTree = encodeTree({'b.txt': 'old b\n', 'same.txt': 'same\n', 'z.md': 'z line\n'})
    const newTree = encodeTree({'a.txt': 'new a\n', 'same.txt': 'same\n', 'z.md': 'z line\n'})
    const files = computeFileDiffs(oldTree, newTree)
    expect(filePaths(files)).toEqual(['a.txt', 'b.txt'])
    expect(files[0]).toMatchObject({path: 'a.txt', oldText: null, newText: 'new a\n', added: 1, removed: 0})
    expect(files[1]).toMatchObject({path: 'b.txt', oldText: 'old b\n', newText: '', added: 0, removed: 1})
  })

  test('handles modified files, unchanged files, binary changes and skips unchanged binary files', () => {
    const binOld = new Uint8Array([0, 1, 2, 255])
    const binSame = new Uint8Array([9, 0, 8])
    const binNew = new Uint8Array([0, 3, 2, 254])
    const oldTree = {
      'mod.txt': textEncoder.encode('hello world\n'),
      'same.txt': textEncoder.encode('untouched'),
      'img-old.png': binOld,
      'img-mod.png': binOld,
      'img-same.png': binSame,
      'img-diff-len.png': binOld,
    }
    const newTree = {
      'mod.txt': textEncoder.encode('hello brave\n'),
      'same.txt': textEncoder.encode('untouched'),
      'img-new.png': binNew,
      'img-mod.png': binNew,
      'img-same.png': new Uint8Array([9, 0, 8]),
      'img-diff-len.png': new Uint8Array([0, 1, 2]),
    }
    const files = computeFileDiffs(oldTree, newTree)
    expect(filePaths(files)).toEqual(['img-diff-len.png', 'img-mod.png', 'img-new.png', 'img-old.png', 'mod.txt'])
    for (const binFile of files.slice(0, 4)) {
      expect(binFile).toMatchObject({oldText: null, newText: null, added: 0, removed: 0, lines: []})
    }
    expect(files[4].path).toBe('mod.txt')
    expect(files[4].added).toBe(1)
    expect(files[4].removed).toBe(1)
    const removedBin = computeFileDiffs({'only.bin': new Uint8Array([0, 7])}, {})
    expect(removedBin).toEqual([{path: 'only.bin', oldText: null, newText: null, added: 0, removed: 0, lines: []}])
    expect(computeFileDiffs({}, {})).toEqual([])
  })
})
