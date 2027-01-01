import de from './locales/de'
import {en, type MessageKey} from './locales/en'
import es from './locales/es'
import fr from './locales/fr'
import ja from './locales/ja'
import pt from './locales/pt'
import ru from './locales/ru'
import zh from './locales/zh'

export type {MessageKey}

export type Translate = (key: string, params?: Record<string, unknown>) => string

export const DICTS: Record<string, Record<string, string>> = {zh, en, ja, es, fr, de, ru, pt}

export function formatMessage(template: string, params?: Record<string, string | number>): string {
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match: string, name: string): string => {
    if (params === undefined || !Object.hasOwn(params, name)) return match
    return `${params[name]}`
  })
}

function dictFor(locale: string): Record<string, string> | undefined {
  return Object.hasOwn(DICTS, locale) ? DICTS[locale] : undefined
}

function lookupKey(dict: Record<string, string> | undefined, key: string): string | undefined {
  return dict !== undefined && Object.hasOwn(dict, key) ? dict[key] : undefined
}

export function tx(t: Translate, key: string, params?: Record<string, string | number>): string {
  return formatMessage(t(key, params), params)
}

export function translateLocale(locale: string, key: string, params?: Record<string, string | number>): string {
  return formatMessage(lookupKey(dictFor(locale), key) ?? lookupKey(DICTS.en, key) ?? key, params)
}

export function createDictTranslate(dict: Record<string, string>): Translate {
  return (key, params) => formatMessage(lookupKey(dict, key) ?? lookupKey(DICTS.en, key) ?? key, params as Record<string, string | number> | undefined)
}
