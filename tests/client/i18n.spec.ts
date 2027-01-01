import {describe, expect, test} from 'vitest'
import {DICTS, createDictTranslate, formatMessage, translateLocale, tx, type MessageKey, type Translate} from '../../src/client/i18n'
import de from '../../src/client/locales/de'
import {en} from '../../src/client/locales/en'
import es from '../../src/client/locales/es'
import fr from '../../src/client/locales/fr'
import ja from '../../src/client/locales/ja'
import pt from '../../src/client/locales/pt'
import ru from '../../src/client/locales/ru'
import zh from '../../src/client/locales/zh'
import {HUE_KEYS} from '../../src/shared/constants'

const allDicts: Record<string, Record<string, string>> = {zh, en, ja, es, fr, de, ru, pt}
const localeOrder = ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']

describe('locales', () => {
  test('all 8 locales share exact en key set, non-empty strings, and title TeamMate', () => {
    const expectedKeys = Object.keys(en).sort()
    expect(expectedKeys.length).toBeGreaterThanOrEqual(150)
    expect(Object.keys(allDicts).sort()).toEqual(localeOrder)
    for (const dict of Object.values(allDicts)) {
      expect(Object.keys(dict).sort()).toEqual(expectedKeys)
      expect(dict.title).toBe('TeamMate')
      expect(dict['greeting']).toBe('hello dsh-teamate')
      for (const value of Object.values(dict)) {
        expect(typeof value).toBe('string')
        expect(value.trim().length).toBeGreaterThan(0)
      }
    }
  })

  test('mandatory core keys, hue keys and real Chinese translations exist', () => {
    expect(en.title).toBe('TeamMate')
    expect(en['time.minutes']).toBe('{n}m ago')
    expect(en['time.hours']).toBe('{n}h ago')
    expect(en['time.days']).toBe('{n}d ago')
    expect(en['diff.expandLines']).toBe('{n} unchanged lines')
    const requiredKeys = [
      'title',
      'common.close',
      'common.cancel',
      'common.confirm',
      'common.retry',
      'common.loading',
      'common.all',
      'common.back',
      'common.next',
      'common.skip',
      'common.copy',
      'time.now',
      'kind.training',
      'kind.chat',
      'diff.semanticMode',
      'diff.fileMode',
      'diff.onlyChanges',
      'diff.noChanges',
      'common.review',
      'wb.noDraftYet',
    ]
    for (const key of requiredKeys) {
      expect(Object.hasOwn(en, key)).toBe(true)
      expect(typeof en[key as MessageKey]).toBe('string')
    }
    for (const hue of HUE_KEYS) {
      const hueKey = `hue.${hue}`
      expect(Object.hasOwn(en, hueKey)).toBe(true)
      expect(en[hueKey as MessageKey].length).toBeGreaterThan(0)
    }
    expect(zh['common.close']).toBe('关闭')
    expect(zh['common.cancel']).toBe('取消')
    expect(zh['kind.training']).toBe('培训')
    expect(zh['kind.chat']).toBe('沟通')
    expect(zh['diff.semanticMode']).toBe('按构成')
    expect(zh['diff.fileMode']).toBe('文件视图')
    expect(zh['diff.onlyChanges']).toBe('仅看变更')
    expect(zh['time.minutes']).toBe('{n} 分钟前')
    expect(zh['diff.expandLines']).toBe('{n} 行未变更内容')
    expect(zh['hue.mist']).toBe('雾蓝')
    expect(zh['hue.celadon']).toBe('青瓷')
    expect(zh['hue.terracotta']).toBe('赭石')
  })

  test('every non-en locale has substantial real translations differing from English', () => {
    for (const locale of localeOrder) {
      const dict = allDicts[locale]
      expect(dict).toBeDefined()
      if (dict === undefined || locale === 'en') continue
      const differing = Object.keys(en).filter(key => dict[key] !== en[key as MessageKey])
      expect(differing.length).toBeGreaterThan(200)
    }
  })

  test('DICTS maps each locale key to its own module dictionary', () => {
    expect(Object.keys(DICTS).sort()).toEqual(localeOrder)
    expect(DICTS.zh).toEqual(zh)
    expect(DICTS.en).toEqual(en)
    expect(DICTS.ja).toEqual(ja)
    expect(DICTS.es).toEqual(es)
    expect(DICTS.fr).toEqual(fr)
    expect(DICTS.de).toEqual(de)
    expect(DICTS.ru).toEqual(ru)
    expect(DICTS.pt).toEqual(pt)
  })
})

describe('i18n helpers', () => {
  test('formatMessage replaces present string and number params and repeated tokens', () => {
    expect(formatMessage('Hello {name}, you have {n} items ({n})', {name: 'Ada', n: 3})).toBe('Hello Ada, you have 3 items (3)')
    expect(formatMessage('{a} and {b}', {a: 'x', b: 2})).toBe('x and 2')
    expect(formatMessage('{a} vs {a}', {a: 'z'})).toBe('z vs z')
    expect(formatMessage('{_ok_2}', {_ok_2: 'yes'})).toBe('yes')
    expect(formatMessage('count {n}', {n: 0})).toBe('count 0')
  })

  test('formatMessage leaves unknown or absent params untouched', () => {
    expect(formatMessage('{a} and {b} and {missing}', {a: 'x', b: 2})).toBe('x and 2 and {missing}')
    expect(formatMessage('{unknown} and {known}', {known: 'yes'})).toBe('{unknown} and yes')
    expect(formatMessage('{n} items', undefined)).toBe('{n} items')
    expect(formatMessage('{n} items')).toBe('{n} items')
    expect(formatMessage('No placeholders here', {a: 1})).toBe('No placeholders here')
    expect(formatMessage('{toString} {value} {not-a-key}', {value: 1})).toBe('{toString} 1 {not-a-key}')
  })

  test('tx calls t with key and params and formats placeholders', () => {
    const calls: Array<{key: string; params?: Record<string, unknown>}> = []
    const spyT: Translate = (key, params) => {
      calls.push({key, params})
      return formatMessage(en[key as MessageKey] ?? key, params as Record<string, string | number> | undefined)
    }
    expect(tx(spyT, 'time.minutes', {n: 5})).toBe('5m ago')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.key).toBe('time.minutes')
    expect(calls[0]?.params).toEqual({n: 5})
    const zhT = createDictTranslate(zh)
    expect(tx(zhT, 'time.minutes', {n: 5})).toBe('5 分钟前')
    expect(tx(zhT, 'common.close')).toBe('关闭')
    const oneArgT: Translate = key => DICTS.en[key] ?? key
    expect(tx(oneArgT, 'time.hours', {n: 2})).toBe('2h ago')
  })

  test('translateLocale resolves present locale, en fallback, missing key fallback and params', () => {
    expect(translateLocale('zh', 'common.close')).toBe('关闭')
    expect(translateLocale('en', 'time.minutes', {n: 7})).toBe('7m ago')
    expect(translateLocale('ja', 'time.minutes', {n: 3})).toContain('3')
    expect(translateLocale('ja', 'time.minutes', {n: 3})).not.toContain('{n}')
    expect(translateLocale('xx-YY', 'common.close')).toBe('Close')
    expect(translateLocale('xx-YY', 'diff.expandLines', {n: 12})).toBe('12 unchanged lines')
    expect(translateLocale('zh', 'nonexistent.key.xyz')).toBe('nonexistent.key.xyz')
    expect(translateLocale('unknown-locale', 'nonexistent.key.xyz', {n: 1})).toBe('nonexistent.key.xyz')
    expect(translateLocale('en', 'constructor')).toBe('constructor')
    const typedKey: MessageKey = 'common.cancel'
    expect(translateLocale('zh', typedKey)).toBe('取消')
  })

  test('createDictTranslate prefers custom dict, falls back to en then key, and formats params', () => {
    const t = createDictTranslate({greet: 'Hello {name}', title: 'Custom {n}', localOnly: 'Only local'})
    expect(t('greet', {name: 'Lin'})).toBe('Hello Lin')
    expect(t('greet', {name: 42})).toBe('Hello 42')
    expect(t('title', {n: 1})).toBe('Custom 1')
    expect(t('localOnly')).toBe('Only local')
    expect(t('common.close')).toBe('Close')
    expect(t('time.days', {n: 4})).toBe('4d ago')
    expect(t('missing.key')).toBe('missing.key')
    expect(t('missing.key', {x: 1})).toBe('missing.key')
    expect(t('toString')).toBe('toString')
  })
})
