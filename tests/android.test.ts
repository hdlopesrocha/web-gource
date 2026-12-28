// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import * as THREE from 'three'
import {
  androidBridge,
  androidCall,
  androidDeviceInfo,
  androidIsFullscreen,
  androidReadClipboard,
  androidSetFullscreen,
  androidShowToast,
  hasAndroidBridge,
  hasNativeArBridge,
  isAndroidApp,
  isNativeArSupported,
  startNativeArBridge,
  stopNativeArBridge,
  subscribeNativeArEvents,
  subscribeNativeArPose,
  resetAndroidBridgeForTest,
  subscribeAndroidOrientation,
} from '../src/platform/android'
import {
  bytesToBase64,
  downloadBlobOrUrl,
  sanitizeDownloadFilename,
  sanitizeDownloadMime,
  saveBlobToAndroid,
} from '../src/platform/downloads'
import {
  DeviceOrientationController,
  cameraQuaternionFromOrientation,
} from '../src/render/orientation'
import { controller } from '../src/engine/controller'
import { handleAndroidBack } from '../src/platform/handleBack'
import { store, resetRunState } from '../src/state/store'

const originalBridge = Object.getOwnPropertyDescriptor(window, 'WebGourceAndroid')

function installBridge(overrides: Record<string, unknown> = {}) {
  const bridge = {
    getDeviceInfo: vi.fn(() =>
      JSON.stringify({
        platform: 'android',
        model: 'Pixel Test',
        sdkInt: 35,
        appVersion: '1.0.0',
        orientationSensor: true,
        camera: true,
        microphone: true,
        webxr: false,
        pageAr: true,
        nativeBridge: 'WebGourceAndroid',
      }),
    ),
    setOrientationEnabled: vi.fn(),
    setFullscreen: vi.fn((enabled: boolean) => enabled),
    isFullscreen: vi.fn(() => true),
    readClipboard: vi.fn(() => 'ghp_fromAndroid'),
    showToast: vi.fn(),
    beginDownload: vi.fn(() => true),
    appendDownloadChunk: vi.fn(() => true),
    finishDownload: vi.fn(() => '{"ok":true,"name":"clip.webm"}'),
    abortDownload: vi.fn(),
    haptic: vi.fn(),
    ...overrides,
  }
  Object.defineProperty(window, 'WebGourceAndroid', { value: bridge, configurable: true })
  return bridge
}

function fakeBlob(bytes: number[], type = 'video/webm'): Blob {
  return {
    size: bytes.length,
    type,
    arrayBuffer: async () => new Uint8Array(bytes).buffer,
  } as unknown as Blob
}

beforeEach(() => {
  resetAndroidBridgeForTest()
  delete (window as unknown as { WebGourceAndroid?: unknown }).WebGourceAndroid
})

afterEach(() => {
  resetAndroidBridgeForTest()
  if (originalBridge) Object.defineProperty(window, 'WebGourceAndroid', originalBridge)
  else delete (window as unknown as { WebGourceAndroid?: unknown }).WebGourceAndroid
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Android platform bridge', () => {
  it('detects the native shell and parses cached device info', () => {
    expect(hasAndroidBridge()).toBe(false)
    expect(isAndroidApp()).toBe(false)
    expect(androidBridge()).toBeNull()
    expect(androidCall('isFullscreen')).toBeNull()
    expect(androidDeviceInfo()).toBeNull()

    const bridge = installBridge()
    expect(hasAndroidBridge()).toBe(true)
    expect(isAndroidApp()).toBe(true)
    const info = androidDeviceInfo()
    expect(info?.platform).toBe('android')
    expect(info?.model).toBe('Pixel Test')
    expect(info?.webxr).toBe(false)
    expect(info?.pageAr).toBe(true)
    expect(info?.nativeBridge).toBe('WebGourceAndroid')
    androidDeviceInfo()
    expect(bridge.getDeviceInfo).toHaveBeenCalledTimes(1)

    bridge.readClipboard.mockReturnValue('token-value')
    expect(androidReadClipboard()).toBe('token-value')
  })

  it('forwards fullscreen, toast and clipboard calls safely', () => {
    const bridge = installBridge()
    expect(androidIsFullscreen()).toBe(true)
    expect(androidSetFullscreen(false)).toBe(false)
    expect(bridge.setFullscreen).toHaveBeenCalledWith(false)
    androidShowToast('hello')
    expect(bridge.showToast).toHaveBeenCalledWith('hello')

    // A throwing bridge method must not crash the web app.
    bridge.readClipboard.mockImplementation(() => {
      throw new Error('denied')
    })
    expect(androidReadClipboard()).toBeNull()

    bridge.getDeviceInfo.mockReturnValue('not json')
    resetAndroidBridgeForTest()
    Object.defineProperty(window, 'WebGourceAndroid', { value: bridge, configurable: true })
    expect(androidDeviceInfo()).toBeNull()
  })

  it('forwards native Android ARCore fallback events, poses and controls', () => {
    const startNativeAr = vi.fn(() => 'starting')
    const stopNativeAr = vi.fn()
    installBridge({
      isNativeArSupported: vi.fn(() => true),
      startNativeAr,
      stopNativeAr,
    })
    const events: string[] = []
    const poses: Array<{ floorY: number; tracking: string }> = []
    const offEvents = subscribeNativeArEvents((event) => events.push(event.state))
    const offPoses = subscribeNativeArPose((pose) => poses.push({ floorY: pose.floorY, tracking: pose.tracking }))

    expect(hasNativeArBridge()).toBe(true)
    expect(isNativeArSupported()).toBe(true)
    expect(startNativeArBridge()).toBe('starting')
    expect(startNativeAr).toHaveBeenCalledTimes(1)
    window.__webGourceNativeArEvent?.('started', '')
    expect(events).toEqual(['started'])

    const viewMatrix = Array.from({ length: 16 }, (_, index) => index)
    const projectionMatrix = Array.from({ length: 16 }, (_, index) => index * 2)
    window.__webGourceNativeArPose?.(viewMatrix, projectionMatrix, -1.5, 'TRACKING')
    expect(poses).toEqual([{ floorY: -1.5, tracking: 'TRACKING' }])
    // Malformed matrix samples are ignored.
    window.__webGourceNativeArPose?.([1, 2, 3], projectionMatrix, -1.5, 'TRACKING')
    expect(poses).toHaveLength(1)

    stopNativeArBridge()
    expect(stopNativeAr).toHaveBeenCalledTimes(1)
    offEvents()
    offPoses()
    window.__webGourceNativeArEvent?.('stopped', '')
    expect(events).toEqual(['started'])
  })

  it('streams native rotation-vector orientation only while subscribed', () => {
    const bridge = installBridge()
    const first = vi.fn()
    const second = vi.fn()
    const offFirst = subscribeAndroidOrientation(first)
    const offSecond = subscribeAndroidOrientation(second)
    expect(bridge.setOrientationEnabled).toHaveBeenCalledTimes(1)
    expect(bridge.setOrientationEnabled).toHaveBeenLastCalledWith(true)

    window.__webGourceNativeOrientation?.(0.1, 0.2, 0.3, 0.9, 90)
    expect(first).toHaveBeenCalledWith(0.1, 0.2, 0.3, 0.9, 90)
    expect(second).toHaveBeenCalledWith(0.1, 0.2, 0.3, 0.9, 90)

    // Invalid samples are ignored.
    first.mockClear()
    window.__webGourceNativeOrientation?.(Number.NaN, 0, 0, 1)
    expect(first).not.toHaveBeenCalled()

    offFirst()
    expect(bridge.setOrientationEnabled).toHaveBeenCalledTimes(1)
    offSecond()
    expect(bridge.setOrientationEnabled).toHaveBeenCalledTimes(2)
    expect(bridge.setOrientationEnabled).toHaveBeenLastCalledWith(false)
  })

  it('feeds Android quaternions into the existing gyroscope controller and screen roll', async () => {
    const bridge = installBridge()
    const controller = new DeviceOrientationController()
    const identity = cameraQuaternionFromOrientation({ alpha: 0, beta: 0, gamma: 0, screenAngle: 0 })
    controller.pushNativeQuaternion(0, 0, 0, 1)
    expect(controller.available).toBe(true)
    expect(controller.cameraQuaternion.angleTo(identity)).toBeLessThan(1e-6)

    const landscapeExpected = cameraQuaternionFromOrientation({
      alpha: 0,
      beta: 0,
      gamma: 0,
      screenAngle: Math.PI / 2,
    })
    controller.pushNativeQuaternion(0, 0, 0, 1, 90)
    expect(controller.cameraQuaternion.angleTo(landscapeExpected)).toBeLessThan(1e-6)

    // An arbitrary fused orientation is converted with the same quaternion math.
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -0.4, 0.2, 'YXZ'))
    controller.pushNativeQuaternion(q.x, q.y, q.z, q.w, 0)
    const expected = q.clone().multiply(cameraQuaternionFromOrientation({ alpha: 0, beta: 0, gamma: 0 }))
    expect(controller.cameraQuaternion.angleTo(expected)).toBeLessThan(1e-5)

    // Invalid quaternions are ignored without corrupting the previous reading.
    const before = controller.cameraQuaternion.clone()
    controller.pushNativeQuaternion(0, 0, 0, 0)
    expect(controller.cameraQuaternion.angleTo(before)).toBeLessThan(1e-9)

    // Attaching subscribes to the native stream and detaching releases it.
    const target = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }
    controller.attach(target)
    expect(bridge.setOrientationEnabled).toHaveBeenLastCalledWith(true)
    window.__webGourceNativeOrientation?.(0, 0, 0, 1, 0)
    expect(controller.available).toBe(true)
    controller.detach()
    expect(bridge.setOrientationEnabled).toHaveBeenLastCalledWith(false)
  })
})

describe('Android downloads', () => {
  it('sanitizes names/MIME types and encodes base64 chunks', () => {
    expect(sanitizeDownloadFilename('clip.webm')).toBe('clip.webm')
    expect(sanitizeDownloadFilename('../a/b\\c.mp4')).toBe('.._a_b_c.mp4')
    expect(sanitizeDownloadFilename('')).toBe('download.bin')
    expect(sanitizeDownloadFilename('.')).toBe('download.bin')
    expect(sanitizeDownloadMime('video/webm')).toBe('video/webm')
    expect(sanitizeDownloadMime('video/webm;codecs=vp9')).toBe('application/octet-stream')
    expect(bytesToBase64(new Uint8Array([1, 2, 3]))).toBe('AQID')
  })

  it('streams a blob through the native chunked bridge and finishes', async () => {
    const bridge = installBridge()
    const ok = await saveBlobToAndroid(fakeBlob([1, 2, 3, 4], 'video/webm'), 'clip.webm', 'video/webm')
    expect(ok).toBe(true)
    expect(bridge.beginDownload).toHaveBeenCalledWith('clip.webm', 'video/webm')
    // 4 bytes are under one 48 KiB chunk, so one append carries all of them.
    expect(bridge.appendDownloadChunk).toHaveBeenCalledWith('AQIDBA==')
    expect(bridge.finishDownload).toHaveBeenCalledTimes(1)
    expect(bridge.abortDownload).not.toHaveBeenCalled()
  })

  it('aborts and reports a toast when a chunk write fails', async () => {
    const bridge = installBridge({ appendDownloadChunk: vi.fn(() => false) })
    const ok = await saveBlobToAndroid(fakeBlob([1, 2, 3]), 'clip.webm', 'video/webm')
    expect(ok).toBe(false)
    expect(bridge.abortDownload).toHaveBeenCalledTimes(1)
    expect(bridge.showToast).toHaveBeenCalledWith(expect.stringContaining('Download failed'))
  })

  it('fetches a blob URL when only the URL is available and falls back to anchors otherwise', async () => {
    const bridge = installBridge()
    const blob = fakeBlob([5, 6, 7], 'video/mp4')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, blob: async () => blob })),
    )
    const createObjectURL = vi.fn(() => 'blob:export')
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    downloadBlobOrUrl({
      blob: new Blob(),
      url: 'blob:export',
      filename: 'export.mp4',
      mimeType: 'video/mp4',
    })
    await flushPromises()
    await Promise.resolve()
    expect(bridge.beginDownload).toHaveBeenCalledWith('export.mp4', 'video/mp4')
    expect(bridge.finishDownload).toHaveBeenCalled()

    // Browser path: no Android bridge -> anchor click with the download name.
    resetAndroidBridgeForTest()
    delete (window as unknown as { WebGourceAndroid?: unknown }).WebGourceAndroid
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    downloadBlobOrUrl({
      blob: blob,
      url: 'blob:export',
      filename: 'browser.webm',
      mimeType: 'video/webm',
    })
    expect(click).toHaveBeenCalledTimes(1)
  })
})

describe('Android hardware Back handler', () => {
  afterEach(() => {
    store.ui.helpOpen = false
    store.ui.settingsOpen = false
    store.ui.authorsOpen = false
    store.ui.activityOpen = false
    store.ui.arActive = false
    store.ui.xrActive = false
    store.view = 'landing'
  })

  it('closes panels first, then returns from stage, then lets the activity finish', () => {
    resetRunState()
    store.view = 'landing'
    expect(handleAndroidBack()).toBe(false)

    for (const key of ['helpOpen', 'settingsOpen', 'authorsOpen', 'activityOpen'] as const) {
      store.ui[key] = true
      expect(handleAndroidBack()).toBe(true)
      expect(store.ui[key]).toBe(false)
    }

    store.view = 'stage'
    expect(handleAndroidBack()).toBe(true)
    expect(store.view).toBe('landing')
    expect(handleAndroidBack()).toBe(false)
  })

  it('stops page AR or exits XR before leaving the stage', () => {
    const stopAr = vi.spyOn(controller, 'stopAr').mockImplementation(() => undefined)
    const toggleVr = vi.spyOn(controller, 'toggleVr').mockImplementation(() => undefined)
    const back = vi.spyOn(controller, 'backToLanding').mockImplementation(() => undefined)
    store.view = 'stage'
    store.ui.arActive = true
    expect(handleAndroidBack()).toBe(true)
    expect(stopAr).toHaveBeenCalledTimes(1)

    store.ui.arActive = false
    store.ui.xrActive = true
    store.ui.xrMode = 'vr'
    expect(handleAndroidBack()).toBe(true)
    expect(toggleVr).toHaveBeenCalledTimes(1)
    expect(back).not.toHaveBeenCalled()
  })
})
