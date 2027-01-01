// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {act, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {DiffRows, FileDiffBlock, FileDiffList, initialGapSet, pairLines, renderSpans, toggleGapIndex} from '../../src/client/diffView'
import {createDictTranslate} from '../../src/client/i18n'
import {en} from '../../src/client/locales/en'
import {useContainerWidth, widthFlags} from '../../src/client/useContainerWidth'
import type {DiffRow, FileDiffDto} from '../../src/shared/types'

const t = createDictTranslate(en)
const cleanups: Array<() => Promise<void>> = []

async function mountNode(node: ReactElement): Promise<{host: HTMLElement; root: Root}> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  await act(async () => {
    root.render(node)
  })
  cleanups.push(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })
  return {host, root}
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()
    if (fn !== undefined) await fn()
  }
})

const sampleRows: DiffRow[] = [
  {kind: 'ctx', on: 1, nn: 1, text: 'ctx alpha'},
  {kind: 'add', on: null, nn: 2, text: 'plain added'},
  {
    kind: 'add',
    on: null,
    nn: 3,
    text: 'span added',
    spans: [
      {kind: 'same', text: 'span '},
      {kind: 'add', text: 'added'},
    ],
  },
  {kind: 'del', on: 2, nn: null, text: 'plain deleted'},
  {
    kind: 'del',
    on: 3,
    nn: null,
    text: 'span deleted',
    spans: [
      {kind: 'del', text: 'span'},
      {kind: 'same', text: ' deleted'},
    ],
  },
  {kind: 'pair', on: 4, nn: 4, text: 'new side', oldText: 'old side', newText: 'new side'},
  {kind: 'pair', on: 5, nn: 5, text: 'new span side', oldText: 'old span side', newText: 'new span side', oldSpans: [{kind: 'del', text: 'old span'}], newSpans: [{kind: 'add', text: 'new span'}]},
  {
    kind: 'gap',
    count: 4,
    lines: [
      {kind: 'ctx', on: 6, nn: 6, text: 'gap-inner-first'},
      {kind: 'ctx', on: 7, nn: 7, text: 'gap-inner-second'},
    ],
  },
  {kind: 'ctx', on: 8, nn: 12, text: 'ctx middle'},
  {kind: 'gap', count: 6, lines: [{kind: 'ctx', on: 9, nn: 14, text: 'gap2-inner-text'}]},
]

describe('diff helpers and DiffRows', () => {
  test('renderSpans renders same/add/del span kinds', async () => {
    const node = renderSpans([
      {kind: 'same', text: 's'},
      {kind: 'add', text: 'a'},
      {kind: 'del', text: 'd'},
    ])
    const {host} = await mountNode(<div>{node}</div>)
    const spans = [...host.querySelectorAll('span')]
    assert.equal(spans.length, 3)
    assert.deepEqual(
      spans.map(s => s.textContent),
      ['s', 'a', 'd'],
    )
    assert.equal(new Set(spans.map(s => s.className)).size, 3)
  })

  test('pairLines covers spans-present and spans-absent combinations', () => {
    const oldSpans = [{kind: 'del' as const, text: 'o'}]
    const newSpans = [{kind: 'add' as const, text: 'n'}]
    const base = {oldText: 'old', newText: 'new'}
    assert.deepEqual(pairLines(base), {oldLine: 'old', newLine: 'new'})
    assert.deepEqual(pairLines({...base, oldSpans, newSpans}), {oldLine: oldSpans, newLine: newSpans})
    assert.deepEqual(pairLines({...base, oldSpans}), {oldLine: oldSpans, newLine: 'new'})
    assert.deepEqual(pairLines({...base, newSpans}), {oldLine: 'old', newLine: newSpans})
  })

  test('toggleGapIndex and initialGapSet are pure and handle both add/remove branches', () => {
    const base = new Set<number>([7])
    const added = toggleGapIndex(base, 3)
    assert.deepEqual(
      [...added].sort((a, b) => a - b),
      [3, 7],
    )
    assert.deepEqual([...base], [7])
    const removed = toggleGapIndex(added, 7)
    assert.deepEqual([...removed], [3])
    assert.deepEqual([...initialGapSet(sampleRows, false)], [])
    assert.deepEqual(
      [...initialGapSet(sampleRows, true)].sort((a, b) => a - b),
      [7, 9],
    )
  })

  test('DiffRows renders all row kinds and gaps default expanded with click collapse and re-expand', async () => {
    const {host} = await mountNode(<DiffRows rows={sampleRows} t={t} />)
    const text = host.textContent ?? ''
    assert.ok(text.includes('ctx alpha'))
    assert.ok(text.includes('plain added'))
    assert.ok(text.includes('plain deleted'))
    assert.ok(text.includes('old side'))
    assert.ok(text.includes('new side'))
    assert.ok(text.includes('old span'))
    assert.ok(text.includes('new span'))
    assert.ok(text.includes('gap-inner-first'))
    assert.ok(text.includes('gap2-inner-text'))
    const gapButtons = [...host.querySelectorAll<HTMLButtonElement>('button')]
    assert.equal(gapButtons.length, 2)
    assert.equal(gapButtons[0].getAttribute('aria-expanded'), 'true')
    assert.equal(gapButtons[0].textContent, t('diff.collapse'))
    await act(async () => {
      gapButtons[0].click()
    })
    assert.equal(gapButtons[0].getAttribute('aria-expanded'), 'false')
    assert.equal(gapButtons[0].textContent, t('diff.expandGap', {n: 4}))
    assert.equal(gapButtons[1].getAttribute('aria-expanded'), 'true')
    assert.ok(!(host.textContent ?? '').includes('gap-inner-first'))
    assert.ok((host.textContent ?? '').includes('gap2-inner-text'))
    await act(async () => {
      gapButtons[0].click()
    })
    assert.equal(gapButtons[0].getAttribute('aria-expanded'), 'true')
    assert.ok((host.textContent ?? '').includes('gap-inner-first'))
    await act(async () => {
      gapButtons[0].click()
    })
    await act(async () => {
      gapButtons[1].click()
    })
    assert.equal(gapButtons[0].getAttribute('aria-expanded'), 'false')
    assert.equal(gapButtons[1].getAttribute('aria-expanded'), 'false')
  })

  test('DiffRows defaultExpandedGaps false starts collapsed and expands on click, empty rows ok', async () => {
    const {host} = await mountNode(<DiffRows rows={sampleRows} t={t} defaultExpandedGaps={false} />)
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button')]
    assert.equal(buttons[0].getAttribute('aria-expanded'), 'false')
    assert.equal(buttons[0].textContent, t('diff.expandGap', {n: 4}))
    assert.ok(!(host.textContent ?? '').includes('gap-inner-first'))
    await act(async () => {
      buttons[0].click()
    })
    assert.equal(buttons[0].getAttribute('aria-expanded'), 'true')
    assert.ok((host.textContent ?? '').includes('gap-inner-first'))
    const {host: explicitTrueHost} = await mountNode(<DiffRows rows={sampleRows} t={t} defaultExpandedGaps={true} />)
    assert.ok((explicitTrueHost.textContent ?? '').includes('gap-inner-first'))
    const {host: emptyHost} = await mountNode(<DiffRows rows={[]} t={t} />)
    assert.equal(emptyHost.textContent, '')
  })

  test('FileDiffBlock renders path and counts and FileDiffList handles empty and multiple files', async () => {
    const f1: FileDiffDto = {path: 'src/alpha.ts', oldText: 'a', newText: 'b', added: 3, removed: 1, lines: sampleRows.slice(0, 3)}
    const f2: FileDiffDto = {path: 'skills/review/SKILL.md', oldText: null, newText: 'x', added: 5, removed: 0, lines: sampleRows.slice(5, 7)}
    const {host} = await mountNode(
      <div>
        <FileDiffBlock file={f1} t={t} />
        <FileDiffList files={[]} t={t} />
        <FileDiffList files={[f1, f2]} t={t} />
      </div>,
    )
    const text = host.textContent ?? ''
    assert.ok(text.includes('src/alpha.ts'))
    assert.ok(text.includes('+3'))
    assert.ok(text.includes('-1'))
    assert.ok(text.includes(t('diff.noChanges')))
    assert.ok(text.includes('skills/review/SKILL.md'))
    const {host: onlyEmpty} = await mountNode(<FileDiffList files={[]} t={t} />)
    assert.equal(onlyEmpty.textContent, t('diff.noChanges'))
  })

  test('primitives.module.css exports every css class used by Task 19 components with clean formatting', () => {
    const cssText = readFileSync('src/client/styles/primitives.module.css', 'utf8')
    const lines = cssText.trimEnd().split('\n')
    assert.ok(lines.every(line => line.length > 0 && line.endsWith('}')))
    const required = [
      'avatar',
      'avatarImg',
      'squircle',
      'glyph',
      'tag',
      'tagDraft',
      'tagLive',
      'segPills',
      'segPill',
      'segPillActive',
      'modalBody',
      'modalFooter',
      'markdownWrap',
      'menu',
      'menuItem',
      'menuItemActive',
      'menuLabel',
      'menuSep',
      'diffBox',
      'diffRow',
      'ctxLine',
      'addLine',
      'delLine',
      'pairBlock',
      'lineNum',
      'lineSign',
      'lineText',
      'spanAdd',
      'spanDel',
      'gapRow',
      'fileBlock',
      'fileHead',
      'filePath',
      'emptyDiff',
    ]
    for (const name of required) assert.ok(cssText.includes(`.${name}{`), name)
  })
})

interface WidthEntry {
  contentRect: {width: number}
}

type WidthCallback = (entries: WidthEntry[]) => void

class FakeRO {
  static instances: FakeRO[] = []
  cb: WidthCallback
  observed: Element[] = []
  disconnectCalls = 0
  constructor(cb: WidthCallback) {
    this.cb = cb
    FakeRO.instances.push(this)
  }
  observe(el: Element): void {
    this.observed.push(el)
  }
  disconnect(): void {
    this.disconnectCalls += 1
  }
}

function WidthProbe(props: {attach: boolean}): ReactElement {
  const hook = useContainerWidth()
  const w = hook.width
  const c = String(hook.compact)
  const n = String(hook.narrow)
  return props.attach ? (
    <div ref={hook.ref} data-w={w} data-c={c} data-n={n}>
      probe
    </div>
  ) : (
    <div data-w={w} data-c={c} data-n={n}>
      probe
    </div>
  )
}

describe('useContainerWidth and widthFlags', () => {
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  afterEach(() => {
    if (originalDesc === undefined) {
      Reflect.deleteProperty(globalThis, 'ResizeObserver')
    } else {
      Object.defineProperty(globalThis, 'ResizeObserver', originalDesc)
    }
  })

  test('widthFlags locks compact <1024 and narrow <768 boundaries', () => {
    assert.deepEqual(widthFlags(767), {compact: true, narrow: true})
    assert.deepEqual(widthFlags(768), {compact: true, narrow: false})
    assert.deepEqual(widthFlags(1023), {compact: true, narrow: false})
    assert.deepEqual(widthFlags(1024), {compact: false, narrow: false})
  })

  test('defaults to 1280 and cleans up without error when ResizeObserver is unavailable', async () => {
    Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, value: undefined, writable: true})
    const {host, root} = await mountNode(<WidthProbe attach />)
    const div = host.querySelector('div')
    assert.ok(div !== null)
    assert.equal(div.getAttribute('data-w'), '1280')
    assert.equal(div.getAttribute('data-c'), 'false')
    assert.equal(div.getAttribute('data-n'), 'false')
    await act(async () => {
      root.unmount()
    })
  })

  test('observes container, updates width from positive entries, ignores empty/zero entries, disconnects on unmount', async () => {
    FakeRO.instances = []
    Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, value: FakeRO, writable: true})
    const {host, root} = await mountNode(<WidthProbe attach />)
    assert.equal(FakeRO.instances.length, 1)
    const inst = FakeRO.instances.at(0)
    assert.ok(inst !== undefined)
    assert.equal(inst.observed.length, 1)
    const div = host.querySelector('div')
    assert.equal(inst.observed[0], div)
    await act(async () => {
      inst.cb([])
    })
    assert.equal(div?.getAttribute('data-w'), '1280')
    await act(async () => {
      inst.cb([{contentRect: {width: 0}}])
    })
    assert.equal(div?.getAttribute('data-w'), '1280')
    await act(async () => {
      inst.cb([{contentRect: {width: 700}}])
    })
    assert.equal(div?.getAttribute('data-w'), '700')
    assert.equal(div?.getAttribute('data-c'), 'true')
    assert.equal(div?.getAttribute('data-n'), 'true')
    await act(async () => {
      inst.cb([{contentRect: {width: 1100}}])
    })
    assert.equal(div?.getAttribute('data-w'), '1100')
    assert.equal(div?.getAttribute('data-c'), 'false')
    await act(async () => {
      root.unmount()
    })
    assert.equal(inst.disconnectCalls, 1)
  })

  test('skips observe when ref is not attached to an element but still disconnects cleanly', async () => {
    FakeRO.instances = []
    Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, value: FakeRO, writable: true})
    const {host, root} = await mountNode(<WidthProbe attach={false} />)
    assert.equal(host.querySelector('div')?.getAttribute('data-w'), '1280')
    assert.equal(FakeRO.instances.length, 1)
    const inst = FakeRO.instances.at(0)
    assert.ok(inst !== undefined)
    assert.equal(inst.observed.length, 0)
    await act(async () => {
      root.unmount()
    })
    assert.equal(inst.disconnectCalls, 1)
  })
})
