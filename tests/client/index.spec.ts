// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {act, createElement, type ReactElement} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, describe, expect, test} from 'vitest'
import {DICTS} from '../../src/client/i18n'
import {apply, inject, name} from '../../src/client/index'
import type {ClientCtx} from '../../src/client/services'
import {TeamPanelIcon, handleCreatedNavigation, toNavLiveSessions} from '../../src/client/teamPanel'
import {COMPOSER_SLOT, PLUGIN_NAME} from '../../src/shared/constants'
import {makeFakeHostCtx, type FakeHostBundle} from './memberTestHelpers'
import {flush, setup} from './storeSpecHelpers'

const bundles: FakeHostBundle[] = []

afterEach(async () => {
  for (const b of bundles.splice(0)) {
    await act(async () => {
      b.disposeEffects()
      await flush()
    })
    b.restoreFetch()
  }
})

describe('client index assembly: slot registration, icon and lifecycle disposal', () => {
  test('exports expected plugin name and inject list', () => {
    expect(name).toBe('dsh-teammate')
    expect(inject).toEqual(['slots', 'locale'])
  })

  test('apply registers locale dicts and exactly sidebar.panellist, main and conversation.input.right slots', () => {
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    apply(bundle.ctx)

    expect(bundle.localeRegs).toHaveLength(1)
    expect(bundle.localeRegs.at(0)?.ns).toBe(PLUGIN_NAME)
    expect(bundle.localeRegs.at(0)?.dicts).toBe(DICTS)
    expect(bundle.registrations).toHaveLength(3)
    expect(bundle.injectedNames).toEqual(['sidebar.panellist', 'main', COMPOSER_SLOT])
    expect(bundle.injectedNames).not.toContain('conversation.input.overlay')

    const sidebar = bundle.registrations.find(r => r.reg.name === 'sidebar.panellist')
    assert.ok(sidebar !== undefined)
    expect(sidebar.reg.id).toBe('dsh-teammate')
    expect(sidebar.reg.order).toBe(30)
    expect(sidebar.reg.locale).toBe('dsh-teammate')
    expect(sidebar.reg.label?.()).toBe('TeamMate')

    const main = bundle.registrations.find(r => r.reg.name === 'main')
    assert.ok(main !== undefined)
    expect(main.reg.key).toBe('dsh-teammate')
    expect(main.reg.locale).toBe('dsh-teammate')
    expect(main.reg.id).toBeUndefined()

    const pill = bundle.registrations.find(r => r.reg.name === COMPOSER_SLOT)
    assert.ok(pill !== undefined)
    expect(pill.reg.id).toBe('teammate-mode')
    expect(pill.reg.order).toBe(50)
    expect(pill.reg.locale).toBe('dsh-teammate')
  })

  test('TeamPanelIcon renders 16x16 svg by default and honors explicit size', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const Comp = TeamPanelIcon as (p: {size?: number}) => ReactElement
    await act(async () => {
      root.render(createElement('div', null, createElement(Comp), createElement(Comp, {size: 24}), createElement(Comp, {size: 18})))
    })
    const svgs = host.querySelectorAll('svg')
    expect(svgs).toHaveLength(3)
    expect(svgs[0]?.getAttribute('width')).toBe('16')
    expect(svgs[0]?.getAttribute('height')).toBe('16')
    expect(svgs[1]?.getAttribute('width')).toBe('24')
    expect(svgs[1]?.getAttribute('height')).toBe('24')
    expect(svgs[0]?.getAttribute('viewBox')).toBeTruthy()
    expect((svgs[0]?.innerHTML ?? '').length).toBeGreaterThan(0)
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })

  test('slot registered sidebar icon component renders 16x16 svg and effect cleanups dispose store and slots', async () => {
    const bundle = makeFakeHostCtx()
    bundles.push(bundle)
    apply(bundle.ctx)
    const sidebar = bundle.registrations.find(r => r.reg.name === 'sidebar.panellist')
    assert.ok(sidebar !== undefined)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const SlotIcon = sidebar.comp as unknown as (p: Record<string, never>) => ReactElement
    await act(async () => {
      root.render(createElement(SlotIcon))
      await flush()
    })
    expect(host.querySelector('svg')?.getAttribute('width')).toBe('16')
    expect(host.querySelector('svg')?.getAttribute('height')).toBe('16')
    await act(async () => {
      root.unmount()
      await flush()
    })
    host.remove()

    await act(async () => {
      await flush()
      bundle.disposeEffects()
      await flush()
    })
    expect(bundle.stats.localeDisposes).toBe(1)
    expect(bundle.stats.slotDisposes).toBe(3)
    expect(bundle.stats.injectDisposes).toBe(3)
    expect(bundle.stats.sseAborts).toBeGreaterThanOrEqual(1)
    expect(bundle.stats.sseCancels).toBeGreaterThanOrEqual(1)
  })

  test('handleCreatedNavigation opens session view with sessionId and member view without sessionId', () => {
    const s = setup()
    handleCreatedNavigation(s.store, 'alpha', 'sess-9')
    expect(s.store.getSnapshot().selection.view).toBe('session')
    expect(s.store.getSnapshot().selection.sessionId).toBe('sess-9')
    expect(s.store.getSnapshot().selection.memberId).toBe('alpha')

    handleCreatedNavigation(s.store, 'beta')
    expect(s.store.getSnapshot().selection.view).toBe('member')
    expect(s.store.getSnapshot().selection.memberId).toBe('beta')
    s.store.dispose()
  })
})

test('toNavLiveSessions maps entries with session id', () => {
  const m = toNavLiveSessions(
    new Map([
      ['s1', {title: 'First'}],
      ['s2', {running: true}],
    ]),
  )
  expect(m.get('s1')).toEqual({id: 's1', title: 'First'})
  expect(m.get('s2')).toEqual({id: 's2', running: true})
})

test('client index apply uses ctx.inject for runtime wiring when ctx.inject exists', () => {
  const injectedSlotNames: string[] = []
  let capturedDeps: readonly string[] = []
  let callbackRan = false
  const makeSlots = () => ({
    inject: (name: string, cb: () => () => void) => {
      injectedSlotNames.push(name)
      return cb()
    },
    register: (_opts: unknown, _comp: unknown) => () => {},
  })
  const childScope: ClientCtx = {
    get: () => void 0,
    effect: fn => {
      const d = fn()
      return typeof d === 'function' ? d : void 0
    },
    slots: makeSlots(),
    locale: {register: () => () => {}, bind: () => key => key},
  }
  const rootCtx: ClientCtx = {
    ...childScope,
    slots: makeSlots(),
    inject: (deps, cb) => {
      capturedDeps = deps
      callbackRan = true
      cb(childScope)
      return void 0
    },
  }
  apply(rootCtx)
  assert.deepEqual(capturedDeps, ['sessions', 'connection', 'uiWorkspace', 'conversation'])
  assert.equal(callbackRan, true)
  assert.ok(injectedSlotNames.includes('sidebar.panellist'))
  assert.ok(injectedSlotNames.includes('main'))
  assert.ok(injectedSlotNames.includes('conversation.input.right'))
})
