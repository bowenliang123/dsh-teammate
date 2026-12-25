import type {ReactElement} from 'react'

export interface SlotRegistration {
  name: string
  id?: string
  order?: number
}

export interface SlotsService {
  inject(name: string, callback: () => () => void): () => void
  register(registration: SlotRegistration, component: () => ReactElement): () => void
}

export interface ClientCtx {
  get(name: string): unknown
  effect(fn: () => unknown, label?: string): unknown
  slots: SlotsService
}
