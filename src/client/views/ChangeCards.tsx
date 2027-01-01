import {useState, type ReactElement} from 'react'
import {CHANGE_KIND_ORDER, type ChangeKind, type HueKey} from '../../shared/constants'
import type {ChangeItemDto} from '../../shared/types'
import {hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import type {Translate} from '../i18n'
import {Icon, type IconName} from '../icons'
import {ChangeBody} from './changeBodies'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/changes.module.css'

const css = cssMap(cssMod)
const baseCss = cssMap(baseMod)

export const kindLabelKey: Record<ChangeKind, string> = {
  prompt: 'change.promptKind',
  skill: 'change.skillKind',
  context: 'change.contextKind',
  resource: 'change.resourceKind',
  permission: 'change.permissionKind',
  profile: 'change.profileKind',
}

const KIND_ICON: Record<ChangeKind, IconName> = {prompt: 'file', skill: 'sparkles', context: 'layers', resource: 'folder', permission: 'shield', profile: 'sliders'}
const KIND_HUE: Record<ChangeKind, HueKey> = {prompt: 'mist', skill: 'celadon', context: 'petrol', resource: 'ochre', permission: 'terracotta', profile: 'iris'}

type ChangeOp = ChangeItemDto['op']

const OP_LABEL_KEY: Record<ChangeOp, string> = {add: 'change.add', remove: 'change.remove', modify: 'change.modify'}
const OP_CLASS: Record<ChangeOp, string> = {add: css.opAdd, remove: css.opRemove, modify: css.opModify}

export interface ChangeCardsProps {
  items: readonly ChangeItemDto[]
  t: Translate
  selectable: boolean
  selectedKeys: readonly string[]
  onToggleKey?: ((key: string) => void) | undefined
  onlyChanges?: boolean
}

export function visibleChangeItems(items: readonly ChangeItemDto[], group: ChangeKind | 'all'): ChangeItemDto[] {
  return group === 'all' ? [...items] : items.filter(item => item.kind === group)
}

export function ChangeGroupHeader(props: {items: readonly ChangeItemDto[]; t: Translate}): ReactElement {
  const counts = new Map<ChangeKind, number>()
  for (const item of props.items) {
    counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
  }
  const entries = CHANGE_KIND_ORDER.filter(kind => counts.has(kind))
  return (
    <div className={css.groupHeader} data-part="group-header">
      <span className={css.groupTotal}>{`${props.items.length} ${props.t('draft.itemsUnit')}`}</span>
      {entries.map(kind => (
        <span key={kind} className={css.groupChip} data-kind-count={kind}>
          <span>{props.t(kindLabelKey[kind])}</span>
          <span className={baseCss.mono}>{counts.get(kind) ?? 0}</span>
        </span>
      ))}
    </div>
  )
}

interface ChangeCardRowProps {
  item: ChangeItemDto
  t: Translate
  selectable: boolean
  selected: boolean
  onToggleKey?: ((key: string) => void) | undefined
  onlyChanges: boolean
  collapsed: boolean
  onToggleCollapse: (key: string) => void
}

function ChangeCardRow(props: ChangeCardRowProps): ReactElement {
  const {item, t} = props
  const titleClass = item.kind === 'skill' ? `${css.title} ${baseCss.mono}` : css.title
  return (
    <article className={css.card} data-chg-key={item.changeKey} data-kind={item.kind} data-collapsed={props.collapsed ? 'true' : 'false'} style={hueVars(KIND_HUE[item.kind])}>
      <div className={css.cardHead}>
        {props.selectable ? (
          <input
            type="checkbox"
            className={css.checkbox}
            checked={props.selected}
            aria-label={item.title}
            onChange={() => {
              if (props.onToggleKey) {
                props.onToggleKey(item.changeKey)
              }
            }}
          />
        ) : null}
        <span className={css.kindTag}>
          <Icon name={KIND_ICON[item.kind]} size={12} />
          <span>{t(kindLabelKey[item.kind])}</span>
        </span>
        <span className={`${css.opBadge} ${OP_CLASS[item.op]}`} data-op={item.op}>
          {t(OP_LABEL_KEY[item.op])}
        </span>
        <span className={titleClass} data-part="title">
          {item.title}
        </span>
        {item.subPath !== null ? (
          <span className={`${css.subPath} ${baseCss.mono}`} data-part="sub-path">
            {item.subPath}
          </span>
        ) : null}
        <span className={css.stats}>
          <span className={css.statAdded}>{`+${item.stats.added}`}</span>
          <span className={css.statRemoved}>{`-${item.stats.removed}`}</span>
        </span>
        {item.orderChange !== undefined ? (
          <span className={css.orderBadge} data-part="order-change">
            <span>{t('diff.reorder')}</span> <span className={baseCss.mono}>{`${item.orderChange.from} -> ${item.orderChange.to}`}</span>
          </span>
        ) : null}
        <button
          type="button"
          className={css.collapseBtn}
          data-part="collapse-toggle"
          aria-expanded={!props.collapsed}
          aria-label={props.collapsed ? t('change.expand') : t('change.collapse')}
          onClick={() => {
            props.onToggleCollapse(item.changeKey)
          }}
        >
          <Icon name={props.collapsed ? 'chevronRight' : 'chevronDown'} size={14} />
        </button>
      </div>
      {!props.collapsed ? (
        <div className={css.cardBody} data-part="card-body">
          {item.reason !== undefined ? (
            <div className={css.reasonRow} data-part="reason">
              <span className={css.reasonLabel}>{t('change.reason')}</span>
              <span className={css.reasonText}>{item.reason}</span>
            </div>
          ) : null}
          <ChangeBody item={item} t={t} onlyChanges={props.onlyChanges} />
        </div>
      ) : null}
    </article>
  )
}

export function ChangeCards(props: ChangeCardsProps): ReactElement {
  const [collapsedKeys, setCollapsedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const only = props.onlyChanges ?? false
  const handleToggleCollapse = (key: string): void => {
    setCollapsedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }
      return next
    })
  }
  if (props.items.length === 0) {
    return (
      <div className={css.list}>
        <div className={css.emptyState} data-part="empty-state">
          {props.t('diff.noChanges')}
        </div>
      </div>
    )
  }
  return (
    <div className={css.list}>
      <ChangeGroupHeader items={props.items} t={props.t} />
      {props.items.map(item => (
        <ChangeCardRow
          key={item.changeKey}
          item={item}
          t={props.t}
          selectable={props.selectable}
          selected={props.selectedKeys.includes(item.changeKey)}
          onToggleKey={props.onToggleKey}
          onlyChanges={only}
          collapsed={collapsedKeys.has(item.changeKey)}
          onToggleCollapse={handleToggleCollapse}
        />
      ))}
    </div>
  )
}
