import assert from 'node:assert/strict'
import {describe, test} from 'vitest'
import {StoreError} from '../../src/host/errors'
import {parseYamlMap, replaceBody, replaceFrontMatterFields, splitFrontMatter} from '../../src/host/yamlDoc'

const expectSpecError = (fn: () => unknown): void => {
  assert.throws(fn, (err: unknown) => {
    if (!(err instanceof StoreError)) return false
    assert.equal(err.code, 'tm/invalid-spec')
    return true
  })
}

describe('splitFrontMatter', () => {
  test('splits LF front matter preserving exact body and front block bytes', () => {
    const raw = '---\nname: x\ntitle: T\n---\n\nBody\n'
    const parts = splitFrontMatter(raw)
    assert.equal(parts.hasFront, true)
    assert.equal(parts.yamlText, 'name: x\ntitle: T\n')
    assert.equal(parts.rawFrontBlock, '---\nname: x\ntitle: T\n---\n')
    assert.equal(parts.body, '\nBody\n')
    assert.equal(`${parts.rawFrontBlock}${parts.body}`, raw)
  })

  test('splits CRLF front matter and CRLF body', () => {
    const raw = '---\r\nname: x\r\n---\r\nBody\r\n'
    const parts = splitFrontMatter(raw)
    assert.equal(parts.hasFront, true)
    assert.equal(parts.yamlText, 'name: x\r\n')
    assert.equal(parts.rawFrontBlock, '---\r\nname: x\r\n---\r\n')
    assert.equal(parts.body, 'Body\r\n')
    assert.equal(parts.rawFrontBlock + parts.body, raw)
  })

  test('handles empty front matter and closing delimiter at EOF', () => {
    const empty = splitFrontMatter('---\n---\nhi')
    assert.equal(empty.hasFront, true)
    assert.equal(empty.yamlText, '')
    assert.equal(empty.rawFrontBlock, '---\n---\n')
    assert.equal(empty.body, 'hi')

    const eof = splitFrontMatter('---\na: 1\n---')
    assert.equal(eof.hasFront, true)
    assert.equal(eof.yamlText, 'a: 1\n')
    assert.equal(eof.rawFrontBlock, '---\na: 1\n---')
    assert.equal(eof.body, '')
  })

  test('returns hasFront false when opening delimiter line is absent or inexact', () => {
    for (const raw of ['# Just body\n', '', '--- \nname: x\n', '----\n']) {
      const parts = splitFrontMatter(raw)
      assert.deepEqual(parts, {hasFront: false, yamlText: '', rawFrontBlock: '', body: raw})
    }
  })

  test('throws tm/invalid-spec on unclosed front matter with or without trailing newline', () => {
    expectSpecError(() => splitFrontMatter('---\nname: x\n'))
    expectSpecError(() => splitFrontMatter('---\nname: x'))
    expectSpecError(() => splitFrontMatter('---'))
    expectSpecError(() => splitFrontMatter('---\r\nname: x'))
  })
})

describe('parseYamlMap', () => {
  test('parses a plain mapping with nested values', () => {
    assert.deepEqual(parseYamlMap('a: 1\nb: [x, y]\nc:\n  d: true\n'), {a: 1, b: ['x', 'y'], c: {d: true}})
  })

  test('throws tm/invalid-spec on YAML errors, duplicate keys, arrays, scalars, null and empty docs', () => {
    expectSpecError(() => parseYamlMap('a: [1, 2'))
    expectSpecError(() => parseYamlMap('a: 1\na: 2\n'))
    expectSpecError(() => parseYamlMap('[1, 2]'))
    expectSpecError(() => parseYamlMap('hello'))
    expectSpecError(() => parseYamlMap('123'))
    expectSpecError(() => parseYamlMap('null'))
    expectSpecError(() => parseYamlMap(''))
  })
})

describe('replaceFrontMatterFields', () => {
  test('sets and deletes keys preserving comments, untouched keys, delimiters and body bytes', () => {
    const raw = '---\nname: demo\n# keep me\nversion: 1.2.3\nsummary: old\n---\n\n# Resume\nBody line\n'
    const out = replaceFrontMatterFields(raw, {title: 'New Title', tags: ['a', 'b']}, ['summary'])
    assert.ok(out.includes('# keep me'))
    assert.ok(out.startsWith('---\n'))
    assert.ok(out.includes('\n---\n\n# Resume\nBody line\n'))
    const parts = splitFrontMatter(out)
    assert.equal(parts.body, '\n# Resume\nBody line\n')
    assert.deepEqual(parseYamlMap(parts.yamlText), {name: 'demo', version: '1.2.3', title: 'New Title', tags: ['a', 'b']})
  })

  test('keeps CRLF front matter line endings and CRLF body bytes', () => {
    const raw = '---\r\nname: demo\r\nversion: 0.1.0\r\n---\r\n\r\nBody\r\n'
    const out = replaceFrontMatterFields(raw, {name: 'renamed'}, [])
    assert.ok(out.startsWith('---\r\n'))
    assert.ok(out.includes('\r\n---\r\n\r\nBody\r\n'))
    assert.ok(!out.includes('name: renamed\n---'))
    const parts = splitFrontMatter(out)
    assert.equal(parts.body, '\r\nBody\r\n')
    assert.deepEqual(parseYamlMap(parts.yamlText), {name: 'renamed', version: '0.1.0'})
  })

  test('applies updates after deleteKeys and handles empty front map and EOF closing delimiter', () => {
    const both = replaceFrontMatterFields('---\na: 1\n---\n', {a: 5}, ['a'])
    assert.deepEqual(parseYamlMap(splitFrontMatter(both).yamlText), {a: 5})

    const emptyMap = replaceFrontMatterFields('---\n---\nbody', {}, [])
    assert.equal(emptyMap, '---\n{}\n---\nbody')
    assert.equal(splitFrontMatter(emptyMap).body, 'body')
    assert.deepEqual(parseYamlMap(splitFrontMatter(emptyMap).yamlText), {})
    const deleteAll = replaceFrontMatterFields('---\na: 1\n---\nbody', {}, ['a'])
    assert.deepEqual(parseYamlMap(splitFrontMatter(deleteAll).yamlText), {})

    const eof = replaceFrontMatterFields('---\na: 1\n---', {a: 2}, [])
    assert.equal(eof, '---\na: 2\n---')
    assert.equal(splitFrontMatter(eof).body, '')
  })

  test('creates front matter when input has none', () => {
    const out = replaceFrontMatterFields('plain body', {title: 'T'}, [])
    assert.equal(out, '---\ntitle: T\n---\nplain body')
    assert.equal(splitFrontMatter(out).hasFront, true)
    assert.equal(splitFrontMatter(out).body, 'plain body')
  })

  test('throws tm/invalid-spec on invalid front matter YAML and unclosed front matter', () => {
    expectSpecError(() => replaceFrontMatterFields('---\na: [1\n---\nbody', {b: 2}, []))
    expectSpecError(() => replaceFrontMatterFields('---\na: 1\n', {b: 2}, []))
  })
})

describe('replaceBody', () => {
  test('replaces body preserving exact front matter raw slice and roundtrips exact body', () => {
    const raw = '---\r\nname: demo\r\n---\r\n\r\nOld body\r\n'
    const prefix = splitFrontMatter(raw).rawFrontBlock
    for (const body of ['New body\n', '', '\nLeading blank\n', 'no trailing newline']) {
      const out = replaceBody(raw, body)
      assert.ok(out.startsWith(prefix))
      assert.equal(splitFrontMatter(out).rawFrontBlock, prefix)
      assert.equal(splitFrontMatter(out).body, body)
    }
  })

  test('inserts newline after EOF closing delimiter when needed and replaces whole text without front matter', () => {
    const out = replaceBody('---\na: 1\n---', 'body text')
    assert.equal(out, '---\na: 1\n---\nbody text')
    assert.equal(splitFrontMatter(out).body, 'body text')
    assert.equal(replaceBody('just text', 'replaced'), 'replaced')
    assert.equal(replaceBody('', 'fresh'), 'fresh')
  })
})
