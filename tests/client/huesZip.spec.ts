import {unzipSync, zipSync} from 'fflate'
import {describe, expect, test} from 'vitest'
import {HUES, HUE_PALETTE, hueStyleVars, normalizeHue, type HuePaletteEntry} from '../../src/client/hues'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import zh from '../../src/client/locales/zh'
import {readFileListToZip, zipFileList, type ZipUploadEntry} from '../../src/client/zipUpload'
import {HUE_KEYS, type HueKey} from '../../src/shared/constants'

const EXPECTED_HUES: Record<HueKey, HuePaletteEntry> = {
  mist: {rgb: '91, 130, 168', pair: ['#6f95b8', '#3f6387'], lightAccent: '#3e648c', darkAccent: '#93b8de', labelKey: 'hue.mist'},
  celadon: {rgb: '79, 138, 123', pair: ['#69ab97', '#397a68'], lightAccent: '#2f7363', darkAccent: '#82c4b0', labelKey: 'hue.celadon'},
  terracotta: {rgb: '178, 110, 75', pair: ['#ca8c66', '#9c5b39'], lightAccent: '#a35834', darkAccent: '#dfa07d', labelKey: 'hue.terracotta'},
  iris: {rgb: '126, 110, 158', pair: ['#9b8cc0', '#66568f'], lightAccent: '#62508d', darkAccent: '#b3a4dd', labelKey: 'hue.iris'},
  moss: {rgb: '110, 130, 82', pair: ['#8ea672', '#586f40'], lightAccent: '#536b39', darkAccent: '#abc48e', labelKey: 'hue.moss'},
  ochre: {rgb: '168, 135, 78', pair: ['#c9a86b', '#987838'], lightAccent: '#8d6928', darkAccent: '#dcbb7a', labelKey: 'hue.ochre'},
  petrol: {rgb: '78, 127, 140', pair: ['#6ca3b3', '#3c7283'], lightAccent: '#2e6a7b', darkAccent: '#88bfce', labelKey: 'hue.petrol'},
  rosewood: {rgb: '169, 107, 118', pair: ['#c28d98', '#935766'], lightAccent: '#904956', darkAccent: '#dba0ab', labelKey: 'hue.rosewood'},
}

function entry(relativePath: string, fill = 1, size = 8): ZipUploadEntry {
  return {relativePath, data: new Uint8Array(size).fill(fill)}
}

function toArrayBuffer(text: string): ArrayBuffer {
  const u8 = new TextEncoder().encode(text)
  const buf = new ArrayBuffer(u8.byteLength)
  new Uint8Array(buf).set(u8)
  return buf
}

function fakeFile(name: string, text: string, webkitRelativePath?: string): {name: string; webkitRelativePath?: string; arrayBuffer(): Promise<ArrayBuffer>} {
  return {name, ...(webkitRelativePath !== undefined ? {webkitRelativePath} : {}), arrayBuffer: () => Promise.resolve(toArrayBuffer(text))}
}

describe('hues', () => {
  test('HUES and HUE_PALETTE expose exact 8 mineral hues from spec with localized labels', () => {
    expect(HUES).toEqual(HUE_KEYS)
    expect(Object.keys(HUE_PALETTE).sort()).toEqual([...HUE_KEYS].sort())
    const tEn = createDictTranslate(en)
    const tZh = createDictTranslate(zh)
    const labels = new Set<string>()
    for (const hue of HUE_KEYS) {
      const item = HUE_PALETTE[hue]
      expect(item).toEqual(EXPECTED_HUES[hue])
      expect(item.pair).toHaveLength(2)
      expect(item.labelKey).toBe(`hue.${hue}`)
      const label = tEn(item.labelKey)
      expect(label.length).toBeGreaterThan(0)
      expect(tZh(item.labelKey).length).toBeGreaterThan(0)
      labels.add(label)
    }
    expect(labels.size).toBe(8)
    expect(tEn('hue.mist')).toBe('Mist Blue')
    expect(tZh('hue.mist')).toBe('雾蓝')
  })

  test('normalizeHue returns valid HueKey and defaults invalid values to mist', () => {
    for (const hue of HUE_KEYS) {
      expect(normalizeHue(hue)).toBe(hue)
    }
    expect(normalizeHue(undefined)).toBe('mist')
    const invalid: unknown[] = [null, '', 'MIST', 'emerald', 0, 1, true, false, {}, [], ['mist'], Symbol('mist')]
    for (const value of invalid) {
      expect(normalizeHue(value)).toBe('mist')
    }
  })

  test('hueStyleVars returns CSS custom property map for every hue', () => {
    for (const hue of HUE_KEYS) {
      const item = EXPECTED_HUES[hue]
      expect(hueStyleVars(hue)).toEqual({
        '--tm-rgb': item.rgb,
        '--tm-hue-rgb': item.rgb,
        '--tm-art-a': item.pair[0],
        '--tm-art-b': item.pair[1],
        '--tm-accent': `light-dark(${item.lightAccent}, ${item.darkAccent})`,
      })
    }
    expect(hueStyleVars('mist')['--tm-rgb']).toBe('91, 130, 168')
    expect(hueStyleVars('mist')['--tm-hue-rgb']).toBe('91, 130, 168')
  })
})

describe('zipFileList', () => {
  test('rejects empty file list with No files selected before cap checks', () => {
    expect(() => zipFileList([], 1024)).toThrow('No files selected')
    expect(() => zipFileList([], 0)).toThrow('No files selected')
  })

  test('rejects unsafe relative paths before size checks and zipping', () => {
    const unsafe = ['', '/root.md', '../up.md', 'sub/../../up.md', 'sub\\..\\up.md', 'a\u0000b.md', './dot.md', 'a//b.md', 'trailing/', 'C:\\evil.md', 'D:/drive.md', '__proto__', 'a/__proto__/b.md']
    for (const relativePath of unsafe) {
      expect(() => zipFileList([entry(relativePath)], 10000)).toThrow('Unsafe file path')
    }
    expect(() => zipFileList([entry('../bad', 1, 50), entry('ok.md', 1, 50)], 1)).toThrow('Unsafe file path')
  })

  test('rejects duplicate normalized paths', () => {
    expect(() => zipFileList([entry('a/b.md', 1), entry('a\\b.md', 2)], 10000)).toThrow('Duplicate file path')
    expect(() => zipFileList([entry('x.md', 1), entry('x.md', 3)], 10000)).toThrow('Duplicate file path')
  })

  test('enforces uncompressed byte sum cap early including compressible data', () => {
    expect(() => zipFileList([entry('a.bin', 0, 60), entry('b.bin', 0, 60)], 100)).toThrow('Folder too large to import (limit exceeded)')
    expect(() => zipFileList([entry('big.bin', 0, 200)], 50)).toThrow('Folder too large to import (limit exceeded)')
  })

  test('enforces final compressed zip byte cap separately from uncompressed sum', () => {
    const data = Uint8Array.from([7, 9])
    const compressed = zipSync({'a.md': data})
    expect(compressed.byteLength).toBeGreaterThan(2)
    expect(() => zipFileList([{relativePath: 'a.md', data}], 2)).toThrow('Folder too large to import (limit exceeded)')
    expect(() => zipFileList([{relativePath: 'a.md', data}], compressed.byteLength - 1)).toThrow('Folder too large to import (limit exceeded)')
    const okZip = zipFileList([{relativePath: 'a.md', data}], compressed.byteLength)
    expect(okZip.byteLength).toBe(compressed.byteLength)
  })

  test('roundtrips valid nested and backslash-normalized entries via unzipSync', () => {
    const enc = new TextEncoder()
    const entries: ZipUploadEntry[] = [
      {relativePath: 'TEAMMATE.md', data: enc.encode('---\nname: demo\n---\nBody')},
      {relativePath: 'prompts\\01-role.md', data: enc.encode('# Role\nYou are helpful.')},
      {relativePath: 'skills/demo/SKILL.md', data: enc.encode('# Demo skill')},
      {relativePath: 'context/notes.md', data: enc.encode('plain context notes')},
    ]
    const zipped = zipFileList(entries, 100000)
    const unzipped = unzipSync(zipped)
    const dec = new TextDecoder()
    expect(Object.keys(unzipped).sort()).toEqual(['TEAMMATE.md', 'context/notes.md', 'prompts/01-role.md', 'skills/demo/SKILL.md'].sort())
    expect(dec.decode(unzipped['TEAMMATE.md'])).toBe('---\nname: demo\n---\nBody')
    expect(dec.decode(unzipped['prompts/01-role.md'])).toBe('# Role\nYou are helpful.')
    expect(dec.decode(unzipped['skills/demo/SKILL.md'])).toBe('# Demo skill')
    expect(dec.decode(unzipped['context/notes.md'])).toBe('plain context notes')
  })
})

describe('readFileListToZip', () => {
  test('uses webkitRelativePath when non-empty and falls back to name otherwise', async () => {
    const files = [fakeFile('a.md', 'alpha body', 'root/sub/a.md'), fakeFile('fallback.md', 'beta body', ''), fakeFile('plain.md', 'gamma body')]
    const zipped = await readFileListToZip(files, 100000)
    const unzipped = unzipSync(zipped)
    const dec = new TextDecoder()
    expect(Object.keys(unzipped).sort()).toEqual(['fallback.md', 'plain.md', 'root/sub/a.md'])
    expect(dec.decode(unzipped['root/sub/a.md'])).toBe('alpha body')
    expect(dec.decode(unzipped['fallback.md'])).toBe('beta body')
    expect(dec.decode(unzipped['plain.md'])).toBe('gamma body')
  })

  test('propagates size cap, empty list and unsafe path errors', async () => {
    await expect(readFileListToZip([fakeFile('big.md', 'x'.repeat(100))], 10)).rejects.toThrow('Folder too large to import (limit exceeded)')
    await expect(readFileListToZip([], 100)).rejects.toThrow('No files selected')
    await expect(readFileListToZip([fakeFile('evil.md', 'data', '../evil.md')], 100)).rejects.toThrow('Unsafe file path')
  })
})
