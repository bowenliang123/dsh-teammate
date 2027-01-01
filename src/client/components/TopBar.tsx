import {useCallback, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactElement, type RefObject} from 'react'
import {LIMITS} from '../../shared/constants'
import {cssMap} from '../cssMap'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import {Popover, type PortalComp} from '../popover'
import type {MainView} from '../selection'
import type {FlowDeps} from '../sessionFlows'
import type {StoreSnapshot, TeamStore} from '../store'
import {readFileListToZip, type ZipUploadFileLike} from '../zipUpload'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/topbar.module.css'

const css = cssMap(cssMod)
const base = cssMap(baseMod)

export type CreateTab = 'guide' | 'quick' | 'import'

export interface TopBarProps {
  store: TeamStore
  t: Translate
  portal: PortalComp
  flows: FlowDeps
  narrow: boolean
  onOpenCreate: (tab: CreateTab) => void
  onStartGuide: () => void
  onImportZip: (bytes: Uint8Array) => Promise<void>
  maxZipBytes?: number
}

export function topbarCrumbKey(view: MainView): string {
  switch (view) {
    case 'home':
      return 'nav.home'
    case 'drafts':
      return 'nav.drafts'
    case 'board':
      return 'nav.board'
    case 'member':
      return 'nav.teammates'
    case 'memberSessions':
      return 'member.sessions'
    case 'session':
      return 'nav.sessions'
  }
}

function memberLabel(snap: StoreSnapshot, slug: string): string | null {
  const tm = snap.overview?.teammates.find(item => item.slug === slug)
  if (tm !== undefined && tm.title !== '') return tm.title
  return slug !== '' ? slug : null
}

export function topbarDetailText(snap: StoreSnapshot, t: Translate): string | null {
  const sel = snap.selection
  switch (sel.view) {
    case 'home':
    case 'board':
      return null
    case 'drafts':
      return sel.draftsFocusId
    case 'member':
      return memberLabel(snap, sel.memberId) ?? t('nav.teammates')
    case 'memberSessions':
      return memberLabel(snap, sel.memberId) ?? t('member.sessions')
    case 'session': {
      const binding = snap.sessionBindings.find(b => b.sessionId === sel.sessionId)
      if (binding !== undefined && binding.title !== '') return binding.title
      return sel.sessionId !== '' ? sel.sessionId : t('nav.sessions')
    }
  }
}

export async function loadUploadZipBytes(files: readonly ZipUploadFileLike[], mode: 'zip' | 'folder', maxBytes: number): Promise<Uint8Array> {
  if (mode === 'folder') return readFileListToZip(files, maxBytes)
  const first = files.at(0)
  if (first === undefined) throw new Error('No files selected')
  const bytes = new Uint8Array(await first.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new Error('Zip archive too large')
  return bytes
}

export function TopBar(props: TopBarProps): ReactElement {
  const {store, t} = props
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [menuOpen, setMenuOpen] = useState(false)
  const chevronRef = useRef<HTMLButtonElement | null>(null)
  const zipRef = useRef<HTMLInputElement | null>(null)
  const folderRef = useRef<HTMLInputElement | null>(null)
  const closeMenu = useCallback((): void => {
    setMenuOpen(false)
  }, [])
  const maxZipBytes = props.maxZipBytes ?? LIMITS.maxZipBytes
  const handleUpload = async (input: HTMLInputElement, mode: 'zip' | 'folder'): Promise<void> => {
    const rawFiles = input.files
    const files: ZipUploadFileLike[] = rawFiles === null ? [] : Array.from(rawFiles)
    try {
      const bytes = await loadUploadZipBytes(files, mode, maxZipBytes)
      await props.onImportZip(bytes)
    } catch (err) {
      store.pushNotice(err instanceof Error ? err.message : t('import.submit'))
    } finally {
      input.value = ''
    }
  }
  const onZipChange = (event: ChangeEvent<HTMLInputElement>): void => {
    void handleUpload(event.currentTarget, 'zip')
  }
  const onFolderChange = (event: ChangeEvent<HTMLInputElement>): void => {
    void handleUpload(event.currentTarget, 'folder')
  }
  const triggerFileInput = (ref: RefObject<HTMLInputElement | null>): void => {
    setMenuOpen(false)
    ref.current?.click()
  }
  const runCreateTab = (tab: CreateTab): void => {
    setMenuOpen(false)
    props.onOpenCreate(tab)
  }
  const runGuidedChat = (): void => {
    setMenuOpen(false)
    props.onStartGuide()
  }
  const showBack = props.narrow && snap.selection.mobileDetail
  const backClass = showBack ? `${base.iconBtn} ${css.backBtn}` : `${base.iconBtn} ${css.backBtn} ${css.mobileBackHidden}`
  const detail = topbarDetailText(snap, t)
  const draftCount = snap.overview?.stats.draftBatchCount ?? 0
  return (
    <header className={css.topbar}>
      <div className={css.left}>
        <button
          type="button"
          className={backClass}
          data-testid="topbar-back"
          aria-label={t('common.back')}
          title={t('common.back')}
          onClick={() => {
            store.dispatchSelection({type: 'backMobile'})
          }}
        >
          <Icon name="arrowLeft" size={16} />
        </button>
        <button
          type="button"
          className={css.brandBtn}
          data-testid="topbar-brand"
          onClick={() => {
            store.dispatchSelection({type: 'navFeature', view: 'home'})
          }}
        >
          <span className={css.brandMark}>
            <Icon name="sparkles" size={15} />
          </span>
          <span className={css.brandName}>{t('title')}</span>
        </button>
        <nav className={css.crumbs} aria-label={t('title')}>
          <Icon name="chevronRight" size={12} className={css.crumbSep} />
          <span className={css.crumbSection}>{t(topbarCrumbKey(snap.selection.view))}</span>
          {detail !== null ? (
            <>
              <Icon name="chevronRight" size={12} className={css.crumbSep} />
              <span className={css.crumbDetail}>{detail}</span>
            </>
          ) : null}
        </nav>
      </div>
      <div className={css.actions}>
        <input ref={zipRef} type="file" accept=".zip,application/zip" className={css.hiddenInput} tabIndex={-1} aria-hidden="true" data-testid="zip-input" onChange={onZipChange} />
        <input ref={folderRef} type="file" className={css.hiddenInput} tabIndex={-1} aria-hidden="true" data-testid="folder-input" onChange={onFolderChange} {...{webkitdirectory: ''}} />
        <button
          type="button"
          className={`${base.iconBtn} ${css.iconAction}`}
          data-testid="topbar-inbox"
          aria-label={t('nav.drafts')}
          title={t('nav.drafts')}
          onClick={() => {
            store.dispatchSelection({type: 'navFeature', view: 'drafts'})
          }}
        >
          <Icon name="layers" size={16} />
          {draftCount > 0 ? <span className={css.badgeDot}>{draftCount}</span> : null}
        </button>
        <button
          type="button"
          className={base.iconBtn}
          data-testid="topbar-board"
          aria-label={t('nav.board')}
          title={t('nav.board')}
          onClick={() => {
            store.dispatchSelection({type: 'navFeature', view: 'board'})
          }}
        >
          <Icon name="grid" size={16} />
        </button>
        <button
          type="button"
          className={base.iconBtn}
          data-testid="topbar-refresh"
          aria-label={t('common.refresh')}
          title={t('common.refresh')}
          onClick={() => {
            void store.refreshOverview()
          }}
        >
          <Icon name="refresh" size={15} />
        </button>
        <div className={css.splitGroup}>
          <button
            type="button"
            className={`${base.btn} ${base.btnPrimary} ${base.btnSm} ${css.createMain}`}
            data-testid="create-main"
            onClick={() => {
              props.onOpenCreate('quick')
            }}
          >
            <Icon name="plus" size={14} />
            <span>{t('action.newTeammate')}</span>
          </button>
          <button
            ref={chevronRef}
            type="button"
            className={css.createChevron}
            data-testid="create-chevron"
            aria-label={t('action.more')}
            aria-expanded={menuOpen}
            onClick={() => {
              setMenuOpen(prev => !prev)
            }}
          >
            <Icon name="chevronDown" size={14} />
          </button>
        </div>
        <Popover open={menuOpen} onClose={closeMenu} anchorRef={chevronRef} portal={props.portal} align="end" ariaLabel={t('create.title')} className={css.menu}>
          <div className={css.menuLabel}>{t('create.title')}</div>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-testid="menu-quick"
            onClick={() => {
              runCreateTab('quick')
            }}
          >
            <span className={css.menuItemIcon}>
              <Icon name="sparkles" size={14} />
            </span>
            <span>{t('action.quickCreate')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-testid="menu-guide"
            onClick={() => {
              runCreateTab('guide')
            }}
          >
            <span className={css.menuItemIcon}>
              <Icon name="edit" size={14} />
            </span>
            <span>{t('create.tabGuide')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem} data-testid="menu-guided" onClick={runGuidedChat}>
            <span className={css.menuItemIcon}>
              <Icon name="chat" size={14} />
            </span>
            <span>{t('action.guidedCreate')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-testid="menu-import-tab"
            onClick={() => {
              runCreateTab('import')
            }}
          >
            <span className={css.menuItemIcon}>
              <Icon name="folder" size={14} />
            </span>
            <span>{t('create.tabImport')}</span>
          </button>
          <div className={css.menuSep} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-testid="menu-import-zip"
            onClick={() => {
              triggerFileInput(zipRef)
            }}
          >
            <span className={css.menuItemIcon}>
              <Icon name="upload" size={14} />
            </span>
            <span>{t('action.importZip')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            data-testid="menu-import-folder"
            onClick={() => {
              triggerFileInput(folderRef)
            }}
          >
            <span className={css.menuItemIcon}>
              <Icon name="upload" size={14} />
            </span>
            <span>{t('action.importLocalFolder')}</span>
          </button>
        </Popover>
      </div>
    </header>
  )
}
