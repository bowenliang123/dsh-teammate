import {MarkdownText, Modal} from '@deepseek-ai/dsh-client-ui-primitives'
import {useMemo, type ComponentProps, type ReactElement, type ReactNode} from 'react'
import {cssMap} from './cssMap'
import type {Translate} from './i18n'
import cssMod from './styles/primitives.module.css'

const css = cssMap(cssMod)

const MARKDOWN_LABELS: ComponentProps<typeof MarkdownText>['labels'] = {code: {copyLabel: 'Copy', copiedLabel: 'Copied'}, footnotes: 'Footnotes'}

export function makePathImages(resolveImage?: (src: string) => string | undefined): NonNullable<ComponentProps<typeof MarkdownText>['pathImages']> | undefined {
  const fn = resolveImage
  if (fn === undefined) return
  return {resolve: (value: string): string | undefined => fn(value)}
}

export function TmMarkdown(props: {text: string; resolveImage?: (src: string) => string | undefined; t?: Translate; variant?: 'body' | 'compact'}): ReactElement {
  const copyLabel = props.t === undefined ? MARKDOWN_LABELS.code.copyLabel : props.t('common.copy')
  const copiedLabel = props.t === undefined ? MARKDOWN_LABELS.code.copiedLabel : props.t('common.copied')
  const footnotesLabel = props.t === undefined ? MARKDOWN_LABELS.footnotes : props.t('md.footnotes')
  const labels = useMemo(() => ({code: {copyLabel, copiedLabel}, footnotes: footnotesLabel}), [copyLabel, copiedLabel, footnotesLabel])
  return (
    <div className={css.markdownWrap}>
      <MarkdownText text={props.text} labels={labels} pathImages={makePathImages(props.resolveImage)} variant={props.variant ?? 'body'} omitHtml />
    </div>
  )
}

export function TmModal(props: {
  open: boolean
  onClose: () => void
  title: string
  closeLabel: string
  children?: ReactNode
  footer?: ReactNode
  wide?: boolean
  description?: string
  tone?: 'warning'
}): ReactElement {
  const modalClass = props.wide ? `${css.modalWide} ${css.modalBody}` : css.modalBody
  return (
    <Modal open={props.open} onClose={props.onClose} title={props.title} closeLabel={props.closeLabel} description={props.description} tone={props.tone} footer={props.footer} className={modalClass}>
      <div className={css.modalBody}>{props.children}</div>
    </Modal>
  )
}

type TagTone = 'neutral' | 'draft' | 'live' | 'hue'

const TONE_CLASS: Record<TagTone, string> = {neutral: css.tagNeutral, draft: css.tagDraft, live: css.tagLive, hue: css.tagHue}

export function Tag(props: {children: ReactNode; tone?: TagTone; className?: string}): ReactElement {
  const toneClass = TONE_CLASS[props.tone ?? 'neutral']
  const className = props.className === undefined ? `${css.tag} ${toneClass}` : `${css.tag} ${toneClass} ${props.className}`
  return <span className={className}>{props.children}</span>
}

export function SegPills<T extends string>(props: {options: ReadonlyArray<{value: T; label: string; count?: number}>; value: T; onChange: (v: T) => void; ariaLabel: string}): ReactElement {
  return (
    <div className={css.segPills} role="group" aria-label={props.ariaLabel}>
      {props.options.map(option => {
        const active = option.value === props.value
        const cls = active ? `${css.segPill} ${css.segPillActive}` : css.segPill
        return (
          <button
            key={option.value}
            type="button"
            className={cls}
            aria-pressed={active}
            onClick={() => {
              props.onChange(option.value)
            }}
          >
            <span>{option.label}</span>
            {option.count === undefined ? null : <span className={css.segCount}>{option.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
