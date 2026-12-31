import {createElement as h, type ReactElement} from 'react'
import sheetMarkup from '../../icon.svg?raw'
import type {Translate} from './i18n'

const svgStart = sheetMarkup.indexOf('<svg')
const innerStart = sheetMarkup.indexOf('>', svgStart) + 1
const viewBox = /viewBox="([^"]+)"/.exec(sheetMarkup.slice(svgStart, innerStart))?.[1] ?? '0 0 64 64'
const INNER_MARKUP = sheetMarkup.slice(innerStart, sheetMarkup.lastIndexOf('</svg>')).replace(/\s+id="[^"]*"/g, '')

export function TeamPanelIcon({size = 18}: {size?: number}): ReactElement {
  return h('svg', {width: size, height: size, viewBox, 'aria-hidden': true, dangerouslySetInnerHTML: {__html: INNER_MARKUP}})
}

export function TeamPage({t}: {t: Translate}): ReactElement {
  return h(
    'div',
    {className: 'dsh-teammate-page'},
    h('div', {className: 'dsh-teammate-pagecontent'}, h('div', {className: 'dsh-teammate-pagehead'}, h('h1', {className: 'dsh-teammate-pagetitle'}, t('title')))),
  )
}
