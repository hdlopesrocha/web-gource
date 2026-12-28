/**
 * Page AR mode: the WebGL scene is composited over the live rear camera feed.
 *
 * The scene renderer becomes transparent while AR is active (its gradient
 * backdrop is hidden) and the camera stream is shown in a `<video>` element
 * behind the canvas, so the repository tree appears to float in the room
 * captured by the device. This is the ordinary-page counterpart of WebXR's
 * immersive-ar passthrough mode; it works on phones and laptops with a camera
 * and does not need an XR device.
 */

/** Rear-facing camera, ideally at a useful resolution. */
export const PAGE_AR_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1920 },
    height: { ideal: 1080 },
  },
}

/** Whether this browser exposes camera capture at all. */
export function isPageArSupported(): boolean {
  if (typeof navigator === 'undefined') return false
  const mediaDevices = navigator.mediaDevices
  return Boolean(mediaDevices && typeof mediaDevices.getUserMedia === 'function')
}

/** Turn a `getUserMedia` failure into a sentence for the AR banner. */
export function describeArError(error: unknown): string {
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access was denied. Allow the camera in the browser, then turn AR on again.'
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera was found on this device for AR mode.'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'The camera is already in use by another application.'
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return 'This device cannot provide a camera stream for AR mode.'
  }
  const message = error instanceof Error && error.message ? error.message : ''
  return message ? `Could not start AR mode: ${message}` : 'Could not start AR mode.'
}

/**
 * Owns the camera stream for page AR and binds it to the stage's video element.
 *
 * Starting never leaves a half-open stream behind: a failed `getUserMedia`
 * throws, and a stop that races with a pending permission prompt stops the
 * newly granted tracks as soon as they arrive.
 */
export class PageArCamera {
  private stream: MediaStream | null = null
  private video: HTMLVideoElement | null = null
  private token = 0

  get running(): boolean {
    return this.stream !== null
  }

  get activeStream(): MediaStream | null {
    return this.stream
  }

  /** Bind (or unbind with null) the stage video element. */
  attach(video: HTMLVideoElement | null): void {
    this.video = video
    this.applyToVideo()
  }

  /** Ask for the camera and start the stream. */
  async start(): Promise<MediaStream> {
    if (this.stream) return this.stream
    const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
    if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
      throw new Error('this browser does not expose camera capture')
    }
    const token = ++this.token
    const stream = await mediaDevices.getUserMedia(PAGE_AR_CONSTRAINTS)
    if (token !== this.token) {
      // AR was switched off (or restarted) while the permission prompt was open.
      for (const track of stream.getTracks()) track.stop()
      throw new Error('camera capture was cancelled')
    }
    this.stream = stream
    this.applyToVideo()
    return stream
  }

  /** Stop every track and unbind the video element. */
  stop(): void {
    this.token += 1
    const stream = this.stream
    this.stream = null
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
    }
    this.applyToVideo()
  }

  private applyToVideo(): void {
    const video = this.video
    if (!video) return
    if (!this.stream) {
      if (video.srcObject) video.srcObject = null
      return
    }
    video.muted = true
    video.playsInline = true
    if (video.srcObject !== this.stream) video.srcObject = this.stream
    const promise = video.play?.()
    if (promise && typeof promise.catch === 'function') void promise.catch(() => undefined)
  }
}
