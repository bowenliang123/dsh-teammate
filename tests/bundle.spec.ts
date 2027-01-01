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

  test('lib/client.js registers via __ModuleLoader__ with module-table-only requires and renders sidebar icon cleanly', async () => {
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
    const previousFetch = globalThis.fetch
    const abortCleanups: Array<() => void> = []
    globalThis.fetch = ((_input: unknown, init?: {signal?: AbortSignal}) =>
      new Promise<Response>((_resolve, reject) => {
        const onAbort = (): void => {
          reject(new Error('aborted by test cleanup'))
        }
        if (init?.signal?.aborted) onAbort()
        else init?.signal?.addEventListener('abort', onAbort, {once: true})
      })) as unknown as typeof fetch
    try {
      runInThisContext(readFileSync(clientFile, 'utf8'))
      assert.ok(handoff !== null, 'bundle registers through __ModuleLoader__.load')
      const registered: ClientHandoff = handoff
      assert.equal(registered.id, 'dsh-teammate')

      const primitiveStub = (props: {text?: string; children?: unknown}): ReactElement => h('div', null, props.text ?? '')
      const moduleTable = (specifier: string): unknown => {
        if (specifier === 'react') return React
        if (specifier === 'react-dom') return ReactDOM
        if (specifier === 'react/jsx-runtime') return jsxRuntime
        if (specifier === '@deepseek-ai/dsh-client-ui-primitives') return {MarkdownText: primitiveStub, Modal: primitiveStub}
        throw new Error(`client bundle required a non-platform module: ${specifier}`)
      }
      assert.throws(() => moduleTable('yaml'), /non-platform module/)
      const plugin = registered.factory(moduleTable)
      assert.equal(plugin.name, 'dsh-teammate')
      assert.deepEqual(plugin.inject, ['slots', 'locale'])

      const stylesheets = registered.meta?.().stylesheets ?? {}
      const sheetEntries = Object.entries(stylesheets)
      assert.ok(sheetEntries.length >= 5, `component CSS modules registered (${sheetEntries.length})`)
      for (const [path, desc] of sheetEntries) {
        assert.ok(path.endsWith('.module.css'), `stylesheet path is css module: ${path}`)
        assert.ok(!path.includes('badge.css') && !path.includes('teamPage.css'), `legacy starter css absent: ${path}`)
        const text = desc.text({asset: reference => reference})
        assert.ok(text.includes('--dsw-alias-') || text.includes('--tm-'), `mineral tokens present in ${path}`)
      }

      type MountedComponent = (props: {size?: number; t?: (key: string) => string}) => ReactElement
      const components = new Map<string, MountedComponent>()
      const slotOptions: Array<{name: string; id?: string; key?: string; order?: number; label?: () => string}> = []
      const injectedSlots: string[] = []
      const effectDisposers: Array<() => void> = []
      let dictDisposeCalls = 0
      let slotDisposeCalls = 0
      const ctx = {
        get: () => void 0,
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
      assert.deepEqual(injectedSlots.slice().sort(), ['conversation.input.right', 'main', 'sidebar.panellist'])
      assert.equal(components.size, 3)
      assert.ok(!injectedSlots.includes('conversation.input.overlay'))
      const pageOption = slotOptions.find(option => option.name === 'main')
      const iconOption = slotOptions.find(option => option.name === 'sidebar.panellist')
      const pillOption = slotOptions.find(option => option.name === 'conversation.input.right')
      assert.equal(pageOption?.key, 'dsh-teammate')
      assert.equal(iconOption?.id, 'dsh-teammate')
      assert.equal(iconOption?.order, 30)
      assert.equal(iconOption?.label?.(), 'TeamMate')
      assert.equal(pillOption?.id, 'teammate-mode')
      assert.equal(pillOption?.order, 50)

      const Icon = components.get('sidebar.panellist')
      assert.ok(Icon)
      const mountPoint = document.createElement('div')
      document.body.appendChild(mountPoint)
      const root = createRoot(mountPoint)
      try {
        await act(async () => {
          root.render(h(Icon, {size: 16}))
        })
        assert.equal(mountPoint.querySelector('svg')?.getAttribute('width'), '16')
      } finally {
        await act(async () => {
          root.unmount()
        })
        mountPoint.remove()
        for (const dispose of effectDisposers.splice(0)) dispose()
      }
      await act(async () => {
        await Promise.resolve()
      })
      for (const fn of abortCleanups.splice(0)) fn()
      assert.equal(slotDisposeCalls, 3)
      assert.equal(dictDisposeCalls, 1)
    } finally {
      globalThis.fetch = previousFetch
      if (hadLoader) win.__ModuleLoader__ = previousLoader
      else Reflect.deleteProperty(win, '__ModuleLoader__')
    }
  })
})
