const DICT = Object.freeze({title: 'TeamMate'})

export type Translate = (key: string) => string

export const DICTS: Record<string, Record<string, string>> = {zh: DICT, en: DICT, ja: DICT, es: DICT, fr: DICT, de: DICT, ru: DICT, pt: DICT}
