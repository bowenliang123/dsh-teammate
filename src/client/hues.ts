import {HUE_KEYS, type HueKey} from '../shared/constants'
import type {MessageKey} from './locales/en'

export interface HuePaletteEntry {
  rgb: string
  pair: [string, string]
  lightAccent: string
  darkAccent: string
  labelKey: MessageKey
}

export const HUES = HUE_KEYS

export const HUE_PALETTE: Record<HueKey, HuePaletteEntry> = {
  mist: {rgb: '91, 130, 168', pair: ['#6f95b8', '#3f6387'], lightAccent: '#3e648c', darkAccent: '#93b8de', labelKey: 'hue.mist'},
  celadon: {rgb: '79, 138, 123', pair: ['#69ab97', '#397a68'], lightAccent: '#2f7363', darkAccent: '#82c4b0', labelKey: 'hue.celadon'},
  terracotta: {rgb: '178, 110, 75', pair: ['#ca8c66', '#9c5b39'], lightAccent: '#a35834', darkAccent: '#dfa07d', labelKey: 'hue.terracotta'},
  iris: {rgb: '126, 110, 158', pair: ['#9b8cc0', '#66568f'], lightAccent: '#62508d', darkAccent: '#b3a4dd', labelKey: 'hue.iris'},
  moss: {rgb: '110, 130, 82', pair: ['#8ea672', '#586f40'], lightAccent: '#536b39', darkAccent: '#abc48e', labelKey: 'hue.moss'},
  ochre: {rgb: '168, 135, 78', pair: ['#c9a86b', '#987838'], lightAccent: '#8d6928', darkAccent: '#dcbb7a', labelKey: 'hue.ochre'},
  petrol: {rgb: '78, 127, 140', pair: ['#6ca3b3', '#3c7283'], lightAccent: '#2e6a7b', darkAccent: '#88bfce', labelKey: 'hue.petrol'},
  rosewood: {rgb: '169, 107, 118', pair: ['#c28d98', '#935766'], lightAccent: '#904956', darkAccent: '#dba0ab', labelKey: 'hue.rosewood'},
}

export function normalizeHue(v: unknown): HueKey {
  return HUE_KEYS.find(h => h === v) ?? 'mist'
}

export function hueStyleVars(hue: HueKey): Record<string, string> {
  const entry = HUE_PALETTE[hue]
  return {'--tm-rgb': entry.rgb, '--tm-hue-rgb': entry.rgb, '--tm-art-a': entry.pair[0], '--tm-art-b': entry.pair[1], '--tm-accent': `light-dark(${entry.lightAccent}, ${entry.darkAccent})`}
}
