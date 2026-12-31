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

  test('lib/client.js registers via __ModuleLoader__ with module-table-only requires and renders badge, page and icon', async () => {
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
      assert.throws(() => moduleTable('@deepseek-ai/dsh-client-ui-primitives'), /non-platform module/)
      const plugin = registered.factory(moduleTable)
      assert.equal(plugin.name, 'dsh-teammate')
      assert.deepEqual(plugin.inject, ['slots', 'locale'])

      const stylesheets = registered.meta?.().stylesheets ?? {}
      const sheetEntries = Object.entries(stylesheets)
      assert.equal(sheetEntries.length, 2)
      const badgeSheet = sheetEntries.find(([path]) => path.endsWith('src/client/styles/badge.css'))
      assert.ok(badgeSheet)
      const css = badgeSheet[1].text({asset: reference => reference})
      for (const rule of ['position:fixed', 'right:16px', 'bottom:12px', 'pointer-events:none']) {
        assert.ok(css.includes(rule), `minified stylesheet carries ${rule}`)
      }
      const pageSheet = sheetEntries.find(([path]) => path.endsWith('src/client/styles/teamPage.css'))
      assert.ok(pageSheet)
      const pageCss = pageSheet[1].text({asset: reference => reference})
      for (const rule of ['--dsw-alias-bg-base', '--dsw-alias-label-primary', 'font-size:20px', 'line-height:28px', 'font-weight:500']) {
        assert.ok(pageCss.includes(rule), `minified page stylesheet carries ${rule}`)
      }

      type MountedComponent = (props: {size?: number; t?: (key: string) => string}) => ReactElement
      const components = new Map<string, MountedComponent>()
      const slotOptions: Array<{name: string; id?: string; key?: string; order?: number; label?: () => string}> = []
      const injectedSlots: string[] = []
      const effectDisposers: Array<() => void> = []
      let dictDisposeCalls = 0
      let slotDisposeCalls = 0
      const ctx = {
        get: () => ({subscribeModules: () => {}, activeRecords: () => []}),
        effect: (fn: () => unknown) => {
          const dispose = fn()
          if (typeof dispose === 'function') effectDisposers.push(dispose as () => void)
        },
        locale: {
          register: (ns: string, dicts: Record<string, Record<string, string>>) => {
            assert.equal(ns, 'dsh-teammate')
            assert.deepEqual(Object.keys(dicts).sort(), ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'])
            return () => {
              dictDisposeCalls += 1
            }
          },
          bind: () => (key: string) => (key === 'title' ? 'TeamMate' : key),
        },
        slots: {
          inject: (name: string, cb: () => () => void) => {
            injectedSlots.push(name)
            return cb()
          },
          register: (options: {name: string; id?: string; key?: string; order?: number; label?: () => string}, comp: MountedComponent) => {
            slotOptions.push(options)
            components.set(options.name, comp)
            return () => {
              slotDisposeCalls += 1
            }
          },
        },
      }
      plugin.apply(ctx)
      assert.deepEqual(injectedSlots, ['conversation.input.overlay', 'main', 'sidebar.panellist'])
      assert.equal(components.size, 3)
      assert.deepEqual(
        slotOptions.map(option => option.name),
        ['conversation.input.overlay', 'main', 'sidebar.panellist'],
      )
      const pageOption = slotOptions.find(option => option.name === 'main')
      const iconOption = slotOptions.find(option => option.name === 'sidebar.panellist')
      assert.equal(pageOption?.key, 'dsh-teammate')
      assert.equal(iconOption?.id, 'dsh-teammate')
      assert.equal(iconOption?.order, 30)
      assert.equal(iconOption?.label?.(), 'TeamMate')

      const Badge = components.get('conversation.input.overlay')
      const Page = components.get('main')
      const Icon = components.get('sidebar.panellist')
      assert.ok(Badge && Page && Icon)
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

        await act(async () => {
          root.render(h(Page, {t: (key: string) => (key === 'title' ? 'TeamMate' : key)}))
        })
        assert.equal(document.querySelectorAll('div[data-plugin="dsh-teammate"]').length, 0)
        assert.equal(mountPoint.querySelectorAll('h1').length, 1)
        assert.equal(mountPoint.querySelector('h1')?.textContent, 'TeamMate')

        await act(async () => {
          root.render(h(Icon, {size: 16}))
        })
        assert.equal(mountPoint.querySelectorAll('h1').length, 0)
        assert.equal(mountPoint.querySelector('svg')?.getAttribute('width'), '16')
      } finally {
        await act(async () => {
          root.unmount()
        })
        mountPoint.remove()
        for (const dispose of effectDisposers) dispose()
      }
      assert.equal(slotDisposeCalls, 3)
      assert.equal(dictDisposeCalls, 1)
    } finally {
      if (hadLoader) win.__ModuleLoader__ = previousLoader
      else Reflect.deleteProperty(win, '__ModuleLoader__')
    }
  })
})
