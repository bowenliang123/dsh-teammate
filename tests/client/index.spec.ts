// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h, type ReactElement} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import type {Translate} from '../../src/client/i18n'
import {apply, inject, name} from '../../src/client/index'
import type {ClientCtx, SlotRegistration} from '../../src/client/services'

type TestComponent = (props: {size?: number; t?: Translate}) => ReactElement

interface RegisteredEntry {
  options: SlotRegistration
  component: TestComponent
  disposeCalls: number
}

interface FakeState {
  labels: Array<string | undefined>
  slotNames: string[]
  entries: RegisteredEntry[]
  effectCleanups: Array<() => void>
  dictNamespaces: string[]
  dictDisposeCalls: number
  messages: Record<string, string>
}

const isDisposer = (value: unknown): value is () => void => typeof value === 'function'

function fakeClientCtx(modulesFace?: unknown): {ctx: ClientCtx; state: FakeState} {
  const state: FakeState = {labels: [], slotNames: [], entries: [], effectCleanups: [], dictNamespaces: [], dictDisposeCalls: 0, messages: {}}
  const ctx: ClientCtx = {
    get: key => (key === 'modules' ? modulesFace : undefined),
    effect: (fn, label) => {
      state.labels.push(label)
      const dispose = fn()
      if (!isDisposer(dispose)) return
      const wrapped = (): void => {
        dispose()
      }
      state.effectCleanups.push(wrapped)
      return wrapped
    },
    locale: {
      register: (ns, dicts) => {
        state.dictNamespaces.push(ns)
        state.messages = {...Object.values(dicts)[0]}
        return () => {
          state.dictDisposeCalls += 1
        }
      },
      bind: ns => key => {
        assert.equal(ns, 'dsh-teammate')
        return state.messages[key] ?? key
      },
    },
    slots: {
      inject: (slotName, callback) => {
        state.slotNames.push(slotName)
        return callback()
      },
      register: (options, component) => {
        const entry: RegisteredEntry = {options, component: component as TestComponent, disposeCalls: 0}
        state.entries.push(entry)
        return () => {
          entry.disposeCalls += 1
        }
      },
    },
  }
  return {ctx, state}
}

const badgeNodes = (): HTMLElement[] => [...document.body.querySelectorAll<HTMLElement>('div[data-plugin="dsh-teammate"]')]

async function withMounted(node: ReactElement, check: (container: HTMLElement) => void): Promise<void> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  try {
    await act(async () => {
      root.render(node)
    })
    check(host)
  } finally {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  }
}

describe('client greeting badge and TeamMate page', () => {
  afterEach(() => {
    for (const tag of [...document.querySelectorAll('style[data-plugin-css]')]) tag.remove()
  })

  test('registers chat badge, main page and sidebar entry with live label, icon sizes, title and clean disposal', async () => {
    assert.equal(name, 'dsh-teammate')
    assert.deepEqual(inject, ['slots', 'locale'])

    const {ctx, state} = fakeClientCtx()
    apply(ctx)
    assert.deepEqual(state.labels, ['dsh-teammate: chat bottom-right greeting', 'dsh-teammate: dictionaries', 'dsh-teammate: team page', 'dsh-teammate: sidebar entry'])
    assert.deepEqual(state.slotNames, ['conversation.input.overlay', 'main', 'sidebar.panellist'])
    assert.deepEqual(state.dictNamespaces, ['dsh-teammate'])
    assert.equal(state.entries.length, 3)

    const badgeEntry = state.entries[0]
    const pageEntry = state.entries[1]
    const iconEntry = state.entries[2]
    assert.ok(badgeEntry && pageEntry && iconEntry)
    assert.deepEqual(badgeEntry.options, {name: 'conversation.input.overlay', id: 'dsh-teammate', order: 100})
    assert.deepEqual(pageEntry.options, {name: 'main', key: 'dsh-teammate', locale: 'dsh-teammate'})
    assert.equal(iconEntry.options.name, 'sidebar.panellist')
    assert.equal(iconEntry.options.id, 'dsh-teammate')
    assert.equal(iconEntry.options.order, 30)
    assert.ok(iconEntry.options.label)
    assert.equal(iconEntry.options.label(), 'TeamMate')
    state.messages = {title: 'TeamMate localized'}
    assert.equal(iconEntry.options.label(), 'TeamMate localized')
    state.messages = {title: 'TeamMate'}

    await withMounted(h(badgeEntry.component, {}), host => {
      const nodes = badgeNodes()
      assert.equal(nodes.length, 1)
      const badge = nodes[0]
      assert.ok(badge)
      assert.equal(badge.textContent, 'hello dsh-teamate')
      assert.equal(badge.parentElement, document.body)
      assert.equal(host.contains(badge), false)
      assert.equal(badge.className, 'dsh-teammate-badge')
    })
    assert.equal(badgeNodes().length, 0)

    await withMounted(h(pageEntry.component, {t: ctx.locale.bind('dsh-teammate')}), host => {
      const page = host.querySelector('.dsh-teammate-page')
      assert.ok(page)
      const headings = page.querySelectorAll('h1')
      assert.equal(headings.length, 1)
      assert.equal(headings[0]?.className, 'dsh-teammate-pagetitle')
      assert.equal(headings[0]?.textContent, 'TeamMate')
      assert.equal(host.textContent, 'TeamMate')
    })

    await withMounted(h(iconEntry.component, {size: 16}), host => {
      const svg = host.querySelector('svg')
      assert.ok(svg)
      assert.equal(svg.getAttribute('width'), '16')
      assert.equal(svg.getAttribute('height'), '16')
      assert.equal(svg.getAttribute('viewBox'), '0 0 64 64')
      assert.equal(svg.getAttribute('aria-hidden'), 'true')
      assert.ok(svg.innerHTML.includes('#fccd1d'))
      assert.ok(!svg.innerHTML.includes('<?xml'))
      assert.ok(!svg.innerHTML.includes('<svg'))
      assert.ok(!svg.innerHTML.includes('id='))
    })

    await withMounted(h(iconEntry.component, {}), host => {
      const svg = host.querySelector('svg')
      assert.ok(svg)
      assert.equal(svg.getAttribute('width'), '18')
      assert.equal(svg.getAttribute('height'), '18')
    })

    for (const cleanup of state.effectCleanups) cleanup()
    assert.deepEqual(
      state.entries.map(entry => entry.disposeCalls),
      [1, 1, 1],
    )
    assert.equal(state.dictDisposeCalls, 1)
  })

  test('injects no fallback style tags on modern hosts while still registering all three slots', () => {
    const {ctx, state} = fakeClientCtx({subscribeModules: () => {}, activeRecords: () => []})
    apply(ctx)
    assert.equal(state.entries.length, 3)
    assert.equal(document.querySelectorAll('style[data-plugin="dsh-teammate"]').length, 0)
    for (const cleanup of state.effectCleanups) cleanup()
  })
})
