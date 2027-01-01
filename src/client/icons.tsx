import type {ReactElement, ReactNode} from 'react'

export type IconName =
  | 'chevronDown'
  | 'chevronRight'
  | 'chevronLeft'
  | 'arrowLeft'
  | 'arrowRight'
  | 'plus'
  | 'check'
  | 'close'
  | 'search'
  | 'more'
  | 'upload'
  | 'download'
  | 'send'
  | 'sparkles'
  | 'layers'
  | 'clock'
  | 'grid'
  | 'list'
  | 'chat'
  | 'training'
  | 'shield'
  | 'folder'
  | 'link'
  | 'tool'
  | 'file'
  | 'refresh'
  | 'edit'
  | 'trash'
  | 'copy'
  | 'external'
  | 'warning'
  | 'star'
  | 'globe'
  | 'sliders'
  | 'archive'
  | 'branch'
  | 'history'
  | 'play'
  | 'info'
  | 'medal'

export const ALL_ICON_NAMES: readonly IconName[] = [
  'chevronDown',
  'chevronRight',
  'chevronLeft',
  'arrowLeft',
  'arrowRight',
  'plus',
  'check',
  'close',
  'search',
  'more',
  'upload',
  'download',
  'send',
  'sparkles',
  'layers',
  'clock',
  'grid',
  'list',
  'chat',
  'training',
  'shield',
  'folder',
  'link',
  'tool',
  'file',
  'refresh',
  'edit',
  'trash',
  'copy',
  'external',
  'warning',
  'star',
  'globe',
  'sliders',
  'archive',
  'branch',
  'history',
  'play',
  'info',
  'medal',
]

const ICONS: Record<IconName, ReactNode> = {
  chevronDown: <path d="M4 6l4 4 4-4" />,
  chevronRight: <path d="M6 4l4 4-4 4" />,
  chevronLeft: <path d="M10 4L6 8l4 4" />,
  arrowLeft: <path d="M13 8H3m4-4L3 8l4 4" />,
  arrowRight: <path d="M3 8h10M9 4l4 4-4 4" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  check: <path d="M3 8.5l3.2 3.2L13 4.8" />,
  close: <path d="M4.5 4.5l7 7m0-7l-7 7" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="M10.2 10.2L13.5 13.5" />
    </>
  ),
  more: (
    <>
      <circle cx="3.5" cy="8" r="0.9" />
      <circle cx="8" cy="8" r="0.9" />
      <circle cx="12.5" cy="8" r="0.9" />
    </>
  ),
  upload: <path d="M8 10.5V2.5m-3 3l3-3 3 3M3 10.5v2a1 1 0 001 1h8a1 1 0 001-1v-2" />,
  download: <path d="M8 2.5v8m-3-3l3 3 3-3M3 10.5v2a1 1 0 001 1h8a1 1 0 001-1v-2" />,
  send: <path d="M2.5 8l11-5-3.5 10-2.5-4-5-1zm5 1l6-6" />,
  sparkles: <path d="M6 2.5l1.1 2.9L10 6.5l-2.9 1.1L6 10.5l-1.1-2.9L2 6.5l2.9-1.1L6 2.5zM11.5 9.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" />,
  layers: <path d="M2 5.5l6-3 6 3-6 3-6-3zM2 8.5l6 3 6-3M2 11.5l6 3 6-3" />,
  clock: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2.2 1.3" />
    </>
  ),
  grid: (
    <>
      <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" />
      <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" />
      <rect x="9" y="9" width="4.5" height="4.5" rx="1" />
    </>
  ),
  list: <path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />,
  chat: <path d="M13.5 10.5a1.5 1.5 0 01-1.5 1.5H5l-2.5 2v-10A1.5 1.5 0 014 2.5h8A1.5 1.5 0 0113.5 4v6.5z" />,
  training: <path d="M2.5 6L8 3l5.5 3L8 9 2.5 6zM5 7.6v3c0 1 1.4 2 3 2s3-1 3-2v-3M13.5 6v4.5" />,
  shield: (
    <>
      <path d="M8 2l4.75 1.9v3.6c0 3-2 4.9-4.75 6.5-2.75-1.6-4.75-3.5-4.75-6.5V3.9L8 2z" />
      <path d="M6.2 7.8l1.3 1.3 2.4-2.4" />
    </>
  ),
  folder: <path d="M2 4.5A1.5 1.5 0 013.5 3h3L8 4.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5v-7z" />,
  link: <path d="M6.5 9.5a2.5 2.5 0 010-3.5l1.5-1.5a2.5 2.5 0 013.5 3.5L10 9.5M9.5 6.5a2.5 2.5 0 010 3.5L8 11.5a2.5 2.5 0 01-3.5-3.5L6 6.5" />,
  tool: <path d="M10.5 2.2a3.2 3.2 0 00-4.1 4.1l-4 4a1.8 1.8 0 002.6 2.6l4-4a3.2 3.2 0 004.1-4.1L11 6.8 9.3 5.1l1.2-2.9z" />,
  file: <path d="M4 2.5h5l3 3v8H4v-11zM9 2.5v3h3" />,
  refresh: <path d="M2.5 8a5.5 5.5 0 019.4-3.9l1.6 1.5M13.5 2.5v3.1h-3.1M13.5 8a5.5 5.5 0 01-9.4 3.9l-1.6-1.5M2.5 13.5v-3.1h3.1" />,
  edit: <path d="M10.5 2.8l2.7 2.7-7.5 7.5H3v-2.7l7.5-7.5zM9 4.3l2.7 2.7" />,
  trash: <path d="M2.5 4h11M5.5 4V2.5h5V4M4 4l.6 9.5h6.8L12 4M6.5 6.5v4.5M9.5 6.5v4.5" />,
  copy: (
    <>
      <rect x="6" y="6" width="7.5" height="7.5" rx="1.5" />
      <path d="M10.5 6V4a1 1 0 00-1-1H4a1 1 0 00-1 1v5.5a1 1 0 001 1h2" />
    </>
  ),
  external: <path d="M9.5 2.5h4v4M13.5 2.5l-6 6M11.5 9.5v3a1 1 0 01-1 1h-7a1 1 0 01-1-1v-7a1 1 0 011-1h3" />,
  warning: <path d="M8 2.2L14.5 13h-13L8 2.2zM8 6v3.5M8 11.2v.3" />,
  star: <path d="M8 2l1.85 3.75 4.15.6-3 2.92.7 4.13L8 11.35l-3.7 2.05.7-4.13-3-2.92 4.15-.6L8 2z" />,
  globe: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.6 1.5 2.4 3.3 2.4 5.5s-.8 4-2.4 5.5c-1.6-1.5-2.4-3.3-2.4-5.5S6.4 4 8 2.5z" />
    </>
  ),
  sliders: (
    <>
      <path d="M2.5 4.5h2m4 0h7M2.5 11.5h4m4 0h3" />
      <circle cx="6.5" cy="4.5" r="1.5" />
      <circle cx="9.5" cy="11.5" r="1.5" />
    </>
  ),
  archive: (
    <>
      <rect x="2.5" y="2.5" width="11" height="3" rx="0.8" />
      <path d="M3.5 5.5v7a1 1 0 001 1h7a1 1 0 001-1v-7M6.5 8.5h3" />
    </>
  ),
  branch: (
    <>
      <circle cx="4.5" cy="4" r="1.75" />
      <circle cx="4.5" cy="12" r="1.75" />
      <circle cx="11.5" cy="4.5" r="1.75" />
      <path d="M4.5 5.75v4.5M11.5 6.25c0 2.5-3 2.75-5.5 3" />
    </>
  ),
  history: <path d="M2.5 8a5.5 5.5 0 115.5 5.5c-2 0-3.7-.8-4.8-2.2L2 10M2.5 6v4h4M8 5v3.2l2.2 1.3" />,
  play: <path d="M5.5 3.5l7 4.5-7 4.5v-9z" />,
  info: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 7.5v3.2M8 5.2v.3" />
    </>
  ),
  medal: (
    <>
      <circle cx="8" cy="9.8" r="3.8" />
      <path d="M5 6.8L3 1.5h3l2 2.8 2-2.8h3l-2 5.3M8 8l.7 1.4 1.5.2-1.1 1 .3 1.5L8 11.3l-1.4.8.3-1.5-1.1-1 1.5-.2L8 8z" />
    </>
  ),
}

function glyphFor(name: string): ReactNode {
  return Object.hasOwn(ICONS, name) ? ICONS[name as IconName] : ICONS.file
}

export function Icon(props: {name: IconName; size?: number; className?: string; strokeWidth?: number}): ReactElement {
  const size = props.size ?? 16
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={props.strokeWidth ?? 1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={props.className}
    >
      {glyphFor(props.name)}
    </svg>
  )
}
