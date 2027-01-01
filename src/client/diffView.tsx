import {useState, type ReactElement, type ReactNode} from 'react'
import type {DiffRow, DiffSpan, FileDiffDto} from '../shared/types'
import {cssMap} from './cssMap'
import {visibleDiffRows} from './format'
import {tx, type Translate} from './i18n'
import cssMod from './styles/primitives.module.css'

const css = cssMap(cssMod)

type SimpleDiffRow = Extract<DiffRow, {kind: 'ctx' | 'add' | 'del'}>
type PairDiffRow = Extract<DiffRow, {kind: 'pair'}>

const SPAN_CLASS: Record<DiffSpan['kind'], string> = {same: css.spanSame, add: css.spanAdd, del: css.spanDel}
const LINE_SIGN: Record<SimpleDiffRow['kind'], string> = {ctx: '', add: '+', del: '-'}
const LINE_CLASS: Record<SimpleDiffRow['kind'], string> = {ctx: css.ctxLine, add: css.addLine, del: css.delLine}

export function renderSpans(spans: readonly DiffSpan[]): ReactNode {
  return spans.map((span, i) => (
    <span key={`${i}-${span.kind}`} className={SPAN_CLASS[span.kind]}>
      {span.text}
    </span>
  ))
}

export function pairLines(row: {oldText: string; newText: string; oldSpans?: DiffSpan[]; newSpans?: DiffSpan[]}): {oldLine: DiffSpan[] | string; newLine: DiffSpan[] | string} {
  return {oldLine: row.oldSpans ?? row.oldText, newLine: row.newSpans ?? row.newText}
}

export function toggleGapIndex(current: ReadonlySet<number>, index: number): ReadonlySet<number> {
  const next = new Set(current)
  if (next.has(index)) {
    next.delete(index)
  } else {
    next.add(index)
  }
  return next
}

export function initialGapSet(rows: readonly DiffRow[], defaultExpanded: boolean): ReadonlySet<number> {
  const set = new Set<number>()
  if (!defaultExpanded) return set
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].kind === 'gap') set.add(i)
  }
  return set
}

function bodyOf(content: DiffSpan[] | string): ReactNode {
  return typeof content === 'string' ? content : renderSpans(content)
}

function simpleRowBody(row: SimpleDiffRow): DiffSpan[] | string {
  return row.kind === 'ctx' ? row.text : (row.spans ?? row.text)
}

function simpleLineView(lineClass: string, num: number, sign: string, body: ReactNode, key: string): ReactElement {
  return (
    <div key={key} className={lineClass}>
      <span className={css.lineNum}>{num}</span>
      <span className={css.lineSign}>{sign}</span>
      <span className={css.lineText}>{body}</span>
    </div>
  )
}

function renderSimpleRow(row: SimpleDiffRow, key: string): ReactElement {
  const num = row.kind === 'del' ? row.on : row.nn
  const lineClass = `${css.diffRow} ${LINE_CLASS[row.kind]}`
  return simpleLineView(lineClass, num, LINE_SIGN[row.kind], bodyOf(simpleRowBody(row)), key)
}

function renderPairRow(row: PairDiffRow, key: string): ReactElement {
  const lines = pairLines(row)
  return (
    <div key={key} className={css.pairBlock}>
      {simpleLineView(`${css.diffRow} ${css.delLine}`, row.on, '-', bodyOf(lines.oldLine), `${key}-old`)}
      {simpleLineView(`${css.diffRow} ${css.addLine}`, row.nn, '+', bodyOf(lines.newLine), `${key}-new`)}
    </div>
  )
}

interface RowRenderCtx {
  expandedGaps: ReadonlySet<number>
  onToggleGap: (index: number) => void
  t: Translate
}

function renderRowList(rows: readonly DiffRow[], ctx: RowRenderCtx, keyPrefix: string): ReactNode {
  return rows.map((row, index) => {
    if (row.kind === 'pair') return renderPairRow(row, `${keyPrefix}-${index}`)
    if (row.kind === 'gap') {
      const expanded = ctx.expandedGaps.has(index)
      return (
        <div key={`${keyPrefix}-${index}`}>
          <button
            type="button"
            className={css.gapRow}
            aria-expanded={expanded}
            onClick={() => {
              ctx.onToggleGap(index)
            }}
          >
            <span>{expanded ? tx(ctx.t, 'diff.collapse') : tx(ctx.t, 'diff.expandGap', {n: row.count})}</span>
          </button>
          {expanded ? <div className={css.gapInner}>{renderRowList(visibleDiffRows(row.lines, false, ctx.expandedGaps), ctx, `${keyPrefix}-${index}-inner`)}</div> : null}
        </div>
      )
    }
    return renderSimpleRow(row, `${keyPrefix}-${index}`)
  })
}

export function DiffRows(props: {rows: readonly DiffRow[]; t: Translate; defaultExpandedGaps?: boolean}): ReactElement {
  const [expandedGaps, setExpandedGaps] = useState<ReadonlySet<number>>(() => initialGapSet(props.rows, props.defaultExpandedGaps !== false))
  const handleToggleGap = (index: number): void => {
    setExpandedGaps(prev => toggleGapIndex(prev, index))
  }
  const ctx: RowRenderCtx = {expandedGaps, onToggleGap: handleToggleGap, t: props.t}
  return <div className={css.diffBox}>{renderRowList(props.rows, ctx, 'row')}</div>
}

export function FileDiffBlock(props: {file: FileDiffDto; t: Translate}): ReactElement {
  return (
    <div className={css.fileBlock}>
      <div className={css.fileHead}>
        <span className={css.filePath}>{props.file.path}</span>
        <span className={css.fileStats}>
          <span className={css.fileAdded}>{`+${props.file.added}`}</span>
          <span className={css.fileRemoved}>{`-${props.file.removed}`}</span>
        </span>
      </div>
      <DiffRows rows={props.file.lines} t={props.t} />
    </div>
  )
}

export function FileDiffList(props: {files: readonly FileDiffDto[]; t: Translate}): ReactElement {
  if (props.files.length === 0) {
    return <div className={css.emptyDiff}>{props.t('diff.noChanges')}</div>
  }
  return (
    <div className={css.fileList}>
      {props.files.map(file => (
        <FileDiffBlock key={file.path} file={file} t={props.t} />
      ))}
    </div>
  )
}
