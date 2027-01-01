import {useState, type ReactElement} from 'react'
import {cssMap} from '../cssMap'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import type {DirectoryListingLike} from '../services'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/createModal.module.css'

const css = cssMap(cssMod)
const base = cssMap(baseMod)

export type ListDirectoryFn = (path?: string) => Promise<DirectoryListingLike>

export interface HostFolderPickerProps {
  listDirectory: ListDirectoryFn
  initialListing: DirectoryListingLike
  initialPath?: string
  t: Translate
  onSelect: (path: string) => void
  pickDirectory?: () => Promise<string | null>
}

export function cx(...parts: string[]): string {
  return parts.join(' ')
}

export async function loadInitialDirectory(listDirectory: ListDirectoryFn, path?: string): Promise<DirectoryListingLike> {
  const listing = await listDirectory(path)
  return listing
}

export function pickerParentTarget(current: DirectoryListingLike): string {
  return current.crumbs.at(-2)?.path ?? current.home
}

export function errorTextOf(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback
}

export function HostFolderPicker(props: HostFolderPickerProps): ReactElement {
  const {listDirectory, initialListing, t} = props
  const [current, setCurrent] = useState<DirectoryListingLike>(initialListing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const goTo = async (target?: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await listDirectory(target)
      setCurrent(next)
    } catch (err: unknown) {
      setError(errorTextOf(err, t('import.browseHost')))
    } finally {
      setBusy(false)
    }
  }

  const runPick = async (pick: () => Promise<string | null>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const chosen = await pick()
      if (chosen !== null) await goTo(chosen)
    } catch (err: unknown) {
      setError(errorTextOf(err, t('import.browseHost')))
    } finally {
      setBusy(false)
    }
  }

  const renderPickButton = (pick: () => Promise<string | null>): ReactElement => (
    <button
      type="button"
      className={cx(base.btn, base.btnOutline, base.btnSm)}
      data-testid="picker-native-pick"
      disabled={busy}
      onClick={() => {
        void runPick(pick)
      }}
    >
      <Icon name="folder" size={14} />
      <span>{t('import.browseHost')}</span>
    </button>
  )

  const visibleEntries = current.entries.filter(entry => !entry.hidden)

  return (
    <div className={css.picker} data-testid="host-folder-picker" data-initial-path={props.initialPath}>
      <div className={css.pickerToolbar}>
        <button
          type="button"
          className={cx(base.btn, base.btnOutline, base.btnSm)}
          data-testid="picker-up"
          disabled={busy}
          title={t('picker.up')}
          onClick={() => {
            void goTo(pickerParentTarget(current))
          }}
        >
          <Icon name="arrowLeft" size={14} />
          <span>{t('picker.up')}</span>
        </button>
        {props.pickDirectory === undefined ? null : renderPickButton(props.pickDirectory)}
      </div>
      <nav className={css.crumbs} aria-label={t('import.hostPathLabel')}>
        {current.crumbs.map(crumb => (
          <button
            key={crumb.path}
            type="button"
            className={css.crumbBtn}
            data-testid="picker-crumb"
            data-path={crumb.path}
            onClick={() => {
              void goTo(crumb.path)
            }}
          >
            {crumb.name}
          </button>
        ))}
      </nav>
      <div className={cx(css.currentPath, base.mono)} data-testid="picker-current-path">
        {current.path}
      </div>
      {error !== null ? (
        <p role="alert" className={css.error} data-testid="picker-error">
          {error}
        </p>
      ) : null}
      {busy ? (
        <p className={css.muted} data-testid="picker-busy">
          {t('common.loading')}
        </p>
      ) : null}
      <div className={css.entryList}>
        {visibleEntries.length === 0 ? (
          <p className={css.empty} data-testid="picker-empty">
            {t('picker.empty')}
          </p>
        ) : (
          visibleEntries.map(entry => (
            <button
              key={entry.path}
              type="button"
              className={css.entryRow}
              data-testid="picker-entry"
              data-path={entry.path}
              onClick={() => {
                void goTo(entry.path)
              }}
            >
              <Icon name="folder" size={15} />
              <span>{entry.name}</span>
            </button>
          ))
        )}
      </div>
      <div className={css.pickerFooter}>
        <button
          type="button"
          className={cx(base.btn, base.btnPrimary, base.btnSm)}
          data-testid="picker-use"
          disabled={busy}
          onClick={() => {
            props.onSelect(current.path)
          }}
        >
          <Icon name="check" size={14} />
          <span>{t('picker.useThisFolder')}</span>
        </button>
      </div>
    </div>
  )
}
