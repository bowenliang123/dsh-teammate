import type {SessionsClientFace} from './services'

type WriteTextFn = (text: string) => Promise<void>
type ExecCommandFn = (command: string) => boolean

interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function getWriteText(): WriteTextFn | null {
  try {
    const nav: unknown = globalThis.navigator
    if (typeof nav !== 'object' || nav === null) return null
    const clip: unknown = (nav as {clipboard?: unknown}).clipboard
    if (typeof clip !== 'object' || clip === null) return null
    const wt: unknown = (clip as {writeText?: unknown}).writeText
    if (typeof wt !== 'function') return null
    return text => (wt as (t: string) => Promise<void>).call(clip, text)
  } catch (err) {
    void err
    return null
  }
}

function getExecCommand(): ExecCommandFn | null {
  try {
    const doc: unknown = globalThis.document
    if (typeof doc !== 'object' || doc === null) return null
    const fn: unknown = (doc as {execCommand?: unknown}).execCommand
    if (typeof fn !== 'function') return null
    return command => Boolean((fn as (cmd: string) => unknown).call(doc, command))
  } catch (err) {
    void err
    return null
  }
}

function fallbackCopy(text: string): boolean {
  const doc = globalThis.document
  const ta = doc.createElement('textarea')
  ta.value = text
  ta.style.position = 'fixed'
  ta.style.opacity = '0'
  doc.body.appendChild(ta)
  try {
    ta.select()
    const exec = getExecCommand()
    return exec === null ? false : exec('copy')
  } catch (err) {
    void err
    return false
  } finally {
    ta.remove()
  }
}

export async function copyText(text: string): Promise<boolean> {
  const writeText = getWriteText()
  if (writeText !== null) {
    try {
      await writeText(text)
      return true
    } catch (err) {
      void err
    }
  }
  return fallbackCopy(text)
}

export function downloadFile(url: string): void {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  link.click()
}

function getStorage(): StorageLike | null {
  try {
    const raw: unknown = globalThis.localStorage
    if (typeof raw !== 'object' || raw === null) return null
    const getItem: unknown = (raw as {getItem?: unknown}).getItem
    const setItem: unknown = (raw as {setItem?: unknown}).setItem
    if (typeof getItem !== 'function' || typeof setItem !== 'function') return null
    return {
      getItem: key => (getItem as (k: string) => string | null).call(raw, key),
      setItem: (key, value) => {
        ;(setItem as (k: string, v: string) => void).call(raw, key, value)
      },
    }
  } catch (err) {
    void err
    return null
  }
}

export function safeReadStorage(key: string): string | null {
  const store = getStorage()
  if (store === null) return null
  try {
    return store.getItem(key)
  } catch (err) {
    void err
    return null
  }
}

export function safeWriteStorage(key: string, value: string): void {
  const store = getStorage()
  if (store === null) return
  try {
    store.setItem(key, value)
  } catch (err) {
    void err
  }
}

export async function sendSessionPrompt(sessions: SessionsClientFace, sessionId: string, text: string): Promise<void> {
  const ref = sessions.retain(sessionId, {source: 'controllerOperation'})
  try {
    await ref.ready
    const r = await ref.binding.session.prompt([{type: 'text', text}], 'queue')
    if (!r.ok) throw new Error(r.error.message)
  } finally {
    ref.release()
  }
}
