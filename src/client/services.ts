import type {ReactElement} from 'react'

export interface SlotRegistration {
  name: string
  id?: string
  order?: number
  key?: string
  label?: () => string
  locale?: string
}

export interface SlotsService {
  inject(name: string, callback: () => () => void): () => void
  register(registration: SlotRegistration, component: (props: never) => ReactElement): () => void
}

export interface LocaleService {
  register(ns: string, dicts: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string) => string
}

export interface ClientCtx {
  get(name: string): unknown
  effect(fn: () => unknown, label?: string): unknown
  slots: SlotsService
  locale: LocaleService
}
