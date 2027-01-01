import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode} from 'react'
import type {TeamMateApi} from '../shared/api'
import type {HueKey} from '../shared/constants'
import type {TeammateSummary} from '../shared/types'
import {Avatar, hueVars} from './avatar'
import {cssMap} from './cssMap'
import type {Translate} from './i18n'
import {Icon} from './icons'
import {Popover, type PortalComp} from './popover'
import type {TeamStore} from './store'
import cssMod from './styles/composer.module.css'

const css = cssMap(cssMod)

export interface ComposerPillProps {
  store: TeamStore
  sessionId: string
  t: Translate
  setMode?: (sessionId: string, mode: string) => Promise<void>
  portal?: PortalComp
}

export type SlotPortalHook = () => (props: {children?: ReactNode}) => ReactNode

export interface ComposerSlotProps {
  sessionId: string
  t: Translate
  useDocumentPortal?: SlotPortalHook
}

export interface ComposerPillDeps {
  store: TeamStore
  api: Pick<TeamMateApi, 'setSessionMode'>
}

export function filterTeammatesForMenu(list: readonly TeammateSummary[], q: string): TeammateSummary[] {
  const needle = q.trim().toLowerCase()
  if (needle === '') return [...list]
  return list.filter(item => `${item.title} ${item.slug} ${item.tags.join(' ')}`.toLowerCase().includes(needle))
}

function pillClassFor(kind: 'auto' | 'off' | 'member', open: boolean): string {
  const base = kind === 'auto' ? `${css.pill} ${css.pillAuto}` : kind === 'off' ? `${css.pill} ${css.pillOff}` : `${css.pill} ${css.pillMember}`
  return open ? `${base} ${css.pillOpen}` : base
}

export function ComposerPill(props: ComposerPillProps): ReactElement | null {
  const {store, sessionId, t} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const hasOverview = snap.overview !== null
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (sessionId === '') return
    void store.ensureMode(sessionId)
    if (!hasOverview) void store.ensureOverview()
  }, [store, sessionId, hasOverview])

  const closeMenu = useCallback((): void => {
    setOpen(false)
  }, [])

  if (sessionId === '') return null

  const dto = snap.modes[sessionId]
  const modeValue = dto?.mode ?? 'auto'
  const teammates = snap.overview === null ? [] : snap.overview.teammates

  if (dto?.locked === true) {
    const guide = snap.sessionBindings.some(b => b.sessionId === sessionId && b.purpose === 'create') || (dto.trainingSlug ?? '') === ''
    return (
      <span className={css.root}>
        <button type="button" className={`${css.pill} ${css.pillLocked}`} disabled aria-disabled="true" title={t('mode.lockedTitle')} data-testid="tm-mode-locked" data-mode={modeValue}>
          <Icon name="shield" size={12} />
          <span className={css.pillLabel}>{t(guide ? 'mode.guideLocked' : 'mode.trainingLocked')}</span>
        </button>
      </span>
    )
  }

  const isAuto = modeValue === 'auto'
  const isOff = modeValue === 'off'
  const member = teammates.find(item => !isAuto && !isOff && item.slug === modeValue)
  const pillKind: 'auto' | 'off' | 'member' = isAuto ? 'auto' : isOff ? 'off' : 'member'
  const pillLabel = isAuto ? t('mode.auto') : isOff ? t('mode.off') : member === undefined ? modeValue : member.title
  const pillHue: HueKey = member?.hue ?? (isAuto ? 'ochre' : 'mist')
  const filtered = filterTeammatesForMenu(teammates, search)

  const chooseMode = async (nextMode: string): Promise<void> => {
    setErrorMsg(null)
    try {
      if (props.setMode !== undefined) {
        await props.setMode(sessionId, nextMode)
      } else {
        await store.setSessionMode(sessionId, nextMode)
      }
      setOpen(false)
      setSearch('')
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Request failed'
      store.pushNotice(message)
      setErrorMsg(message)
      setOpen(true)
    }
  }

  const selectHandler =
    (nextMode: string): (() => void) =>
    () => {
      void chooseMode(nextMode)
    }

  const toggleMenu = (): void => {
    if (open) {
      closeMenu()
      return
    }
    setErrorMsg(null)
    setOpen(true)
  }

  return (
    <span className={css.root}>
      <button
        ref={anchorRef}
        type="button"
        className={pillClassFor(pillKind, open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={t('mode.sectionModes')}
        style={hueVars(pillHue)}
        data-testid="tm-mode-trigger"
        data-mode={modeValue}
        onClick={toggleMenu}
      >
        {isAuto ? <Icon name="sparkles" size={13} className={css.autoIcon} /> : isOff ? <Icon name="shield" size={13} /> : <span className={css.hueDot} data-testid="tm-mode-dot" aria-hidden="true" />}
        <span className={css.pillLabel}>{pillLabel}</span>
        <span className={css.chevron}>
          <Icon name="chevronDown" size={12} />
        </span>
      </button>
      <Popover open={open} onClose={closeMenu} anchorRef={anchorRef} align="end" portal={props.portal} className={css.menu} ariaLabel={t('mode.sectionModes')}>
        {teammates.length >= 4 ? (
          <div className={css.searchWrap}>
            <span className={css.searchIcon}>
              <Icon name="search" size={13} />
            </span>
            <input
              type="text"
              className={css.searchInput}
              value={search}
              placeholder={t('mode.searchPlaceholder')}
              aria-label={t('common.search')}
              data-testid="tm-mode-search"
              onInput={event => {
                setSearch(event.currentTarget.value)
              }}
            />
          </div>
        ) : null}
        <div className={css.sectionLabel}>{t('mode.sectionModes')}</div>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={isAuto}
          className={isAuto ? `${css.item} ${css.itemActive}` : css.item}
          data-testid="tm-mode-option-auto"
          onClick={selectHandler('auto')}
        >
          <span className={`${css.modeIcon} ${css.modeIconAuto}`}>
            <Icon name="sparkles" size={14} />
          </span>
          <span className={css.optionBody}>
            <span className={css.optionTitle}>{t('mode.auto')}</span>
            <span className={css.optionDesc}>{t('mode.autoDesc')}</span>
          </span>
          {isAuto ? <Icon name="check" size={14} className={css.checkIcon} /> : null}
        </button>
        <button type="button" role="menuitemradio" aria-checked={isOff} className={isOff ? `${css.item} ${css.itemActive}` : css.item} data-testid="tm-mode-option-off" onClick={selectHandler('off')}>
          <span className={`${css.modeIcon} ${css.modeIconOff}`}>
            <Icon name="shield" size={14} />
          </span>
          <span className={css.optionBody}>
            <span className={css.optionTitle}>{t('mode.off')}</span>
            <span className={css.optionDesc}>{t('mode.offDesc')}</span>
          </span>
          {isOff ? <Icon name="check" size={14} className={css.checkIcon} /> : null}
        </button>
        <div className={css.divider} role="separator" />
        <div className={css.sectionLabel}>{t('mode.sectionMembers')}</div>
        {filtered.map(item => {
          const selected = item.slug === modeValue
          const hint = item.model === null ? item.summary : `${item.summary} · ${item.model}`
          return (
            <button
              key={item.slug}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              className={selected ? `${css.item} ${css.itemActive}` : css.item}
              data-testid={`tm-mode-member-${item.slug}`}
              data-slug={item.slug}
              onClick={selectHandler(item.slug)}
            >
              <Avatar slug={item.slug} hue={item.hue} title={item.title} size={20} />
              <span className={css.optionBody}>
                <span className={css.optionTitle}>{item.title}</span>
                <span className={css.optionDesc}>{hint}</span>
              </span>
              {selected ? <Icon name="check" size={14} className={css.checkIcon} /> : <span className={css.versionMeta}>{item.version}</span>}
            </button>
          )
        })}
        {filtered.length === 0 ? <div className={css.empty}>{t('mode.emptySearch')}</div> : null}
        {errorMsg !== null ? (
          <div className={css.error} role="alert" data-testid="tm-mode-error">
            {errorMsg}
          </div>
        ) : null}
      </Popover>
    </span>
  )
}

export function createComposerPillComponent(deps: ComposerPillDeps): (props: ComposerSlotProps) => ReactElement {
  const setMode = async (sessionId: string, mode: string): Promise<void> => {
    const dto = await deps.api.setSessionMode({sessionId, mode})
    deps.store.applyMode(sessionId, dto)
  }

  function WithHookPortal(props: ComposerSlotProps & {useDocumentPortal: SlotPortalHook}): ReactElement {
    const {useDocumentPortal} = props
    const Portal = useDocumentPortal()
    const portal = useMemo<PortalComp>(() => {
      const BoundPortal: PortalComp = ({children}) => <Portal>{children}</Portal>
      return BoundPortal
    }, [Portal])
    return <ComposerPill store={deps.store} sessionId={props.sessionId} t={props.t} setMode={setMode} portal={portal} />
  }

  function ComposerPillSlot(props: ComposerSlotProps): ReactElement {
    const useDocumentPortal = props.useDocumentPortal
    if (useDocumentPortal !== undefined) {
      return <WithHookPortal sessionId={props.sessionId} t={props.t} useDocumentPortal={useDocumentPortal} />
    }
    return <ComposerPill store={deps.store} sessionId={props.sessionId} t={props.t} setMode={setMode} />
  }

  return ComposerPillSlot
}
