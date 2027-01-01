import {zipSync} from 'fflate'

export interface ZipUploadEntry {
  relativePath: string
  data: Uint8Array
}

export interface ZipUploadFileLike {
  name: string
  webkitRelativePath?: string
  arrayBuffer(): Promise<ArrayBuffer>
}

const UNSAFE_PATH_ERROR = 'Unsafe file path'
const TOO_LARGE_ERROR = 'Folder too large to import (limit exceeded)'

function normalizeRelativePath(raw: string): string {
  const normalized = raw.replace(/\\/g, '/')
  if (normalized === '' || normalized.startsWith('/') || normalized.includes('\u0000') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(UNSAFE_PATH_ERROR)
  }
  const segments = normalized.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..' || segment === '__proto__') throw new Error(UNSAFE_PATH_ERROR)
  }
  return normalized
}

export function zipFileList(entries: readonly ZipUploadEntry[], maxBytes: number): Uint8Array {
  if (entries.length === 0) throw new Error('No files selected')
  const files = new Map<string, Uint8Array>()
  let totalBytes = 0
  for (const entry of entries) {
    const path = normalizeRelativePath(entry.relativePath)
    if (files.has(path)) throw new Error('Duplicate file path')
    totalBytes += entry.data.byteLength
    if (totalBytes > maxBytes) throw new Error(TOO_LARGE_ERROR)
    files.set(path, entry.data)
  }
  const zipped = zipSync(Object.fromEntries(files))
  if (zipped.byteLength > maxBytes) throw new Error(TOO_LARGE_ERROR)
  return zipped
}

export async function readFileListToZip(files: readonly ZipUploadFileLike[], maxBytes: number): Promise<Uint8Array> {
  const entries: ZipUploadEntry[] = []
  for (const file of files) {
    const data = new Uint8Array(await file.arrayBuffer())
    entries.push({relativePath: file.webkitRelativePath || file.name, data})
  }
  return zipFileList(entries, maxBytes)
}
