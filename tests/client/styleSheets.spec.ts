// @vitest-environment jsdom
import assert from 'node:assert/strict'
import {beforeEach, describe, test} from 'vitest'
import {PLUGIN_NAME} from '../../src/client/meta'
import type {ClientCtx} from '../../src/client/services'
import {installFallbackStyles, registerStyleSheet} from '../../src/client/styleSheets'

const SHEET_PATH = 'src/client/styles/unit-probe.css'
const SHEET_CSS = '.probe{color:rgb(1,2,3)}'
const TAG_ID = `${PLUGIN_NAME}/${SHEET_PATH}`

function ctxWith(get: (name: string) => unknown): ClientCtx {
  return {get, effect: fn => fn(), locale: {register: () => () => {}, bind: () => key => key}, slots: {inject: (_name, callback) => callback(), register: () => () => {}}}
}

function ownTags(): HTMLStyleElement[] {
  return [...document.head.querySelectorAll<HTMLStyleElement>(`style[data-plugin="${PLUGIN_NAME}"]`)]
}

describe('styleSheets', () => {
  beforeEach(() => {
    for (const tag of [...document.querySelectorAll('style[data-plugin-css]')]) tag.remove()
    registerStyleSheet(SHEET_PATH, SHEET_CSS)
  })

  test('modern DocumentStyles hosts skip fallback style tag injection', () => {
    const ctx = ctxWith(name => (name === 'modules' ? {subscribeModules: () => {}, activeRecords: () => []} : undefined))
    installFallbackStyles(ctx)
    assert.equal(ownTags().length, 0)
  })

  test('legacy hosts install tags, reuse them idempotently, refresh stale text, and leave foreign tags alone', () => {
    const foreign = document.createElement('style')
    foreign.dataset.plugin = 'another-plugin'
    foreign.dataset.pluginCss = 'another-plugin/sheet.css'
    foreign.textContent = '.foreign{}'
    const untagged = document.createElement('style')
    untagged.textContent = '.untagged{}'
    document.head.append(foreign, untagged)

    installFallbackStyles(ctxWith(() => null))
    assert.equal(ownTags().length, 1)
    const tag = ownTags()[0]
    assert.ok(tag)
    assert.equal(tag.dataset.pluginCss, TAG_ID)
    assert.equal(tag.textContent, SHEET_CSS)

    tag.textContent = '.stale{}'
    installFallbackStyles(ctxWith(() => ({})))
    assert.equal(ownTags().length, 1)
    assert.equal(ownTags()[0]?.textContent, SHEET_CSS)
    assert.equal(foreign.textContent, '.foreign{}')
    assert.equal(document.head.querySelectorAll('style').length, 3)
  })

  test('a throwing modules lookup degrades to fallback style installation', () => {
    const ctx = ctxWith(() => {
      throw new Error('modules service unavailable')
    })
    installFallbackStyles(ctx)
    assert.equal(ownTags().length, 1)
  })
})
