import {useState, type ReactElement} from 'react'
import type {ChangeItemDto, DiffRow, ProfileFieldDto} from '../../shared/types'
import {hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import {DiffRows} from '../diffView'
import {visibleDiffRows} from '../format'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/changes.module.css'

const css = cssMap(cssMod)
const baseCss = cssMap(baseMod)

type PromptLikeItem = Extract<ChangeItemDto, {kind: 'prompt' | 'context'}>
type SkillItem = Extract<ChangeItemDto, {kind: 'skill'}>
type ResourceItem = Extract<ChangeItemDto, {kind: 'resource'}>
type PermissionItem = Extract<ChangeItemDto, {kind: 'permission'}>
type ProfileFieldItem = Extract<ChangeItemDto, {kind: 'profile'; part: 'field'}>
type ProfileBodyItem = Extract<ChangeItemDto, {kind: 'profile'; part: 'body'}>
type ProfileAvatarItem = Extract<ChangeItemDto, {kind: 'profile'; part: 'avatar'}>

const NO_EXPANDED_GAPS: ReadonlySet<number> = new Set<number>()

export interface ChangeBodyProps {
  item: ChangeItemDto
  t: Translate
  onlyChanges: boolean
}

export function rowsForChanges(lines: readonly DiffRow[], onlyChanges: boolean): DiffRow[] {
  return visibleDiffRows(lines, onlyChanges, NO_EXPANDED_GAPS)
}

export function sanitizeSvg(svg: string): string {
  return svg
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
}

export function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizeSvg(svg))}`
}

export function avatarDataUrl(svg: string | null): string | null {
  return svg === null ? null : svgDataUri(svg)
}

export function OverlapSection(props: {item: ChangeItemDto; t: Translate}): ReactElement {
  const {item, t} = props
  const [showThree, setShowThree] = useState(false)
  const targetText = item.targetText ?? null
  return (
    <div className={css.overlapBox} data-part="overlap-box" aria-label={t('diff.overlap')}>
      <div className={css.overlapHead}>
        <span className={css.overlapPill} data-part="overlap-pill">
          <Icon name="warning" size={12} />
          <span>{t('draft.overlapTag')}</span>
        </span>
        <button
          type="button"
          className={css.threeWayBtn}
          data-part="three-way-toggle"
          aria-expanded={showThree}
          onClick={() => {
            setShowThree(prev => !prev)
          }}
        >
          {showThree ? t('diff.hideThreeWay') : t('diff.showThreeWay')}
        </button>
      </div>
      {item.baseText !== null ? (
        <details className={css.baseDetails} data-part="base-details">
          <summary className={css.baseSummary}>{t('change.baseText')}</summary>
          <pre className={css.threePre}>{item.baseText}</pre>
        </details>
      ) : null}
      {showThree ? (
        <div className={css.threeGrid} data-part="three-grid">
          <div className={css.threeCol}>
            <div className={css.threeLabel}>{t('change.baseText')}</div>
            <pre className={css.threePre}>{item.baseText ?? t('common.none')}</pre>
          </div>
          <div className={css.threeCol}>
            <div className={css.threeLabel}>{t('change.currentText')}</div>
            <pre className={css.threePre}>{item.currentText ?? t('common.none')}</pre>
          </div>
          <div className={css.threeCol}>
            <div className={css.threeLabel}>{t('change.targetText')}</div>
            <pre className={css.threePre}>{targetText ?? t('common.none')}</pre>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function PromptContextBody(props: {item: PromptLikeItem; t: Translate; onlyChanges: boolean}): ReactElement {
  return (
    <div className={css.sectionBlock} data-part="prompt-context-body">
      <DiffRows rows={rowsForChanges(props.item.lines, props.onlyChanges)} t={props.t} />
    </div>
  )
}

export function SkillBody(props: {item: SkillItem; t: Translate; onlyChanges: boolean}): ReactElement {
  return (
    <div className={css.sectionBlock} data-part="skill-body">
      <div className={css.sectionLabel}>{props.t('change.skillDesc')}</div>
      <DiffRows rows={rowsForChanges(props.item.descLines, props.onlyChanges)} t={props.t} />
      <div className={css.sectionBlock} data-part="skill-body-diff">
        <DiffRows rows={rowsForChanges(props.item.lines, props.onlyChanges)} t={props.t} />
      </div>
      <div className={css.sectionBlock} data-part="skill-attached">
        <div className={css.sectionLabel}>{props.t('change.extraFiles')}</div>
        <div className={css.chipRow}>
          {props.item.attachedAdded.map(name => (
            <span key={`add-${name}`} className={css.chipAdded} data-att-chip="added">{`+${name}`}</span>
          ))}
          {props.item.attachedRemoved.map(name => (
            <span key={`rm-${name}`} className={css.chipRemoved} data-att-chip="removed">{`-${name}`}</span>
          ))}
        </div>
      </div>
    </div>
  )
}

export function ResourceBody(props: {item: ResourceItem; t: Translate; onlyChanges: boolean}): ReactElement {
  const {item, t} = props
  const rows = props.onlyChanges ? item.rows.filter(r => r.oldText !== r.newText) : item.rows
  return (
    <div className={css.sectionBlock} data-part="resource-body">
      <div className={css.resMeta}>
        <span className={css.resKindBadge} data-part="res-kind">
          {item.resKind}
        </span>
        <span className={item.bundled ? css.bundledBadge : css.bundledExternal} data-part="res-bundled" data-bundled={item.bundled ? 'true' : 'false'}>
          {item.bundled ? t('change.resourceBundled') : t('change.resourceExternal')}
        </span>
      </div>
      <div className={css.resRows}>
        {rows.map(row => (
          <div key={row.label} className={css.resRow} data-res-label={row.label}>
            <span className={css.resLabel}>{row.label}</span>
            <span className={css.resOld}>{row.oldText === '' ? t('common.none') : row.oldText}</span>
            <span className={css.arrow}>{' -> '}</span>
            <span className={css.resNew}>{row.newText === '' ? t('common.none') : row.newText}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function PermissionBody(props: {item: PermissionItem; t: Translate}): ReactElement {
  const {item, t} = props
  const stateClass = item.toAllowed ? `${baseCss.tag} ${css.allowTag}` : `${baseCss.tag} ${css.denyTag}`
  return (
    <div className={css.permRow} data-part="permission-body">
      <code className={`${css.toolChip} ${baseCss.mono}`} data-part="perm-tool">
        {item.tool}
      </code>
      <span className={css.flowChip} data-part="perm-flow">
        <span className={css.flowFrom}>{item.fromText}</span>
        <span className={css.arrow}>{' -> '}</span>
        <span className={css.flowTo}>{item.toText}</span>
      </span>
      <span className={stateClass} data-allowed={item.toAllowed ? 'true' : 'false'}>
        {item.toAllowed ? t('change.allow') : t('change.deny')}
      </span>
    </div>
  )
}

function FieldValue(props: {field: ProfileFieldDto; t: Translate}): ReactElement {
  const {field, t} = props
  switch (field.fieldType) {
    case 'text':
      return (
        <div className={css.beforeAfter} data-field-type="text">
          <div className={css.beforeAfterCol}>
            <div className={css.colCaption}>{t('version.current')}</div>
            <div className={css.textBox}>{field.textOld}</div>
          </div>
          <span className={css.arrow}>{' -> '}</span>
          <div className={css.beforeAfterCol}>
            <div className={css.colCaption}>{t('change.targetText')}</div>
            <div className={css.textBox}>{field.textNew}</div>
          </div>
        </div>
      )
    case 'tags':
      return (
        <div className={css.tagBox} data-field-type="tags">
          <div className={css.chipRow}>
            {field.tagsAdded.map(tag => (
              <span key={`add-${tag}`} className={css.tagPillAdd} data-tag-chip="added">
                {tag}
              </span>
            ))}
            {field.tagsRemoved.map(tag => (
              <span key={`rm-${tag}`} className={css.tagPillRemove} data-tag-chip="removed">
                {tag}
              </span>
            ))}
          </div>
        </div>
      )
    case 'select':
      return (
        <div className={css.beforeAfter} data-field-type="select">
          <div className={css.beforeAfterCol}>
            <div className={css.colCaption}>{t('version.current')}</div>
            <div className={`${css.textBox} ${css.selectBox}`}>{field.selectOld}</div>
          </div>
          <span className={css.arrow}>{' -> '}</span>
          <div className={css.beforeAfterCol}>
            <div className={css.colCaption}>{t('change.targetText')}</div>
            <div className={`${css.textBox} ${css.selectBox}`}>{field.selectNew}</div>
          </div>
        </div>
      )
  }
}

export function ProfileFieldBody(props: {item: ProfileFieldItem; t: Translate}): ReactElement {
  return (
    <div className={css.fieldWrap} data-part="profile-field-body">
      <div className={css.fieldLabel}>{props.item.field.label}</div>
      <FieldValue field={props.item.field} t={props.t} />
    </div>
  )
}

export function ProfileBodyView(props: {item: ProfileBodyItem; t: Translate; onlyChanges: boolean}): ReactElement {
  return (
    <div className={css.sectionBlock} data-part="profile-body-diff">
      <DiffRows rows={rowsForChanges(props.item.lines, props.onlyChanges)} t={props.t} />
    </div>
  )
}

export function ProfileAvatarBody(props: {item: ProfileAvatarItem; t: Translate}): ReactElement {
  const {item, t} = props
  return (
    <div className={css.avatarPair} data-part="avatar-pair" style={hueVars('celadon')}>
      <div className={css.avatarCol}>
        <div className={css.avatarSideLabel}>{t('version.current')}</div>
        {item.oldSvg === null ? (
          <div className={css.avatarPlaceholder} data-part="avatar-old-empty">
            {t('diff.added')}
          </div>
        ) : (
          <img className={css.avatarImg} src={svgDataUri(item.oldSvg)} alt={`${item.title} current`} data-part="avatar-old-img" />
        )}
      </div>
      <div className={css.avatarCol}>
        <div className={css.avatarSideLabel}>{t('change.targetText')}</div>
        {item.newSvg === null ? (
          <div className={css.avatarPlaceholder} data-part="avatar-new-empty">
            {t('diff.removed')}
          </div>
        ) : (
          <img className={css.avatarImg} src={svgDataUri(item.newSvg)} alt={`${item.title} target`} data-part="avatar-new-img" />
        )}
      </div>
    </div>
  )
}

function ProfilePartBody(props: ChangeBodyProps & {item: Extract<ChangeItemDto, {kind: 'profile'}>}): ReactElement {
  const {item, t, onlyChanges} = props
  switch (item.part) {
    case 'field':
      return <ProfileFieldBody item={item} t={t} />
    case 'body':
      return <ProfileBodyView item={item} t={t} onlyChanges={onlyChanges} />
    case 'avatar':
      return <ProfileAvatarBody item={item} t={t} />
  }
}

function KindBody(props: ChangeBodyProps): ReactElement {
  const {item, t, onlyChanges} = props
  switch (item.kind) {
    case 'prompt':
    case 'context':
      return <PromptContextBody item={item} t={t} onlyChanges={onlyChanges} />
    case 'skill':
      return <SkillBody item={item} t={t} onlyChanges={onlyChanges} />
    case 'resource':
      return <ResourceBody item={item} t={t} onlyChanges={onlyChanges} />
    case 'permission':
      return <PermissionBody item={item} t={t} />
    case 'profile':
      return <ProfilePartBody item={item} t={t} onlyChanges={onlyChanges} />
  }
}

export function ChangeBody(props: ChangeBodyProps): ReactElement {
  const {item, t, onlyChanges} = props
  return (
    <div className={css.bodyRoot} data-kind-body={item.kind}>
      <KindBody item={item} t={t} onlyChanges={onlyChanges} />
      {item.overlap ? <OverlapSection item={item} t={t} /> : null}
    </div>
  )
}

export const ChangeItemBody = ChangeBody
