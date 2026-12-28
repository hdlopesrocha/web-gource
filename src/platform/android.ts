/**
 * Bridge to the bundled Android WebView shell (`android/`).
 *
 * The Android app serves the same built web app from APK assets at
 * https://appassets.androidplatform.net and adds native capabilities through
 * `window.WebGourceAndroid`:
 *   - rotation-vector orientation streaming (used by the existing gyroscope
 *     head-tracking controller outside WebXR);
 *   - camera / microphone runtime permissions for page AR and audio capture;
 *   - Android document picker for MP3 uploads;
 *   - chunked blob downloads saved to the device Downloads collection;
 *   - clipboard read, immersive fullscreen and hardware Back handling.
 *
 * Every helper is a no-op in a normal browser, so the Web and Android builds
 * remain the exact same web application.
 */

export interface WebGourceAndroidBridge {
  getDeviceInfo?(): string
  setOrientationEnabled?(enabled: boolean): void
  setFullscreen?(enabled: boolean): boolean
  isFullscreen?(): boolean
  readClipboard?(): string
  showToast?(message: string): void
  beginDownload?(filename: string, mime: string): boolean
  appendDownloadChunk?(base64: string): boolean
  finishDownload?(): string
  abortDownload?(): void
  haptic?(): void
}

export interface AndroidDeviceInfo {
  platform: 'android'
  model?: string
  manufacturer?: string
  sdkInt?: number
  appVersion?: string
  orientationSensor?: boolean
  camera?: boolean
  microphone?: boolean
  webxr?: boolean
  pageAr?: boolean
  nativeBridge?: string
}

export const ANDROID_RELEASES_URL = 'https://github.com/hdlopesrocha/web-gource/releases'
export const ANDROID_APK_URL =
  (import.meta.env.VITE_ANDROID_APK_URL as string | undefined)?.trim() ||
  `${ANDROID_RELEASES_URL}/latest/download/WebGource-latest.apk`
export const ANDROID_APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0'
export const ANDROID_APK_SIZE = '~0.3 MB'

declare global {
  interface Window {
    WebGourceAndroid?: WebGourceAndroidBridge
    __webGourceNativeOrientation?: (
      x: number,
      y: number,
      z: number,
      w: number,
      screenAngleDegrees?: number,
    ) => void
    __webGourceHandleBack?: () => boolean
  }
}

export function androidBridge(): WebGourceAndroidBridge | null {
  if (typeof window === 'undefined') return null
  const bridge = window.WebGourceAndroid
  return bridge && typeof bridge === 'object' ? bridge : null
}

export function hasAndroidBridge(): boolean {
  return androidBridge() !== null
}

export function isAndroidApp(): boolean {
  return hasAndroidBridge()
}

/** Call a native bridge method safely; returns its result or null when unavailable. */
export function androidCall<K extends keyof WebGourceAndroidBridge>(
  method: K,
  ...args: Parameters<NonNullable<WebGourceAndroidBridge[K]>>
): ReturnType<NonNullable<WebGourceAndroidBridge[K]>> | null {
  const bridge = androidBridge()
  if (!bridge) return null
  const fn = bridge[method] as ((...values: unknown[]) => unknown) | undefined
  if (typeof fn !== 'function') return null
  try {
    return fn.apply(bridge, args) as ReturnType<NonNullable<WebGourceAndroidBridge[K]>>
  } catch {
    return null
  }
}

let cachedDeviceInfo: AndroidDeviceInfo | null = null
export function androidDeviceInfo(): AndroidDeviceInfo | null {
  if (cachedDeviceInfo) return cachedDeviceInfo
  const raw = androidCall('getDeviceInfo')
  if (!raw || typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw) as AndroidDeviceInfo
    if (parsed && typeof parsed === 'object') cachedDeviceInfo = parsed
  } catch {
    // keep null; a later call can retry
  }
  return cachedDeviceInfo
}

export function androidReadClipboard(): string | null {
  const value = androidCall('readClipboard')
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function androidShowToast(message: string): void {
  androidCall('showToast', message)
}

export function androidSetFullscreen(enabled: boolean): boolean | null {
  return androidCall('setFullscreen', enabled)
}

export function androidIsFullscreen(): boolean {
  return androidCall('isFullscreen') === true
}

export function androidHaptic(): void {
  androidCall('haptic')
}

/* -------------------------------------------------------------------------- *
 * Native orientation stream (rotation vector)
 * -------------------------------------------------------------------------- */

export type AndroidOrientationListener = (
  x: number,
  y: number,
  z: number,
  w: number,
  screenAngleDegrees?: number,
) => void

const orientationListeners = new Set<AndroidOrientationListener>()
let callbacksInstalled = false

function installNativeCallbacks(): void {
  if (callbacksInstalled || typeof window === 'undefined') return
  callbacksInstalled = true
  window.__webGourceNativeOrientation = (x, y, z, w, screenAngleDegrees) => {
    const nx = Number(x)
    const ny = Number(y)
    const nz = Number(z)
    const nw = Number(w)
    if (![nx, ny, nz, nw].every(Number.isFinite)) return
    const angle =
      typeof screenAngleDegrees === 'number' && Number.isFinite(screenAngleDegrees)
        ? screenAngleDegrees
        : undefined
    for (const listener of [...orientationListeners]) listener(nx, ny, nz, nw, angle)
  }
}

/**
 * Subscribe to the native Android rotation-vector stream. The native sensor is
 * enabled only while at least one listener is attached, saving battery when
 * head tracking is switched off.
 */
export function subscribeAndroidOrientation(listener: AndroidOrientationListener): () => void {
  if (!hasAndroidBridge()) return () => undefined
  installNativeCallbacks()
  const wasEmpty = orientationListeners.size === 0
  orientationListeners.add(listener)
  if (wasEmpty) androidCall('setOrientationEnabled', true)
  return () => {
    if (!orientationListeners.delete(listener)) return
    if (orientationListeners.size === 0) androidCall('setOrientationEnabled', false)
  }
}

/** Forget cached device info and installed callbacks (tests/diagnostics). */
export function resetAndroidBridgeForTest(): void {
  orientationListeners.clear()
  cachedDeviceInfo = null
  callbacksInstalled = false
  if (typeof window !== 'undefined') {
    window.__webGourceNativeOrientation = undefined
  }
}
