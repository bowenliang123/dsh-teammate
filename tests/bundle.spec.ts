// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {runInThisContext} from 'node:vm'
import React, {act, createElement as h, type ReactElement} from 'react'
import ReactDOM from 'react-dom'
import {createRoot} from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'
import {describe, test} from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const hostFile = join(repoRoot, 'lib', 'index.js')
const clientFile = join(repoRoot, 'lib', 'client.js')
const artifactsMissing = !existsSync(hostFile) || !existsSync(clientFile)

interface StyleDescriptor {
  text(context: {asset(reference: string): string}): string
}

interface ClientPlugin {
  name: string
  inject: string[]
  apply(ctx: unknown): void
}

interface ClientHandoff {
  id: string
  factory(requireFn: (specifier: string) => unknown): ClientPlugin
  meta?: () => {stylesheets?: Record<string, StyleDescriptor>}
}

describe('built release bundles', () => {
  test('lib artifacts carry only the dsh-teammate identity', () => {
    assert.ok(!artifactsMissing, 'lib/ is built — run `pnpm run build` first')
    assert.ok(!readFileSync(hostFile, 'utf8').includes('dsh-context'), 'host bundle has no blueprint name left')
    assert.ok(!readFileSync(clientFile, 'utf8').includes('dsh-context'), 'client bundle has no blueprint name left')
  })

  test('lib/index.js loads as ESM and prints the greeting once on apply', async () => {
    assert.ok(!artifactsMissing)
    const loaded: unknown = await import(pathToFileURL(hostFile).href)
    const mod = loaded as {name: string; apply(ctx: unknown): void}
    assert.equal(mod.name, 'dsh-teammate')
    const calls: unknown[][] = []
    const original = console.log
    console.log = (...args: unknown[]): void => {
      calls.push(args)
    }
    try {
      mod.apply({})
    } finally {
      console.log = original
    }
    assert.deepEqual(calls, [['hello dsh-teamate']])
  })

  test('lib/client.js registers via __ModuleLoader__ with module-table-only requires and renders the badge', async () => {
    assert.ok(!artifactsMissing)
    const win = window as unknown as Record<string, unknown>
    const hadLoader = '__ModuleLoader__' in win
    const previousLoader = win.__ModuleLoader__
    let handoff: ClientHandoff | null = null
    win.__ModuleLoader__ = {
      load: (hnd: ClientHandoff) => {
        handoff = hnd
      },
    }
    try {
      runInThisContext(readFileSync(clientFile, 'utf8'))
      assert.ok(handoff !== null, 'bundle registers through __ModuleLoader__.load')
      const registered: ClientHandoff = handoff
      assert.equal(registered.id, 'dsh-teammate')

      const moduleTable = (specifier: string): unknown => {
        if (specifier === 'react') return React
        if (specifier === 'react-dom') return ReactDOM
        if (specifier === 'react/jsx-runtime') return jsxRuntime
        throw new Error(`client bundle required a non-platform module: ${specifier}`)
      }
      assert.throws(() => moduleTable('@deepseek-ai/cordis'), /non-platform module/)
      const plugin = registered.factory(moduleTable)
      assert.equal(plugin.name, 'dsh-teammate')
      assert.deepEqual(plugin.inject, ['slots'])

      const stylesheets = registered.meta?.().stylesheets ?? {}
      const sheetEntries = Object.entries(stylesheets)
      assert.equal(sheetEntries.length, 1)
      const badgeSheet = sheetEntries[0]
      assert.ok(badgeSheet)
      assert.ok(badgeSheet[0].endsWith('src/client/styles/badge.css'))
      const css = badgeSheet[1].text({asset: reference => reference})
      for (const rule of ['position:fixed', 'right:16px', 'bottom:12px', 'pointer-events:none']) {
        assert.ok(css.includes(rule), `minified stylesheet carries ${rule}`)
      }

      let component: (() => ReactElement) | null = null
      let injectedSlot = ''
      const disposers: Array<() => void> = []
      const ctx = {
        get: () => ({subscribeModules: () => {}, activeRecords: () => []}),
        effect: (fn: () => unknown) => {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose as () => void)
        },
        slots: {
          inject: (name: string, cb: () => () => void) => {
            injectedSlot = name
            return cb()
          },
          register: (options: {name: string; id?: string}, comp: () => ReactElement) => {
            assert.equal(options.id, 'dsh-teammate')
            component = comp
            return () => {}
          },
        },
      }
      plugin.apply(ctx)
      assert.equal(injectedSlot, 'conversation.input.overlay')
      assert.ok(component !== null)
      const Badge = component as () => ReactElement

      const mountPoint = document.createElement('div')
      document.body.appendChild(mountPoint)
      const root = createRoot(mountPoint)
      try {
        await act(async () => {
          root.render(h(Badge))
        })
        const badges = [...document.body.querySelectorAll('div[data-plugin="dsh-teammate"]')]
        assert.equal(badges.length, 1)
        assert.equal(badges[0]?.textContent, 'hello dsh-teamate')
      } finally {
        await act(async () => {
          root.unmount()
        })
        mountPoint.remove()
        for (const dispose of disposers) dispose()
      }
    } finally {
      if (hadLoader) win.__ModuleLoader__ = previousLoader
      else Reflect.deleteProperty(win, '__ModuleLoader__')
    }
  })
})
