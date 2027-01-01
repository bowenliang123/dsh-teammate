import {useState, type ChangeEvent, type ReactElement} from 'react'
import {HUE_KEYS, LIMITS, type HueKey} from '../../shared/constants'
import type {ImportResult} from '../../shared/types'
import {ApiError, type ImportZipOptions} from '../api'
import {hueVars} from '../avatar'
import {cssMap} from '../cssMap'
import {HUE_PALETTE, normalizeHue} from '../hues'
import type {Translate} from '../i18n'
import {Icon} from '../icons'
import type {DirectoryListingLike, UiWorkspaceClientFace} from '../services'
import {startGuidedCreateFlow, type FlowDeps} from '../sessionFlows'
import type {TeamStore} from '../store'
import {TmModal} from '../uiAtoms'
import {zipFileList, type ZipUploadEntry, type ZipUploadFileLike} from '../zipUpload'
import {cx, errorTextOf, HostFolderPicker, loadInitialDirectory, type ListDirectoryFn} from './HostFolderPicker'
import baseMod from '../styles/base.module.css'
import cssMod from '../styles/createModal.module.css'

const css = cssMap(cssMod)
const base = cssMap(baseMod)

export type CreateTab = 'guide' | 'quick' | 'import'
export type ImportSource = 'zip' | 'folder' | 'host'
export type ConflictPolicy = 'rename' | 'overwrite'

export interface ImportConflictOptions {
  conflictPolicy: ConflictPolicy
  overwriteConfirmed: boolean
  restoreArchive?: boolean
}

export interface ImportHostFolderRequest {
  path: string
  conflictPolicy: ConflictPolicy
  overwriteConfirmed: boolean
}

export interface QuickCreateRequest {
  title: string
  summary: string
  hue?: string
  model?: string
  reasoningEffort?: string
}

export interface QuickCreateResult {
  slug: string
  version: string
}

export interface QuickFormValues {
  title: string
  summary: string
  hue: HueKey
  model: string
  reasoningEffort: string
}

export interface CreateModalApiSlice {
  importZipBytes: (bytes: Uint8Array, opts?: ImportZipOptions) => Promise<ImportResult>
  importFromHostFolder: (req: {path: string; conflictPolicy?: ConflictPolicy; overwriteConfirmed?: boolean}) => Promise<ImportResult>
  createQuick?: (req: QuickCreateRequest) => Promise<QuickCreateResult>
}

export interface CreateModalProps {
  open: boolean
  initialTab: CreateTab
  t: Translate
  closeLabel?: string
  listDirectory?: ListDirectoryFn
  flows: FlowDeps
  store?: TeamStore
  api?: CreateModalApiSlice
  onClose: () => void
  onCreated: (slug: string, sessionId?: string) => void
  onGuideStarted?: (sessionId: string) => void
  onStartGuideSession?: (sessionId: string) => void
  onCreateQuick?: (req: QuickCreateRequest) => Promise<QuickCreateResult>
  onImportZip?: (bytes: Uint8Array, opts: ImportConflictOptions) => Promise<ImportResult>
  onImportHostFolder?: (req: ImportHostFolderRequest) => Promise<ImportResult>
  instanceKey?: number
  maxZipBytes?: number
}

const TABS: ReadonlyArray<{value: CreateTab; labelKey: string}> = [
  {value: 'guide', labelKey: 'create.tabGuide'},
  {value: 'quick', labelKey: 'create.tabQuick'},
  {value: 'import', labelKey: 'create.tabImport'},
]

const SOURCES: ReadonlyArray<{value: ImportSource; labelKey: string}> = [
  {value: 'zip', labelKey: 'import.sourceZip'},
  {value: 'folder', labelKey: 'import.sourceFolder'},
  {value: 'host', labelKey: 'import.sourceHost'},
]

const EFFORT_OPTIONS: ReadonlyArray<string> = ['', 'low', 'medium', 'high']

type ZipImporterFn = (bytes: Uint8Array, opts: ImportConflictOptions) => Promise<ImportResult>
type HostImporterFn = (req: ImportHostFolderRequest) => Promise<ImportResult>
type QuickRunnerFn = (req: QuickCreateRequest) => Promise<QuickCreateResult>

function onTextInput(setter: (value: string) => void): (event: {currentTarget: {value: string}}) => void {
  return event => {
    setter(event.currentTarget.value)
  }
}

function onCheckedInput(setter: (checked: boolean) => void): (event: ChangeEvent<HTMLInputElement>) => void {
  return event => {
    setter(event.currentTarget.checked)
  }
}

export function filesArray(files: ArrayLike<File> | null | undefined): File[] {
  return files === null || files === undefined ? [] : Array.from(files)
}

export function requireSelectedFile(file: File | null, message: string): File {
  if (file === null) throw new Error(message)
  return file
}

export async function readFolderEntries(files: readonly ZipUploadFileLike[]): Promise<ZipUploadEntry[]> {
  const entries: ZipUploadEntry[] = []
  for (const file of files) {
    const data = new Uint8Array(await file.arrayBuffer())
    entries.push({relativePath: file.webkitRelativePath || file.name, data})
  }
  return entries
}

export async function readZipFileBytes(file: ZipUploadFileLike, maxBytes: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new Error('Zip archive exceeds size limit')
  return bytes
}

export function importReady(conflict: ConflictPolicy, confirmed: boolean, hasSource: boolean): boolean {
  return hasSource && (conflict === 'rename' || confirmed)
}

export function canSubmitImport(conflict: ConflictPolicy, confirmed: boolean, hasSource: boolean): boolean {
  return importReady(conflict, confirmed, hasSource)
}

export function isConflictError(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  if (err instanceof ApiError && err.code === 'tm/conflict-path') return true
  return err.message.toLowerCase().includes('conflict')
}

export function resolveListDirectory(propList?: ListDirectoryFn, uiWorkspace?: UiWorkspaceClientFace): ListDirectoryFn | undefined {
  if (propList !== undefined) return propList
  if (uiWorkspace !== undefined) return path => uiWorkspace.listDirectory(path)
  return undefined
}

export function resolveNativePicker(uiWorkspace?: UiWorkspaceClientFace): (() => Promise<string | null>) | undefined {
  if (uiWorkspace === undefined) return undefined
  return () => (uiWorkspace.pickDirectory === undefined ? Promise.resolve(null) : uiWorkspace.pickDirectory())
}

export function buildQuickRequest(values: QuickFormValues): QuickCreateRequest {
  const title = values.title.trim()
  const summary = values.summary.trim()
  const model = values.model.trim()
  const effort = values.reasoningEffort.trim()
  return {title, summary: summary === '' ? title : summary, hue: values.hue, ...(model !== '' ? {model} : {}), ...(effort !== '' ? {reasoningEffort: effort} : {})}
}

export function resolveQuickCreator(props: {onCreateQuick?: QuickRunnerFn; store?: TeamStore; api?: CreateModalApiSlice}): QuickRunnerFn | null {
  if (props.onCreateQuick !== undefined) return props.onCreateQuick
  const store = props.store
  if (store !== undefined) return req => store.createQuickMember(req)
  const createQuick = props.api?.createQuick
  if (createQuick !== undefined) return req => createQuick(req)
  return null
}

export function resolveZipImporter(props: {onImportZip?: ZipImporterFn; api?: CreateModalApiSlice}): ZipImporterFn | null {
  if (props.onImportZip !== undefined) return props.onImportZip
  const api = props.api
  if (api !== undefined) return (bytes, opts) => api.importZipBytes(bytes, opts)
  return null
}

export function resolveHostImporter(props: {onImportHostFolder?: HostImporterFn; api?: CreateModalApiSlice}): HostImporterFn | null {
  if (props.onImportHostFolder !== undefined) return props.onImportHostFolder
  const api = props.api
  if (api !== undefined) return req => api.importFromHostFolder(req)
  return null
}

interface PickerSession {
  listing: DirectoryListingLike
  loader: ListDirectoryFn
}
function CreateModalBody(props: CreateModalProps): ReactElement {
  const {t, flows} = props
  const uiWorkspace = flows.uiWorkspace
  const listDir = resolveListDirectory(props.listDirectory, uiWorkspace)
  const [tab, setTab] = useState<CreateTab>(props.initialTab)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [guideTitle, setGuideTitle] = useState('')
  const [quickTitle, setQuickTitle] = useState('')
  const [quickSummary, setQuickSummary] = useState('')
  const [hue, setHue] = useState<HueKey>('mist')
  const [model, setModel] = useState('')
  const [effort, setEffort] = useState('')
  const [source, setSource] = useState<ImportSource>('zip')
  const [zipFile, setZipFile] = useState<File | null>(null)
  const [folderFiles, setFolderFiles] = useState<File[]>([])
  const [hostPath, setHostPath] = useState('')
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>('rename')
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false)
  const [restoreArchive, setRestoreArchive] = useState(true)
  const [conflictPrompt, setConflictPrompt] = useState(false)
  const [pickerSession, setPickerSession] = useState<PickerSession | null>(null)

  const resetFeedback = (): void => {
    setError(null)
    setConflictPrompt(false)
  }

  const runGuide = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const trimmed = guideTitle.trim()
    const title = trimmed === '' ? t('action.guidedCreate') : trimmed
    try {
      const sessionId = await startGuidedCreateFlow(flows, title)
      if (props.onGuideStarted !== undefined) {
        props.onGuideStarted(sessionId)
      } else if (props.onStartGuideSession !== undefined) {
        props.onStartGuideSession(sessionId)
      } else if (uiWorkspace !== undefined) {
        uiWorkspace.openSession(sessionId)
      }
      props.onClose()
    } catch (err: unknown) {
      setError(errorTextOf(err, t('create.guideStart')))
    } finally {
      setBusy(false)
    }
  }

  const runQuick = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const runner = resolveQuickCreator(props)
      if (runner === null) throw new Error(t('create.submitQuick'))
      const req = buildQuickRequest({title: quickTitle, summary: quickSummary, hue, model, reasoningEffort: effort})
      const res = await runner(req)
      props.onCreated(res.slug)
      props.onClose()
    } catch (err: unknown) {
      setError(errorTextOf(err, t('create.submitQuick')))
    } finally {
      setBusy(false)
    }
  }
  const runImport = async (targetSource: ImportSource, policy: ConflictPolicy, confirmed: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    setConflictPrompt(false)
    try {
      let result: ImportResult
      if (targetSource === 'host') {
        const hostImporter = resolveHostImporter(props)
        if (hostImporter === null) throw new Error(t('import.submit'))
        result = await hostImporter({path: hostPath.trim(), conflictPolicy: policy, overwriteConfirmed: confirmed})
      } else {
        const zipImporter = resolveZipImporter(props)
        if (zipImporter === null) throw new Error(t('import.submit'))
        const maxBytes = props.maxZipBytes ?? LIMITS.maxZipBytes
        const zipBytes = targetSource === 'zip' ? await readZipFileBytes(requireSelectedFile(zipFile, t('import.selectZip')), maxBytes) : zipFileList(await readFolderEntries(folderFiles), maxBytes)
        const opts: ImportConflictOptions = targetSource === 'zip' ? {conflictPolicy: policy, overwriteConfirmed: confirmed, restoreArchive} : {conflictPolicy: policy, overwriteConfirmed: confirmed}
        result = await zipImporter(zipBytes, opts)
      }
      if (result.slug === '') {
        setError(t('import.submit'))
        return
      }
      props.onCreated(result.slug)
      props.onClose()
    } catch (err: unknown) {
      setConflictPrompt(isConflictError(err))
      setError(errorTextOf(err, t('import.submit')))
    } finally {
      setBusy(false)
    }
  }

  const toggleBrowse = async (loader: ListDirectoryFn): Promise<void> => {
    if (pickerSession !== null) {
      setPickerSession(null)
      return
    }
    setError(null)
    try {
      const trimmed = hostPath.trim()
      const initialPath = trimmed === '' ? undefined : trimmed
      const listing = await loadInitialDirectory(loader, initialPath)
      setPickerSession({listing, loader})
    } catch (err: unknown) {
      setError(errorTextOf(err, t('import.browseHost')))
    }
  }

  const selectConflict = (policy: ConflictPolicy): void => {
    setConflictPolicy(policy)
    setOverwriteConfirmed(false)
  }

  const onZipChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const files = filesArray(event.currentTarget.files)
    setZipFile(files.at(0) ?? null)
    setSource('zip')
    resetFeedback()
  }

  const onFolderChange = (event: ChangeEvent<HTMLInputElement>): void => {
    setFolderFiles(filesArray(event.currentTarget.files))
    setSource('folder')
    resetFeedback()
  }

  const sourceReady = source === 'zip' ? zipFile !== null : source === 'folder' ? folderFiles.length > 0 : hostPath.trim() !== ''
  const submitDisabled = !importReady(conflictPolicy, overwriteConfirmed, sourceReady) || busy

  const renderBrowse = (loader: ListDirectoryFn): ReactElement => (
    <button
      type="button"
      className={cx(base.btn, base.btnOutline, base.btnSm)}
      data-testid="import-browse"
      disabled={busy}
      onClick={() => {
        void toggleBrowse(loader)
      }}
    >
      <Icon name="folder" size={14} />
      <span>{t('import.browseHost')}</span>
    </button>
  )

  return (
    <div className={css.body}>
      <div className={css.tabs} role="tablist" data-testid="create-tabs">
        {TABS.map(item => {
          const active = tab === item.value
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={['tab-', item.value].join('')}
              className={active ? cx(css.tab, css.tabActive) : css.tab}
              onClick={() => {
                setTab(item.value)
              }}
            >
              {t(item.labelKey)}
            </button>
          )
        })}
      </div>
      {tab === 'guide' ? (
        <div className={css.panel} data-testid="panel-guide">
          <p className={css.desc}>{t('create.guideDesc')}</p>
          <label className={css.field}>
            <span className={css.label}>{t('create.titleLabel')}</span>
            <input className={css.input} data-testid="guide-title" placeholder={t('create.titlePlaceholder')} value={guideTitle} onInput={onTextInput(setGuideTitle)} />
          </label>
          <div className={css.actions}>
            <button
              type="button"
              className={cx(base.btn, base.btnPrimary, base.btnMd)}
              data-testid="guide-start"
              disabled={busy}
              onClick={() => {
                void runGuide()
              }}
            >
              <Icon name="sparkles" size={14} />
              <span>{t('create.guideStart')}</span>
            </button>
          </div>
        </div>
      ) : null}
      {tab === 'quick' ? (
        <div className={css.panel} data-testid="panel-quick">
          <label className={css.field}>
            <span className={css.label}>{t('create.titleLabel')}</span>
            <input className={css.input} data-testid="quick-title" placeholder={t('create.titlePlaceholder')} value={quickTitle} onInput={onTextInput(setQuickTitle)} />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t('create.summaryLabel')}</span>
            <input className={css.input} data-testid="quick-summary" placeholder={t('create.summaryPlaceholder')} value={quickSummary} onInput={onTextInput(setQuickSummary)} />
          </label>
          <div className={css.field}>
            <span className={css.label}>{t('create.hueLabel')}</span>
            <div className={css.hueRow}>
              <div className={css.swatches}>
                {HUE_KEYS.map(key => {
                  const active = hue === key
                  return (
                    <button
                      key={key}
                      type="button"
                      style={hueVars(key)}
                      data-testid={['hue-swatch-', key].join('')}
                      aria-label={t(HUE_PALETTE[key].labelKey)}
                      aria-pressed={active}
                      title={t(HUE_PALETTE[key].labelKey)}
                      className={active ? cx(css.swatch, css.swatchActive) : css.swatch}
                      onClick={() => {
                        setHue(key)
                      }}
                    >
                      <span className={css.swatchDot} />
                    </button>
                  )
                })}
              </div>
              <select
                className={css.select}
                data-testid="quick-hue"
                aria-label={t('create.hueLabel')}
                value={hue}
                onChange={e => {
                  setHue(normalizeHue(e.currentTarget.value))
                }}
              >
                {HUE_KEYS.map(key => (
                  <option key={key} value={key}>
                    {t(HUE_PALETTE[key].labelKey)}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <label className={css.field}>
            <span className={css.label}>{t('detail.modelPref')}</span>
            <input className={css.input} data-testid="quick-model" value={model} onInput={onTextInput(setModel)} />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t('detail.reasoningEffort')}</span>
            <select className={css.select} data-testid="quick-effort" value={effort} onChange={onTextInput(setEffort)}>
              {EFFORT_OPTIONS.map(opt => (
                <option key={opt} value={opt}>
                  {opt === '' ? t('common.none') : opt}
                </option>
              ))}
            </select>
          </label>
          <div className={css.actions}>
            <button
              type="button"
              className={cx(base.btn, base.btnPrimary, base.btnMd)}
              data-testid="quick-submit"
              disabled={busy || quickTitle.trim() === ''}
              onClick={() => {
                void runQuick()
              }}
            >
              <Icon name="plus" size={14} />
              <span>{t('create.submitQuick')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {tab === 'import' ? (
        <div className={css.panel} data-testid="panel-import">
          <div className={css.sourceGroup} role="radiogroup" aria-label={t('import.sourceLabel')}>
            {SOURCES.map(item => {
              const active = source === item.value
              return (
                <button
                  key={item.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={['source-', item.value].join('')}
                  className={active ? cx(css.sourceBtn, css.sourceBtnActive) : css.sourceBtn}
                  onClick={() => {
                    setSource(item.value)
                    resetFeedback()
                  }}
                >
                  {t(item.labelKey)}
                </button>
              )
            })}
          </div>
          {source === 'zip' ? (
            <div className={css.field}>
              <label className={css.field}>
                <span className={css.label}>{t('import.selectZip')}</span>
                <input type="file" accept=".zip,application/zip" className={css.input} data-testid="zip-input" onChange={onZipChange} />
              </label>
              {zipFile !== null ? (
                <p className={css.fileMeta} data-testid="zip-selected">
                  {zipFile.name}
                </p>
              ) : null}
            </div>
          ) : null}
          {source === 'folder' ? (
            <div className={css.field} data-testid="folder-source-panel">
              <label className={css.field}>
                <span className={css.label}>{t('import.selectFolder')}</span>
                <input type="file" className={css.input} data-testid="folder-input" onChange={onFolderChange} {...{webkitdirectory: ''}} />
              </label>
              <p className={css.fileMeta} data-testid="folder-count">
                {folderFiles.length}
              </p>
            </div>
          ) : null}
          {source === 'host' ? (
            <div className={css.field}>
              <label className={css.field}>
                <span className={css.label}>{t('import.hostPathLabel')}</span>
                <input className={css.input} data-testid="host-path" placeholder={t('import.hostPathLabel')} value={hostPath} onInput={onTextInput(setHostPath)} />
              </label>
              {listDir !== undefined ? (
                renderBrowse(listDir)
              ) : (
                <p className={css.muted} data-testid="host-manual-only">
                  {t('notice.noWorkspace')}
                </p>
              )}
              {pickerSession !== null ? (
                <div className={css.pickerBox} data-testid="embedded-picker">
                  <HostFolderPicker
                    key={pickerSession.listing.path}
                    listDirectory={pickerSession.loader}
                    initialListing={pickerSession.listing}
                    initialPath={pickerSession.listing.path}
                    t={t}
                    onSelect={path => {
                      setHostPath(path)
                      setPickerSession(null)
                    }}
                    pickDirectory={resolveNativePicker(uiWorkspace)}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          <div className={css.field}>
            <span className={css.label}>{t('import.conflictLabel')}</span>
            <div className={css.radioRow}>
              <label className={css.radioLabel}>
                <input
                  type="radio"
                  name="tm-conflict-policy"
                  data-testid="conflict-rename"
                  checked={conflictPolicy === 'rename'}
                  onChange={() => {
                    selectConflict('rename')
                  }}
                />
                {t('import.conflictRename')}
              </label>
              <label className={css.radioLabel}>
                <input
                  type="radio"
                  name="tm-conflict-policy"
                  data-testid="conflict-overwrite"
                  checked={conflictPolicy === 'overwrite'}
                  onChange={() => {
                    selectConflict('overwrite')
                  }}
                />
                {t('import.conflictOverwrite')}
              </label>
            </div>
          </div>
          {conflictPolicy === 'overwrite' ? (
            <div className={css.field} data-testid="overwrite-box">
              <p className={css.warning} data-testid="overwrite-warning">
                {t('import.overwriteWarning')}
              </p>
              <label className={css.checkRow}>
                <input type="checkbox" data-testid="overwrite-check" checked={overwriteConfirmed} onChange={onCheckedInput(setOverwriteConfirmed)} />
                <span>{t('import.overwriteConfirm')}</span>
              </label>
            </div>
          ) : null}
          <label className={css.checkRow}>
            <input type="checkbox" data-testid="restore-archive" checked={restoreArchive} onChange={onCheckedInput(setRestoreArchive)} />
            <span>{t('import.restoreArchive')}</span>
          </label>
          {conflictPrompt ? (
            <div className={css.conflictBox} data-testid="import-conflict">
              <div className={css.conflictActions}>
                <button
                  type="button"
                  className={cx(base.btn, base.btnOutline, base.btnSm)}
                  data-testid="import-rename-retry"
                  disabled={busy}
                  onClick={() => {
                    setConflictPolicy('rename')
                    setOverwriteConfirmed(false)
                    void runImport(source, 'rename', false)
                  }}
                >
                  {t('import.conflictRename')}
                </button>
                <button
                  type="button"
                  className={cx(base.btn, base.btnPrimary, base.btnSm)}
                  data-testid="import-overwrite-retry"
                  disabled={busy}
                  onClick={() => {
                    setConflictPolicy('overwrite')
                    setOverwriteConfirmed(true)
                    void runImport(source, 'overwrite', true)
                  }}
                >
                  {t('import.conflictOverwrite')}
                </button>
              </div>
            </div>
          ) : null}
          <div className={css.actions}>
            <button
              type="button"
              className={cx(base.btn, base.btnPrimary, base.btnMd)}
              data-testid="import-submit"
              disabled={submitDisabled}
              onClick={() => {
                void runImport(source, conflictPolicy, overwriteConfirmed)
              }}
            >
              <Icon name="upload" size={14} />
              <span>{t('import.submit')}</span>
            </button>
          </div>
        </div>
      ) : null}
      {error !== null ? (
        <p role="alert" className={css.error} data-testid="modal-error">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function CreateModal(props: CreateModalProps): ReactElement {
  const keyValue = ['create-', props.initialTab, ':', String(props.instanceKey ?? 0)].join('')
  return (
    <TmModal open={props.open} onClose={props.onClose} title={props.t('create.title')} closeLabel={props.closeLabel ?? props.t('common.close')} wide>
      {props.open ? <CreateModalBody key={keyValue} {...props} /> : null}
    </TmModal>
  )
}
