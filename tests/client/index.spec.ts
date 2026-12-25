// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement as h, type ReactElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, describe, test} from 'vitest'
import {apply, inject, name} from '../../src/client/index'
import type {ClientCtx, SlotRegistration} from '../../src/client/services'

interface RegisteredEntry {
  options: SlotRegistration
  component: () => ReactElement
  disposeCalls: number
}

interface FakeState {
  labels: Array<string | undefined>
  slotNames: string[]
  entries: RegisteredEntry[]
  effectCleanups: Array<() => void>
}

const isDisposer = (value: unknown): value is () => void => typeof value === 'function'

function fakeClientCtx(modulesFace?: unknown): {ctx: ClientCtx; state: FakeState} {
  const state: FakeState = {labels: [], slotNames: [], entries: [], effectCleanups: []}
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
    slots: {
      inject: (slotName, callback) => {
        state.slotNames.push(slotName)
        return callback()
      },
      register: (options, component) => {
        const entry: RegisteredEntry = {options, component, disposeCalls: 0}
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

describe('client greeting badge', () => {
  afterEach(() => {
    for (const tag of [...document.querySelectorAll('style[data-plugin-css]')]) tag.remove()
  })

  test('registers one overlay entry on the chat slot, portals the text to body, and cleans up', async () => {
    assert.equal(name, 'dsh-teammate')
    assert.deepEqual(inject, ['slots'])

    const {ctx, state} = fakeClientCtx()
    apply(ctx)
    assert.deepEqual(state.labels, ['dsh-teammate: chat bottom-right greeting'])
    assert.deepEqual(state.slotNames, ['conversation.input.overlay'])
    assert.equal(state.entries.length, 1)
    const entry = state.entries[0]
    assert.ok(entry)
    assert.deepEqual(entry.options, {name: 'conversation.input.overlay', id: 'dsh-teammate', order: 100})

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(entry.component))
      })
      const nodes = badgeNodes()
      assert.equal(nodes.length, 1)
      const badge = nodes[0]
      assert.ok(badge)
      assert.equal(badge.textContent, 'hello dsh-teamate')
      assert.equal(badge.parentElement, document.body)
      assert.equal(host.contains(badge), false)
      assert.equal(badge.className, 'dsh-teammate-badge')
    } finally {
      await act(async () => {
        root.unmount()
      })
      host.remove()
    }
    assert.equal(badgeNodes().length, 0)

    for (const cleanup of state.effectCleanups) cleanup()
    assert.equal(entry.disposeCalls, 1)
  })

  test('injects no fallback style tags on modern hosts while still registering the slot', () => {
    const {ctx, state} = fakeClientCtx({subscribeModules: () => {}, activeRecords: () => []})
    apply(ctx)
    assert.equal(state.entries.length, 1)
    assert.equal(document.querySelectorAll('style[data-plugin="dsh-teammate"]').length, 0)
  })
})
