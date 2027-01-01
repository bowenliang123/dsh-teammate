import {useId, useState, type ReactElement, type ReactNode} from 'react'
import type {HueKey} from '../shared/constants'
import {cssMap} from './cssMap'
import {HUE_PALETTE, hueStyleVars} from './hues'
import cssMod from './styles/primitives.module.css'

const css = cssMap(cssMod)

const SQUIRCLE_D = 'M24 3C38.8 3 45 9.2 45 24C45 38.8 38.8 45 24 45C9.2 45 3 38.8 3 24C3 9.2 9.2 3 24 3Z'
const INNER_D = 'M24 5.5C37.2 5.5 42.5 10.8 42.5 24C42.5 37.2 37.2 42.5 24 42.5C10.8 42.5 5.5 37.2 5.5 24C5.5 10.8 10.8 5.5 24 5.5Z'

const MOTIFS: readonly ReactNode[] = [
  <>
    <circle cx="24" cy="24" r="9.5" />
    <path d="M28.5 19.5l-2.2 6.8-6.8 2.2 2.2-6.8 6.8-2.2z" />
    <circle cx="24" cy="24" r="1.6" fill="#F5D38B" stroke="none" />
  </>,
  <>
    <path d="M24 14l8.5 3.4v6.4c0 5.4-3.6 8.8-8.5 11.2-4.9-2.4-8.5-5.8-8.5-11.2v-6.4L24 14z" />
    <path d="M20.5 23.8l2.4 2.4 4.8-4.8" stroke="#F5D38B" />
  </>,
  <>
    <path d="M32.5 15.5c-6.5.5-12 4.5-14 11l-3 6 6-3c6.5-2 11-7.5 11-14zM18.5 26.5l8-8" />
    <path d="M14.5 33.5h6" stroke="#F5D38B" />
  </>,
  <>
    <path d="M24 15v18M18.5 33h11M14.5 19h19M14.5 19l-3 6.5h6l-3-6.5zM33.5 19l-3 6.5h6l-3-6.5z" />
    <circle cx="24" cy="15" r="2" fill="#F5D38B" stroke="none" />
  </>,
  <>
    <circle cx="22" cy="22" r="7.5" />
    <path d="M27.5 27.5L33 33" />
    <path d="M18.5 22h7" stroke="#F5D38B" />
  </>,
  <>
    <path d="M14.5 17.5L24 12l9.5 5.5L24 23l-9.5-5.5zM14.5 22.5L24 28l9.5-5.5M14.5 27.5L24 33l9.5-5.5" />
    <circle cx="33.5" cy="17.5" r="1.6" fill="#F5D38B" stroke="none" />
  </>,
]

export function motifIndexForSlug(slug: string): number {
  let hash = 0
  for (let i = 0; i < slug.length; i += 1) {
    hash = (hash * 31 + slug.charCodeAt(i)) >>> 0
  }
  return hash % MOTIFS.length
}

export function hueVars(hue: HueKey): Record<string, string> {
  return hueStyleVars(hue)
}

export function Avatar(props: {slug: string; hue: HueKey; title: string; size?: number; customSrc?: string; className?: string}): ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const uid = useId()
  const customSrc = props.customSrc
  const size = props.size ?? 40
  const pair = HUE_PALETTE[props.hue].pair
  const wrapperClass = props.className === undefined ? css.avatar : `${css.avatar} ${props.className}`
  const bgId = `${uid}-bg`
  const sheenId = `${uid}-sheen`
  const showImg = customSrc !== undefined && failedSrc !== customSrc
  return (
    <span className={wrapperClass} style={hueVars(props.hue)}>
      {showImg ? (
        <img
          src={customSrc}
          alt={props.title}
          width={size}
          height={size}
          className={css.avatarImg}
          onError={() => {
            setFailedSrc(customSrc)
          }}
        />
      ) : (
        <svg width={size} height={size} viewBox="0 0 48 48" className={css.squircle} role="img" aria-label={props.title}>
          <title>{props.title}</title>
          <defs>
            <radialGradient id={bgId} cx="30%" cy="22%" r="82%">
              <stop offset="0%" stopColor={pair[0]} />
              <stop offset="100%" stopColor={pair[1]} />
            </radialGradient>
            <linearGradient id={sheenId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
              <stop offset="48%" stopColor="#FFFFFF" stopOpacity="0.05" />
              <stop offset="100%" stopColor="#1A1410" stopOpacity="0.16" />
            </linearGradient>
          </defs>
          <path d={SQUIRCLE_D} fill={`url(#${bgId})`} />
          <path d={SQUIRCLE_D} fill={`url(#${sheenId})`} />
          <path d={INNER_D} fill="none" stroke="rgba(251, 246, 236, 0.28)" strokeWidth="1" />
          <g className={css.glyph} fill="none" stroke="#FBF6EC" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            {MOTIFS[motifIndexForSlug(props.slug)]}
          </g>
          <circle cx="36.5" cy="11.5" r="1.8" fill="#F5D38B" />
        </svg>
      )}
    </span>
  )
}
