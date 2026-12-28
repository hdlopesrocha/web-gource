import { androidBridge, androidShowToast } from './android'

/**
 * File downloads shared by the Web app and the Android WebView shell.
 *
 * WebView cannot save a `blob:` anchor download by itself, so when the native
 * bridge exposes `beginDownload` / `appendDownloadChunk` / `finishDownload` the
 * Blob is streamed in base64 chunks to Android's Downloads collection. Normal
 * browsers keep the regular anchor download path.
 */

const CHUNK_SIZE = 48 * 1024

export function sanitizeDownloadFilename(raw: string): string {
  const cleaned = (raw || 'download.bin')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]+/g, '_')
    .trim()
  const safe = cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'download.bin'
  return safe.length > 140 ? safe.slice(0, 140) : safe
}

export function sanitizeDownloadMime(raw: string | undefined): string {
  const value = (raw || '').trim()
  return /^[A-Za-z0-9.+_-]+\/[A-Za-z0-9.+_-]+$/.test(value) ? value : 'application/octet-stream'
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let offset = 0; offset < bytes.length; offset += step) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + step))
    for (let index = 0; index < slice.length; index += 1) {
      binary += String.fromCharCode(slice[index] ?? 0)
    }
  }
  return btoa(binary)
}

export interface DownloadRequest {
  /** Blob to save; may be empty when only a blob URL is available. */
  blob?: Blob | null
  /** Object URL (used for browser anchor download and as a blob source on Android). */
  url: string
  filename: string
  mimeType: string
}

export function androidDownloadAvailable(): boolean {
  const bridge = androidBridge()
  return Boolean(
    bridge &&
      typeof bridge.beginDownload === 'function' &&
      typeof bridge.appendDownloadChunk === 'function' &&
      typeof bridge.finishDownload === 'function',
  )
}

/** Save a Blob through the Android chunked download bridge. Resolves true on success. */
export async function saveBlobToAndroid(
  blob: Blob,
  filename: string,
  mimeType: string,
): Promise<boolean> {
  const bridge = androidBridge()
  if (!bridge || !androidDownloadAvailable()) return false
  const safeName = sanitizeDownloadFilename(filename)
  const mime = sanitizeDownloadMime(blob.type || mimeType)
  let started = false
  try {
    if (!bridge.beginDownload?.(safeName, mime)) throw new Error('native download could not start')
    started = true
    const bytes = new Uint8Array(await blob.arrayBuffer())
    for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + CHUNK_SIZE))
      if (!bridge.appendDownloadChunk?.(bytesToBase64(chunk))) {
        throw new Error('native download write failed')
      }
    }
    const result = bridge.finishDownload?.()
    if (typeof result === 'string' && result.includes('"ok":false')) {
      throw new Error(result)
    }
    return true
  } catch (error) {
    if (started) {
      try {
        bridge.abortDownload?.()
      } catch {
        /* ignore */
      }
    }
    androidShowToast?.(`Download failed: ${(error as Error).message}`)
    return false
  }
}

function browserAnchorDownload(url: string, filename: string): void {
  if (typeof document === 'undefined') return
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
  }
}

/**
 * Download a recording/export in either platform. On Android the bytes are
 * streamed natively; browsers receive the normal anchor download.
 */
export function downloadBlobOrUrl(request: DownloadRequest): void {
  const filename = sanitizeDownloadFilename(request.filename)
  if (androidDownloadAvailable() && (request.url.startsWith('blob:') || request.url.startsWith('data:'))) {
    void (async () => {
      try {
        let blob = request.blob
        if (!blob || (blob.size === 0 && request.url)) {
          const response = await fetch(request.url)
          if (!response.ok) throw new Error(`could not read generated file (${response.status})`)
          blob = await response.blob()
        }
        if (!blob) throw new Error('no download data')
        const ok = await saveBlobToAndroid(blob, filename, request.mimeType)
        if (!ok) browserAnchorDownload(request.url, filename)
      } catch (error) {
        androidShowToast?.(`Download failed: ${(error as Error).message}`)
      }
    })()
    return
  }
  browserAnchorDownload(request.url, filename)
}
