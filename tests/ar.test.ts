// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PAGE_AR_CONSTRAINTS,
  PageArCamera,
  describeArError,
  isPageArSupported,
} from '../src/render/ar'

/** Fake MediaStream tracks that record whether they were stopped. */
function fakeStream() {
  const track = { stop: vi.fn() }
  const stream = {
    getTracks: () => [track],
  } as unknown as MediaStream
  return { stream, track }
}

function fakeVideo() {
  return {
    srcObject: null,
    muted: false,
    playsInline: false,
    play: vi.fn().mockResolvedValue(undefined),
  } as unknown as HTMLVideoElement
}

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')

function installMediaDevices(getUserMedia: ((constraints?: MediaStreamConstraints) => Promise<MediaStream>) | null) {
  if (getUserMedia === null) {
    Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true })
  } else {
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    })
  }
}

afterEach(() => {
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices)
  else delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices
  vi.restoreAllMocks()
})

describe('page AR support and errors', () => {
  it('reports whether camera capture is available', () => {
    installMediaDevices(null)
    expect(isPageArSupported()).toBe(false)
    installMediaDevices(vi.fn().mockResolvedValue(fakeStream().stream))
    expect(isPageArSupported()).toBe(true)
  })

  it('turns camera failures into actionable messages', () => {
    expect(describeArError(Object.assign(new Error('no'), { name: 'NotAllowedError' }))).toMatch(/denied/i)
    expect(describeArError(Object.assign(new Error('no'), { name: 'NotFoundError' }))).toMatch(/no camera/i)
    expect(describeArError(Object.assign(new Error('no'), { name: 'NotReadableError' }))).toMatch(/in use/i)
    expect(describeArError(new Error('boom'))).toContain('boom')
  })
})

describe('PageArCamera', () => {
  it('requests the rear camera and attaches the stream to the video', async () => {
    const { stream, track } = fakeStream()
    const getUserMedia = vi.fn(async () => stream)
    installMediaDevices(getUserMedia)
    const camera = new PageArCamera()
    const video = fakeVideo()
    camera.attach(video)

    const started = await camera.start()

    expect(started).toBe(stream)
    expect(getUserMedia).toHaveBeenCalledWith(PAGE_AR_CONSTRAINTS)
    expect(camera.running).toBe(true)
    expect(camera.activeStream).toBe(stream)
    expect(video.srcObject).toBe(stream)
    expect(video.muted).toBe(true)
    expect(video.playsInline).toBe(true)
    expect(video.play).toHaveBeenCalled()

    camera.stop()
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(camera.running).toBe(false)
    expect(video.srcObject).toBeNull()
  })

  it('leaves no stream behind when the camera is refused', async () => {
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    installMediaDevices(vi.fn(async () => Promise.reject(denied)))
    const camera = new PageArCamera()

    await expect(camera.start()).rejects.toThrow('denied')
    expect(camera.running).toBe(false)
  })

  it('stops a stream that arrives after AR was switched off', async () => {
    const { stream, track } = fakeStream()
    let release!: (stream: MediaStream) => void
    const pending = new Promise<MediaStream>((resolve) => {
      release = resolve
    })
    installMediaDevices(vi.fn(async () => pending))
    const camera = new PageArCamera()

    const starting = camera.start()
    camera.stop()
    release(stream)

    await expect(starting).rejects.toThrow(/cancelled/i)
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(camera.running).toBe(false)
  })
})
