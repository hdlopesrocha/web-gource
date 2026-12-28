import * as THREE from 'three'
import { store, type XrTrackingState } from '../state/store'
import {
  XR_TO_GOURCE_ROTATION,
  xrVectorToGource,
  yawQuaternion,
} from './xr-coordinates'
import {
  XrLocomotion,
  boundedFloorPolygon,
  clampXrBoundaryMargin,
  clampXrBoundaryRadius,
  clampXrMovementScale,
  clampXrMovementSensitivity,
  evaluateBoundary,
  virtualBoundaryCircle,
  type XrBoundaryEvaluation,
  type XrBoundaryPoint,
  type XrBoundarySource,
  type XrBoundaryWarning,
  type XrPose,
} from './xr-locomotion'

/**
 * Native WebXR session management and 6DoF tracking.
 *
 * The scene is an ordinary Three.js scene rendered through Three's WebXR
 * pipeline. This module owns:
 *  - capability detection (`navigator.xr`, `isSessionSupported`);
 *  - session lifecycle (`immersive-vr` / `immersive-ar`, reference-space
 *    probing/fallback, reset/visibility/end events, complete restoration);
 *  - sampling the real WebXR viewer pose from each `XRFrame`;
 *  - converting WebXR Y-up tracking poses into the Gource Z-up world through
 *    {@link ./xr-coordinates}; and
 *  - room-scale physical locomotion, calibration, recentering and play-area
 *    boundaries through {@link ./xr-locomotion}.
 *
 * The headset camera's local pose is never modified here: Three.js poses it
 * from the XR frame while the separate player rig (`framing.rig`) is moved and
 * rotated by the locomotion system. All WebXR dependencies are injected so
 * the full lifecycle can be tested in jsdom without a headset or WebGL.
 */

/** Minimal structural view of `navigator.xr` (kept structural for tests). */
export interface XrSystemLike {
  isSessionSupported(mode: string): Promise<boolean>
  requestSession(
    mode: string,
    options?: { optionalFeatures?: readonly string[]; requiredFeatures?: readonly string[] },
  ): Promise<XrSessionLike>
}

/** Minimal structural view of an `XRReferenceSpace` (including bounded-floor). */
export interface XrReferenceSpaceLike {
  boundsGeometry?: readonly unknown[]
  addEventListener?(type: 'reset', listener: () => void): void
  removeEventListener?(type: 'reset', listener: () => void): void
}

/** Minimal structural view of an `XRViewerPose` (transform + tracking flag). */
export interface XrViewerPoseLike {
  transform: {
    position: { x: number; y: number; z: number; w?: number }
    orientation: { x: number; y: number; z: number; w: number }
  }
  emulatedPosition?: boolean
}

/** Minimal structural view of an `XRFrame` used to sample the viewer pose. */
export interface XrFrameLike {
  getViewerPose(referenceSpace: XrReferenceSpaceLike): XrViewerPoseLike | null
}

/** Minimal structural view of an `XRSession`: the parts this module uses. */
export interface XrSessionLike {
  addEventListener(type: string, listener: (event?: unknown) => void): void
  removeEventListener(type: string, listener: (event?: unknown) => void): void
  end?(): Promise<void>
  requestReferenceSpace?(type: string): Promise<XrReferenceSpaceLike>
  visibilityState?: 'visible' | 'hidden' | 'visible-blinded'
  environmentBlendMode?: 'opaque' | 'additive' | 'alpha-blend'
  enabledFeatures?: readonly string[]
}

/** Minimal structural view of `THREE.WebGLRenderer.xr` (three's manager). */
export interface XrManagerLike {
  enabled: boolean
  isPresenting: boolean
  setReferenceSpaceType(type: string): void
  setSession(session: XrSessionLike | null): Promise<void>
  forEachCamera?(): void
  getSession?(): XrSessionLike | null
  getReferenceSpace?(): XrReferenceSpaceLike | null
  setReferenceSpace?(space: XrReferenceSpaceLike): void
  getCamera?(): {
    position: { x: number; y: number; z: number }
    quaternion: { x: number; y: number; z: number; w: number }
  }
  getEnvironmentBlendMode?(): string | undefined
}

export interface XrRendererLike {
  xr: XrManagerLike
}

/** Bounds of the current repository, in the tabletop's own coordinates. */
export interface XrBounds {
  center: { x: number; y: number; z?: number }
  radius: number
}

/**
 * What the session moves around: the camera is parented to a rig group for the
 * duration of the session (three poses the camera's local transform from the
 * headset relative to that parent), and the tabletop root is scaled/centred in
 * the room. The player rig is distinct from the camera so locomotion can move
 * the player without touching the tracked headset pose.
 */
export interface XrFramingTarget {
  /** Player rig group the camera is parented to while presenting. */
  rig: THREE.Object3D
  /** Scene the rig is added to. */
  scene: THREE.Object3D
  /** Camera handed to `renderer.render()`; three poses it from the headset. */
  camera: THREE.Object3D
  /** Root of the tabletop: moved and scaled to sit in front of the user. */
  root: THREE.Object3D
  /** Current repository bounds, used to fit the tabletop. */
  bounds(): XrBounds
}

export interface XrSessionOptions {
  /** three's WebGL renderer (its `xr` manager is what we drive). */
  renderer: XrRendererLike
  /** The scene transform and camera parent to borrow while presenting. */
  framing?: XrFramingTarget | null
  /** Injectable `navigator.xr`; omit to read the real one, pass `null` for none. */
  xr?: XrSystemLike | null
  /**
   * Called when a controller's primary action fires (`select`). The app uses
   * this to recenter the menu, matching a click on the mirrored desktop canvas.
   */
  onSelect?: () => void
  /** Height of the VR Follow-vantage above the tabletop, in metres. */
  viewHeight?: () => number
  /** Preset dolly offset along the view direction, in metres. */
  viewZoom?: () => number
  /** Current view preset, read on session start and by the in-scene controls. */
  view?: () => XrCameraView
  /** Effective virtual-world movement multiplier (default 1:1). */
  movementScale?: () => number
  /** Physical movement sensitivity multiplier (default 1). */
  movementSensitivity?: () => number
  /** Whether to draw the play-area boundary in the scene. */
  showBoundary?: () => boolean
  /** Radius in metres of the user-defined boundary when bounded-floor is absent. */
  virtualBoundaryRadius?: () => number
  /** Distance in metres from the boundary at which the warning appears. */
  boundaryWarningMargin?: () => number
  /**
   * Called when the active mode changes (`'vr'` / `'ar'`) or the session ends
   * (`null`). The engine uses it to make the backdrop transparent for AR
   * passthrough and opaque again afterwards.
   */
  onModeChange?: (mode: XrMode | null) => void
}

/** Preferred reference space for VR when supported. */
export const XR_REFERENCE_SPACE = 'local-floor'
/** Preferred viewer-relative reference space for AR when no floor is available. */
export const XR_AR_REFERENCE_SPACE = 'local'
/** Reference-space fallback chains, in preference order. */
export const XR_VR_REFERENCE_SPACE_PREFERENCE = ['local-floor', 'bounded-floor', 'local', 'unbounded'] as const
// Prefer a real floor-relative space for AR too, so the repository walking
// plane matches the floor the user is actually on; fall back to local when the
// runtime cannot establish a floor.
export const XR_AR_REFERENCE_SPACE_PREFERENCE = ['local-floor', 'bounded-floor', 'local', 'unbounded'] as const
export type XrReferenceSpaceType = (typeof XR_VR_REFERENCE_SPACE_PREFERENCE)[number]

/** Optional features we ask for; all are optional so a device may refuse any. */
export const XR_OPTIONAL_FEATURES = ['local-floor', 'bounded-floor', 'unbounded'] as const
export const XR_AR_OPTIONAL_FEATURES = ['local-floor', 'bounded-floor', 'unbounded'] as const

/** Required session features: none, so unsupported extra features never block entry. */
export const XR_REQUIRED_FEATURES: readonly string[] = []

/** The two WebXR presentation modes the scene supports. */
export type XrMode = 'vr' | 'ar'

/** The tree is scaled to fit inside this many metres. */
export const XR_TABLE_SIZE = 1.5
/**
 * Repository plane height above the virtual player floor, in metres.
 *
 * The tabletop plane is parallel to the walking floor and fixed in the world.
 * It sits at roughly table height (1 m) in front of the player so the 3D layout
 * is visible in a normal forward-facing VR/AR view without having to look
 * straight down at the floor.
 */
export const XR_TABLE_HEIGHT = 1.0
/** Player starting floor distance in front of the tabletop centre, in metres. */
export const XR_PLAYER_STANDOFF = XR_TABLE_SIZE * 1.2
/** Fallback virtual eye height for viewer-relative spaces without a floor. */
export const XR_VIEWER_EYE_HEIGHT = 1.6
/** Clipping planes used while presenting; restored on exit. */
export const XR_CAMERA_NEAR = 0.05
export const XR_CAMERA_FAR = 500
/** Floor height at which the play-area boundary is drawn. */
export const XR_BOUNDARY_FLOOR_Z = 0.02

/** Bounds of the `VR view height` setting, in metres above the tabletop. */
export const XR_VIEW_MIN_HEIGHT = 0.5
export const XR_VIEW_MAX_HEIGHT = 20
/** Default height of the top view, in metres. */
export const XR_VIEW_DEFAULT_HEIGHT = 4

/** Clamp a `VR view height` value to the supported range. */
export function clampXrViewHeight(value: number): number {
  if (!Number.isFinite(value)) return XR_VIEW_DEFAULT_HEIGHT
  return Math.min(XR_VIEW_MAX_HEIGHT, Math.max(XR_VIEW_MIN_HEIGHT, value))
}

/** Bounds and step of the camera dolly (zoom along the view direction), in metres. */
export const XR_ZOOM_MIN = -8
export const XR_ZOOM_MAX = 8
export const XR_ZOOM_STEP = 0.5

/** Clamp a camera dolly value. */
export function clampXrViewZoom(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(XR_ZOOM_MAX, Math.max(XR_ZOOM_MIN, value))
}

/** The three camera view presets the VR menu and desktop toolbar select. */
export const XR_CAMERA_VIEWS = ['origin', 'top', 'gource'] as const
export type XrCameraView = (typeof XR_CAMERA_VIEWS)[number]

/** Close position near the scene origin: how far back the player anchor sits. */
export const XR_ORIGIN_BACK = XR_TABLE_SIZE * 0.55
export const XR_ORIGIN_HEIGHT = XR_TABLE_SIZE * 0.4

/** The gource view stands this far back from the followed point. */
export const XR_VIEW_BACK = XR_TABLE_SIZE * 1.2

/** Tracking-state labels shown by the desktop and in-headset UI. */
export const XR_TRACKING_LABELS: Record<XrTrackingState, string> = {
  unavailable: 'Not available',
  ready: 'Ready',
  starting: 'Session starting',
  tracking: 'Tracking',
  limited: 'Tracking limited',
  lost: 'Tracking lost',
  recovering: 'Recovering',
  ended: 'Session ended',
}

/** `navigator.xr`, or null where WebXR is not exposed at all. */
export function navigatorXr(): XrSystemLike | null {
  if (typeof navigator === 'undefined') return null
  const xr = (navigator as unknown as { xr?: XrSystemLike | null }).xr
  return xr ?? null
}

/**
 * Whether a WebXR presentation mode is available.
 *
 * Never throws: a missing `navigator.xr` and a rejected `isSessionSupported`
 * both report "unsupported".
 */
export async function isXrModeSupported(
  mode: XrMode,
  xr: XrSystemLike | null | undefined = navigatorXr(),
): Promise<boolean> {
  if (!xr) return false
  try {
    return await xr.isSessionSupported(mode === 'ar' ? 'immersive-ar' : 'immersive-vr')
  } catch {
    return false
  }
}

/** Whether an immersive VR device is available. */
export async function isXrSupported(xr: XrSystemLike | null | undefined = navigatorXr()): Promise<boolean> {
  return isXrModeSupported('vr', xr)
}

/** Whether immersive AR passthrough is available. */
export async function isArSupported(xr: XrSystemLike | null | undefined = navigatorXr()): Promise<boolean> {
  return isXrModeSupported('ar', xr)
}

/** Turn a WebXR failure into a sentence the UI can show. */
export function describeXrError(error: unknown, mode: XrMode = 'vr'): string {
  const label = mode === 'ar' ? 'AR' : 'VR'
  const name = (error as { name?: string } | null)?.name
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `${label} access was denied. Allow immersive sessions in the browser, then try again.`
  }
  if (name === 'NotSupportedError') {
    return `This browser or device cannot start an immersive ${label} session.`
  }
  if (name === 'InvalidStateError') {
    return `An immersive ${label} session is already active or cannot start right now.`
  }
  const message = error instanceof Error && error.message ? error.message : ''
  return message ? `Could not start the ${label} session: ${message}` : `Could not start the ${label} session.`
}

function hasFloorReference(type: string | null): boolean {
  return type === 'local-floor' || type === 'bounded-floor' || type === 'unbounded'
}

function trackingStateForPose(pose: { emulatedPosition: boolean }): XrTrackingState {
  return pose.emulatedPosition ? 'limited' : 'tracking'
}


interface SavedTransform {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
  scale: THREE.Vector3
}

interface SavedCameraState {
  up: THREE.Vector3
  near: number
  far: number
  fov: number
  aspect: number
  zoom: number
}

interface SavedState {
  enabled: boolean
  rig: SavedTransform | null
  root: SavedTransform | null
  camera: SavedTransform | null
  cameraParent: THREE.Object3D | null
  cameraState: SavedCameraState | null
}

interface ReferenceSpaceChoice {
  type: XrReferenceSpaceType
  space: XrReferenceSpaceLike | null
  boundedSpace: XrReferenceSpaceLike | null
  boundedPolygon: XrBoundaryPoint[]
}

const referencePreferences: Record<XrMode, readonly XrReferenceSpaceType[]> = {
  vr: XR_VR_REFERENCE_SPACE_PREFERENCE,
  ar: XR_AR_REFERENCE_SPACE_PREFERENCE,
}

/**
 * Probe reference spaces in preference order and read bounded-floor bounds.
 *
 * `session.requestReferenceSpace` is optional in the structural fake used by
 * older tests; when it is absent we fall back to configuring Three with the
 * preferred type. Real browsers expose it, and a session where no usable
 * reference space can be resolved fails cleanly before any partial state is
 * left behind.
 */
async function chooseReferenceSpace(session: XrSessionLike, mode: XrMode): Promise<ReferenceSpaceChoice> {
  const request = session.requestReferenceSpace?.bind(session)
  const preferences = referencePreferences[mode]
  const fallbackType: XrReferenceSpaceType = mode === 'ar' ? XR_AR_REFERENCE_SPACE : XR_REFERENCE_SPACE
  if (!request) {
    return { type: fallbackType, space: null, boundedSpace: null, boundedPolygon: [] }
  }

  let type: XrReferenceSpaceType | null = null
  let space: XrReferenceSpaceLike | null = null
  let lastError: unknown = null
  for (const candidate of preferences) {
    try {
      space = await request(candidate)
      type = candidate
      break
    } catch (error) {
      lastError = error
    }
  }
  if (!type || !space) {
    const error = new Error(
      `No usable WebXR reference space (${preferences.join(', ')}) is available for this ${mode.toUpperCase()} session.`,
    )
    error.name = 'NotSupportedError'
    if (lastError instanceof Error) error.cause = lastError
    throw error
  }

  let boundedSpace: XrReferenceSpaceLike | null = null
  if (type === 'bounded-floor') {
    boundedSpace = space
  } else {
    try {
      boundedSpace = await request('bounded-floor')
    } catch {
      // Bounded-floor is optional; a user-defined virtual boundary can replace it.
      boundedSpace = null
    }
  }
  const boundedPolygon = boundedSpace ? boundedFloorPolygon(boundedSpace) : []
  if (boundedPolygon.length < 3) boundedSpace = null

  return {
    type,
    space,
    boundedSpace,
    boundedPolygon: boundedSpace ? boundedPolygon : [],
  }
}

/**
 * One immersive WebXR session at a time.
 *
 * `enter()` never leaves a partially active state: every failure path cleans up
 * listeners, transforms, camera state and store flags. While a session runs,
 * Three.js keeps posing the camera's local transform from the headset; this
 * class samples the viewer pose from each XR frame, updates the separate
 * player rig for physical locomotion, manages the play-area boundary and keeps
 * all transforms in the Gource Z-up frame via `xr-coordinates.ts`.
 */
export class XrSession {
  private readonly renderer: XrRendererLike
  private readonly framing: XrFramingTarget | null
  private readonly xr: XrSystemLike | null
  private readonly onSelect: (() => void) | null
  private readonly viewHeight: () => number
  private readonly viewZoom: () => number
  private readonly viewGetter: () => XrCameraView
  private readonly movementScale: () => number
  private readonly movementSensitivity: () => number
  private readonly showBoundary: () => boolean
  private readonly virtualBoundaryRadius: () => number
  private readonly boundaryWarningMargin: () => number
  private readonly onModeChange: ((mode: XrMode | null) => void) | null
  private session: XrSessionLike | null = null
  private currentMode: XrMode | null = null
  private saved: SavedState | null = null
  private disposed = false
  private entering = false
  private cameraView: XrCameraView = 'origin'

  /** Physical locomotion system; owns player rig transform and calibration. */
  readonly locomotion = new XrLocomotion()

  /** Reference space and bounded-floor data for the active session. */
  private referenceSpaceType: XrReferenceSpaceType | null = null
  private referenceSpace: XrReferenceSpaceLike | null = null
  private boundedSpace: XrReferenceSpaceLike | null = null
  private boundedPolygon: XrBoundaryPoint[] = []
  private virtualPolygon: XrBoundaryPoint[] = []
  private virtualCenterX = Number.NaN
  private virtualCenterZ = Number.NaN
  private virtualRadiusKey = Number.NaN

  /** Viewer pose scratch (allocated once) and validity/lifecycle flags. */
  private readonly pose: XrPose = {
    position: new THREE.Vector3(),
    orientation: new THREE.Quaternion(),
    emulatedPosition: false,
  }
  private hadTracking = false
  private pendingReset = false
  private recoveringFrames = 0
  private suspended = false
  private trackingError: string | null = null

  /** Scene point the Gource view preset watches; set by the engine each frame. */
  private readonly followTarget = new THREE.Vector3()
  private hasFollowTarget = false
  private normalTrackingMessage = '6DoF position and orientation'
  private limitedTrackingMessage = 'orientation-only tracking (platform reports emulated position)'

  /** Boundary visualisation in Gource scene coordinates. */
  private boundaryLine: THREE.LineLoop | null = null
  private boundaryPositions: Float32Array | null = null
  private boundaryAttribute: THREE.BufferAttribute | null = null
  private boundarySourceValue: XrBoundarySource = 'none'
  private boundaryEvaluation: XrBoundaryEvaluation = {
    inside: true,
    distance: Number.POSITIVE_INFINITY,
    warning: 'none',
  }

  /** Scratch values for rig application and placement calculations. */
  private readonly scratchCamera = new THREE.Vector3()
  private readonly scratchTarget = new THREE.Vector3()
  private readonly scratchVector = new THREE.Vector3()
  private lastRigPositionX = Number.NaN
  private lastRigPositionY = Number.NaN
  private lastRigPositionZ = Number.NaN
  private lastRigQuaternionX = Number.NaN
  private lastRigQuaternionY = Number.NaN
  private lastRigQuaternionZ = Number.NaN
  private lastRigQuaternionW = Number.NaN

  constructor(options: XrSessionOptions) {
    this.renderer = options.renderer
    this.framing = options.framing ?? null
    this.xr = 'xr' in options ? (options.xr ?? null) : navigatorXr()
    this.onSelect = options.onSelect ?? null
    this.viewHeight = options.viewHeight ?? (() => XR_VIEW_DEFAULT_HEIGHT)
    this.viewZoom = options.viewZoom ?? (() => 0)
    this.viewGetter = options.view ?? (() => this.cameraView)
    this.movementScale = options.movementScale ?? (() => 1)
    this.movementSensitivity = options.movementSensitivity ?? (() => 1)
    this.showBoundary = options.showBoundary ?? (() => true)
    this.virtualBoundaryRadius = options.virtualBoundaryRadius ?? (() => 2)
    this.boundaryWarningMargin = options.boundaryWarningMargin ?? (() => 0.3)
    this.onModeChange = options.onModeChange ?? null
  }

  /** True while an immersive session is running. */
  get active(): boolean {
    return this.session !== null
  }

  /** Active presentation mode, or null outside a session. */
  get mode(): XrMode | null {
    return this.session ? this.currentMode : null
  }

  /** Active reference-space type, or null outside a session. */
  get activeReferenceSpaceType(): XrReferenceSpaceType | null {
    return this.session ? this.referenceSpaceType : null
  }

  /** Whether the session resolved bounded-floor bounds (not synthetic). */
  get hasBoundedFloor(): boolean {
    return this.boundedPolygon.length >= 3
  }

  /** True when the last sampled pose reported emulated position (orientation-only). */
  get isTrackingLimited(): boolean {
    return this.pose.emulatedPosition
  }

  /** Current boundary warning, for diagnostics and tests. */
  get boundaryWarning(): XrBoundaryWarning {
    return this.boundaryEvaluation.warning
  }

  get boundarySource(): XrBoundarySource {
    return this.boundarySourceValue
  }

  private readonly onEnd = (): void => {
    this.restore()
  }

  private readonly onSelectEvent = (): void => {
    this.onSelect?.()
  }

  private readonly onResetEvent = (): void => {
    // Reference-space reset (native origin changed): keep the current virtual
    // camera where it is and re-anchor on the next valid pose.
    this.pendingReset = true
    this.recoveringFrames = 1
    this.setTracking('recovering', 'Reference space reset; recalibrating tracking…')
    this.refreshBoundedPolygon()
  }

  private readonly onVisibilityChange = (): void => {
    const session = this.session
    if (!session) return
    const hidden = session.visibilityState === 'hidden' || session.visibilityState === 'visible-blinded'
    if (hidden) {
      this.suspended = true
      this.recoveringFrames = 1
      this.setTracking('recovering', 'Session suspended by the browser')
    } else if (this.suspended) {
      this.suspended = false
      this.recoveringFrames = 1
      this.setTracking('recovering', 'Resuming tracking…')
    }
  }

  private setTracking(state: XrTrackingState, message: string): void {
    if (store.ui.xrTracking !== state) store.ui.xrTracking = state
    if (store.ui.xrTrackingMessage !== message) store.ui.xrTrackingMessage = message
  }

  private clearReferenceSpaceListeners(): void {
    const space = this.referenceSpace
    const bounded = this.boundedSpace
    space?.removeEventListener?.('reset', this.onResetEvent)
    if (bounded && bounded !== space) bounded.removeEventListener?.('reset', this.onResetEvent)
  }

  /**
   * Request and attach an immersive session.
   *
   * Resolves either way: on failure `store.ui.xrError` explains what went wrong
   * and `store.ui.xrActive` stays false.
   */
  async enter(mode: XrMode = 'vr'): Promise<void> {
    if (this.session || this.disposed || this.entering) return
    this.entering = true
    const label = mode === 'ar' ? 'AR' : 'VR'
    store.ui.xrError = null
    this.setTracking('starting', `Requesting immersive ${label} session…`)
    store.ui.xrTrackingMessage = `Requesting immersive ${label} session…`
    this.resetSessionState()

    const xr = this.xr
    if (!xr) {
      this.setTracking('unavailable', 'WebXR is not available in this browser')
      store.ui.xrError = `Immersive ${label} is not available in this browser: no WebXR device was found.`
      this.entering = false
      return
    }

    const sessionMode = mode === 'ar' ? 'immersive-ar' : 'immersive-vr'
    const optionalFeatures = mode === 'ar' ? [...XR_AR_OPTIONAL_FEATURES] : [...XR_OPTIONAL_FEATURES]
    let session: XrSessionLike
    try {
      session = await xr.requestSession(sessionMode, {
        requiredFeatures: [...XR_REQUIRED_FEATURES],
        optionalFeatures,
      })
    } catch (error) {
      const name = (error as { name?: string } | null)?.name
      this.setTracking(name === 'NotSupportedError' ? 'unavailable' : 'ready', `Could not start ${label}: ${describeXrError(error, mode)}`)
      store.ui.xrError = describeXrError(error, mode)
      this.entering = false
      return
    }
    if (this.disposed) {
      this.entering = false
      await endSession(session)
      this.setTracking('ended', 'Session ended')
      return
    }

    let spaceChoice: ReferenceSpaceChoice
    try {
      spaceChoice = await chooseReferenceSpace(session, mode)
    } catch (error) {
      this.setTracking('unavailable', `No usable reference space for ${label}`)
      const message = error instanceof Error && error.message ? error.message : describeXrError(error, mode)
      store.ui.xrError = `Could not start the ${label} session: ${message}`
      await endSession(session)
      this.entering = false
      return
    }

    const manager = this.renderer.xr
    this.saved = this.captureState()
    try {
      // The reference space type must be chosen before the session is attached:
      // three resolves it inside `setSession`.
      manager.enabled = true
      manager.setReferenceSpaceType(spaceChoice.type)
      this.attachRig()
      this.frameTabletop()
      this.applySessionClipping()
      await manager.setSession(session)
      // Share our probed reference space with Three when supported, so both
      // the app and the render pipeline use the exact same space/reset origin.
      if (spaceChoice.space && typeof manager.setReferenceSpace === 'function') {
        manager.setReferenceSpace(spaceChoice.space)
      }
    } catch (error) {
      store.ui.xrError = describeXrError(error, mode)
      this.restore(mode === 'ar' ? 'Could not start AR' : 'Could not start VR')
      await endSession(session)
      this.entering = false
      return
    }

    this.entering = false
    this.session = session
    this.currentMode = mode
    this.referenceSpaceType = spaceChoice.type
    this.referenceSpace = spaceChoice.space ?? manager.getReferenceSpace?.() ?? null
    this.boundedSpace = spaceChoice.boundedSpace
    this.boundedPolygon = spaceChoice.boundedPolygon
    this.cameraView = this.viewGetter()
    store.ui.xrReferenceSpace = spaceChoice.type
    store.ui.xrHasBoundedFloor = this.boundedPolygon.length >= 3
    this.normalTrackingMessage = `${spaceChoice.type} · 6DoF position and orientation`
    this.limitedTrackingMessage = `${spaceChoice.type} · orientation-only tracking (platform reports emulated position)`

    session.addEventListener('end', this.onEnd)
    session.addEventListener('select', this.onSelectEvent)
    session.addEventListener('visibilitychange', this.onVisibilityChange)
    this.referenceSpace?.addEventListener?.('reset', this.onResetEvent)
    if (this.boundedSpace && this.boundedSpace !== this.referenceSpace) {
      this.boundedSpace.addEventListener?.('reset', this.onResetEvent)
    }

    store.ui.xrActive = true
    store.ui.xrMode = mode
    this.setTracking('starting', `Waiting for first ${label} tracking pose…`)
    this.onModeChange?.(mode)
  }

  /** Leave the current session (a no-op when none is running). */
  async exit(): Promise<void> {
    const session = this.session
    if (!session) return
    await endSession(session)
    // Browsers fire `end` asynchronously; restore defensively in case the fake
    // session (or a hostile implementation) never does.
    this.restore()
  }

  /** Forget the session and put the scene back. Safe to call more than once. */
  dispose(): void {
    this.disposed = true
    const session = this.session
    this.restore()
    if (session) void endSession(session)
  }

  /* ------------------------------------------------------------------ *
   * Framing and session state
   * ------------------------------------------------------------------ */

  private invalidateRigCache(): void {
    this.lastRigPositionX = Number.NaN
    this.lastRigPositionY = Number.NaN
    this.lastRigPositionZ = Number.NaN
    this.lastRigQuaternionX = Number.NaN
    this.lastRigQuaternionY = Number.NaN
    this.lastRigQuaternionZ = Number.NaN
    this.lastRigQuaternionW = Number.NaN
  }

  private resetSessionState(): void {
    this.locomotion.reset()
    this.invalidateRigCache()
    this.hadTracking = false
    this.pendingReset = false
    this.recoveringFrames = 0
    this.suspended = false
    this.trackingError = null
    this.referenceSpaceType = null
    this.referenceSpace = null
    this.boundedSpace = null
    this.boundedPolygon = []
    this.virtualPolygon = []
    this.virtualCenterX = Number.NaN
    this.virtualCenterZ = Number.NaN
    this.virtualRadiusKey = Number.NaN
    this.boundarySourceValue = 'none'
    this.boundaryEvaluation = { inside: true, distance: Number.POSITIVE_INFINITY, warning: 'none' }
    store.ui.xrCalibrated = false
    store.ui.xrBoundarySource = 'none'
    store.ui.xrBoundaryWarning = 'none'
    store.ui.xrBoundaryDistance = null
    store.ui.xrHasBoundedFloor = false
    store.ui.xrReferenceSpace = null
  }

  private captureState(): SavedState {
    const framing = this.framing
    const camera = framing?.camera
    return {
      enabled: this.renderer.xr.enabled,
      rig: framing ? saveTransform(framing.rig) : null,
      root: framing ? saveTransform(framing.root) : null,
      camera: camera ? saveTransform(camera) : null,
      cameraParent: camera?.parent ?? null,
      cameraState:
        camera instanceof THREE.PerspectiveCamera
          ? {
              up: camera.up.clone(),
              near: camera.near,
              far: camera.far,
              fov: camera.fov,
              aspect: camera.aspect,
              zoom: camera.zoom,
            }
          : null,
    }
  }

  /** Parent the camera to the rig so three poses its local headset transform. */
  private attachRig(): void {
    const framing = this.framing
    if (!framing) return
    if (framing.rig.parent !== framing.scene) framing.scene.add(framing.rig)
    if (framing.camera.parent !== framing.rig) framing.rig.add(framing.camera)
  }

  /**
   * Scale and centre the repository plane on the floor/walking plane.
   *
   * The repository keeps its Gource Z-up axes and is centred at the scene
   * origin with its XY plane coincident with the virtual floor (z = 0). WebXR
   * poses are mapped directly into this frame, so objects remain fixed at
   * their 3D scene positions relative to the user's walking plane.
   */
  private frameTabletop(): void {
    const framing = this.framing
    if (!framing) return
    const { center, radius } = framing.bounds()
    const scale = XR_TABLE_SIZE / Math.max(0.001, radius * 2)
    const cz = center.z ?? 0

    framing.root.quaternion.identity()
    framing.root.scale.setScalar(scale)
    framing.root.position.set(
      -center.x * scale,
      -center.y * scale + XR_PLAYER_STANDOFF,
      -cz * scale + XR_TABLE_HEIGHT,
    )
    framing.root.updateMatrixWorld(true)

    // The headset camera must be a child of the rig and face the same direction
    // Three expects; its local pose is only driven by the XR frame from here on.
    if (framing.camera.parent !== framing.rig) framing.rig.add(framing.camera)
    framing.rig.position.set(0, 0, 0)
    framing.rig.quaternion.identity()
    framing.rig.updateMatrixWorld(true)
    this.invalidateRigCache()
    this.hasFollowTarget = false
  }

  private applySessionClipping(): void {
    const camera = this.framing?.camera
    if (!(camera instanceof THREE.PerspectiveCamera)) return
    camera.near = XR_CAMERA_NEAR
    camera.far = XR_CAMERA_FAR
    camera.up.set(0, 0, 1)
    camera.updateProjectionMatrix()
  }

  /**
   * Scene point the gource preset watches (set by the engine each frame in
   * scene coordinates). It only affects recentering, never per-frame tracking.
   */
  setFollowTarget(target: THREE.Vector3): void {
    this.followTarget.copy(target)
    this.hasFollowTarget = true
  }

  /** The selected camera view preset. */
  get view(): XrCameraView {
    return this.cameraView
  }

  /** Select a view preset and reposition the player anchor if presenting. */
  setView(view: XrCameraView): void {
    if (view === this.cameraView) return
    this.cameraView = view
    if (this.session && this.locomotion.hasPose) {
      this.applyViewPreset(view)
    }
  }

  /* ------------------------------------------------------------------ *
   * Tracking and locomotion
   * ------------------------------------------------------------------ */

  private effectiveScale(): number {
    const scale = clampXrMovementScale(this.movementScale())
    const sensitivity = clampXrMovementSensitivity(this.movementSensitivity())
    return clampXrMovementScale(scale * sensitivity)
  }

  /**
   * Convert a WebXR viewer pose into our reusable pose object.
   * Returns false when the pose lacks valid finite values.
   */
  private readPose(viewerPose: XrViewerPoseLike, target: XrPose): boolean {
    const position = viewerPose.transform?.position
    const orientation = viewerPose.transform?.orientation
    if (!position || !orientation) return false
    const px = Number(position.x)
    const py = Number(position.y)
    const pz = Number(position.z)
    const qx = Number(orientation.x)
    const qy = Number(orientation.y)
    const qz = Number(orientation.z)
    const qw = Number(orientation.w)
    if (![px, py, pz, qx, qy, qz, qw].every(Number.isFinite)) return false
    target.position.set(px, py, pz)
    target.orientation.set(qx, qy, qz, qw)
    if (target.orientation.lengthSq() < 1e-12) return false
    target.orientation.normalize()
    target.emulatedPosition = viewerPose.emulatedPosition === true
    return true
  }

  /**
   * Update tracking, physical locomotion, calibration and boundaries for one
   * XR frame. Called by the engine before rendering the frame.
   *
   * The viewer pose is read directly from the current `XRFrame` with the active
   * reference space; a single sample is reused for locomotion and boundaries.
   * The headset camera's local pose is never written here.
   */
  updateTracking(frame?: XrFrameLike | null, _dt = 0): boolean {
    const session = this.session
    if (!session) return false

    let viewerPose: XrViewerPoseLike | null = null
    let validPose = false
    try {
      if (frame && this.referenceSpace && typeof frame.getViewerPose === 'function') {
        viewerPose = frame.getViewerPose(this.referenceSpace)
      } else if (typeof this.renderer.xr.getCamera === 'function') {
        // Compatibility fallback for hosts that don't expose the frame to the
        // loop: Three's XR camera was already posed from the current XRFrame.
        const camera = this.renderer.xr.getCamera()
        if (camera) {
          viewerPose = {
            transform: {
              position: camera.position,
              orientation: camera.quaternion,
            },
            emulatedPosition: false,
          }
        }
      }
      validPose = Boolean(viewerPose && this.readPose(viewerPose, this.pose))
    } catch (error) {
      this.trackingError = error instanceof Error ? error.message : String(error)
      viewerPose = null
      validPose = false
    }

    if (!validPose) {
      this.handleTrackingLost()
      return false
    }

    this.trackingError = null
    const pose = this.pose
    const scale = this.effectiveScale()

    if (!this.locomotion.calibrated) {
      this.calibrateInitialPose(pose, scale)
      this.hadTracking = true
      this.recoveringFrames = 0
      this.setTracking(trackingStateForPose(pose), this.poseMessage(pose))
    } else if (!this.hadTracking) {
      // Tracking returned after a loss: preserve the current virtual view and
      // re-anchor so the recovered pose cannot cause a camera jump. This frame
      // reports "recovering"; the next valid frame reports normal tracking.
      this.reanchorTracking(pose)
      this.hadTracking = true
      this.recoveringFrames = 1
      this.setTracking('recovering', `Tracking recovered; re-anchoring…`)
    } else if (this.pendingReset) {
      this.handleReferenceSpaceReset(pose)
      this.pendingReset = false
      this.recoveringFrames = 1
      this.setTracking('recovering', `Reference space recalibrated; resuming…`)
    } else {
      this.locomotion.update(pose, scale)
      this.hadTracking = true
      if (this.recoveringFrames > 0) {
        this.recoveringFrames -= 1
        if (this.recoveringFrames > 0) {
          this.setTracking('recovering', this.poseMessage(pose))
        } else {
          this.setTracking(trackingStateForPose(pose), this.poseMessage(pose))
        }
      } else {
        this.setTracking(trackingStateForPose(pose), this.poseMessage(pose))
      }
    }

    this.applyRigTransform()
    this.updateBoundaryVisualization()
    store.ui.xrCalibrated = this.locomotion.calibrated
    return true
  }

  private poseMessage(pose: { emulatedPosition: boolean }): string {
    return pose.emulatedPosition ? this.limitedTrackingMessage : this.normalTrackingMessage
  }

  private handleTrackingLost(): void {
    const reason = this.trackingError ? `Tracking error: ${this.trackingError}` : 'Viewer pose unavailable'
    if (this.hadTracking) {
      this.hadTracking = false
      this.setTracking('lost', reason)
    } else if (this.session && !this.suspended) {
      this.setTracking('lost', reason)
    }
    store.ui.xrCalibrated = this.locomotion.calibrated
  }

  private reanchorTracking(pose: XrPose): void {
    // Keep the current virtual camera position and heading continuous while
    // re-anchoring the physical origin to the new pose (reference reset or
    // recovery after tracking loss).
    if (this.locomotion.calibrated && this.locomotion.hasPose) {
      const oldPose = this.locomotion.lastPose
      const oldHeading =
        this.locomotion.currentHeading(oldPose.orientation) + this.locomotion.yawRadians
      const oldCamera = this.locomotion.cameraPosition(oldPose.position, this.scratchCamera)
      this.locomotion.recenter(
        pose,
        oldCamera,
        {
          x: oldCamera.x + Math.cos(oldHeading),
          y: oldCamera.y + Math.sin(oldHeading),
          z: oldCamera.z,
        },
        this.effectiveScale(),
      )
    } else {
      this.locomotion.recalibrate(pose)
    }
    this.resetBoundaryCache()
  }

  private handleReferenceSpaceReset(pose: XrPose): void {
    this.reanchorTracking(pose)
  }

  private referenceFloorOffset(): number {
    return hasFloorReference(this.referenceSpaceType) ? 0 : XR_VIEWER_EYE_HEIGHT
  }

  private placeForView(view: XrCameraView, pose: XrPose): { camera: THREE.Vector3; target: THREE.Vector3 } {
    const center = this.scratchTarget.set(0, XR_PLAYER_STANDOFF, XR_TABLE_HEIGHT)
    const camera = new THREE.Vector3()
    const eyeZ = this.referenceFloorOffset() + pose.position.y
    if (view === 'origin') {
      // Stand on the walking-plane origin and look toward the tabletop ahead.
      camera.set(0, 0, eyeZ)
      return { camera, target: center.clone() }
    } else if (view === 'top') {
      const height = clampXrViewHeight(this.viewHeight())
      camera.set(center.x, center.y - 0.05, this.referenceFloorOffset() + pose.position.y + height)
    } else {
      if (this.hasFollowTarget) center.copy(this.followTarget)
      camera.set(center.x, center.y - XR_VIEW_BACK, eyeZ)
    }
    const zoom = clampXrViewZoom(this.viewZoom())
    if (zoom !== 0) {
      const direction = this.scratchVector.copy(center).sub(camera)
      const length = direction.length()
      if (length > 1e-4) {
        direction.multiplyScalar(1 / length)
        const effectiveZoom = zoom > 0 ? Math.min(zoom, Math.max(0, length - 0.15)) : zoom
        camera.addScaledVector(direction, effectiveZoom)
      }
    }
    return { camera, target: center.clone() }
  }

  private calibrateInitialPose(pose: XrPose, _scale: number): void {
    // Map the WebXR reference origin and axes directly onto the Gource walking
    // plane: reference X -> scene X, reference Y/up -> scene Z, reference
    // forward -Z -> scene +Y. The only vertical offset is the documented
    // fallback floor height for viewer-relative spaces without local-floor.
    this.locomotion.anchor(
      pose,
      { x: 0, y: 0, z: this.referenceFloorOffset() },
      0,
      _scale,
    )
    this.applyRigTransform()
    this.resetBoundaryCache()
  }

  private applyViewPreset(view: XrCameraView): void {
    const pose = this.poseFromLocomotion()
    if (!pose) return
    const placement = this.placeForView(view, pose)
    this.locomotion.recenter(pose, placement.camera, placement.target, this.effectiveScale())
    this.applyRigTransform()
    this.resetBoundaryCache()
    this.updateBoundaryVisualization()
  }

  private poseFromLocomotion(): XrPose | null {
    if (!this.locomotion.hasPose) return null
    const last = this.locomotion.lastPose
    this.pose.position.copy(last.position)
    this.pose.orientation.copy(last.orientation)
    this.pose.emulatedPosition = this.isTrackingLimited
    return this.pose
  }

  /** Move only the player rig; the headset camera local pose is untouched. */
  private applyRigTransform(): boolean {
    const rig = this.framing?.rig
    if (!rig) return false
    const position = this.locomotion.rigPosition
    const quaternion = this.locomotion.rigQuaternion
    const unchanged =
      Math.abs(this.lastRigPositionX - position.x) < 1e-9 &&
      Math.abs(this.lastRigPositionY - position.y) < 1e-9 &&
      Math.abs(this.lastRigPositionZ - position.z) < 1e-9 &&
      Math.abs(this.lastRigQuaternionX - quaternion.x) < 1e-9 &&
      Math.abs(this.lastRigQuaternionY - quaternion.y) < 1e-9 &&
      Math.abs(this.lastRigQuaternionZ - quaternion.z) < 1e-9 &&
      Math.abs(this.lastRigQuaternionW - quaternion.w) < 1e-9
    if (unchanged) return false
    rig.position.copy(position)
    rig.quaternion.copy(quaternion)
    rig.updateMatrixWorld(true)
    this.lastRigPositionX = position.x
    this.lastRigPositionY = position.y
    this.lastRigPositionZ = position.z
    this.lastRigQuaternionX = quaternion.x
    this.lastRigQuaternionY = quaternion.y
    this.lastRigQuaternionZ = quaternion.z
    this.lastRigQuaternionW = quaternion.w
    return true
  }

  /**
   * Recalibrate the locomotion origin to the current headset pose without
   * moving the virtual camera (no jump). Safe to call/trigger at any time.
   */
  recalibrate(): boolean {
    if (!this.session || !this.locomotion.hasPose) return false
    const pose = this.poseFromLocomotion()
    if (!pose) return false
    this.locomotion.recalibrate(pose)
    this.applyRigTransform()
    this.resetBoundaryCache()
    this.updateBoundaryVisualization()
    this.setTracking('recovering', 'Position recalibrated to the current headset pose')
    this.recoveringFrames = 1
    return true
  }

  /** Reset/recenter the virtual player position to the current view preset. */
  recenterView(): boolean {
    if (!this.session) return false
    const pose = this.poseFromLocomotion()
    if (!pose) {
      this.pendingReset = true
      return false
    }
    this.applyViewPreset(this.cameraView)
    this.setTracking('recovering', `View recentered (${this.cameraView})`)
    this.recoveringFrames = 1
    return true
  }

  /**
   * Dolly the player rig along the current view direction (existing Zoom +/-).
   * This is an explicit user action that repositions the anchor; physical head
   * tracking remains untouched.
   */
  dolly(distance: number): boolean {
    if (!this.session || !this.locomotion.calibrated || !this.locomotion.hasPose) return false
    if (!Number.isFinite(distance) || distance === 0) return false
    const pose = this.poseFromLocomotion()
    if (!pose) return false
    const forward = new THREE.Vector3(0, 0, -1)
      .applyQuaternion(pose.orientation)
      .applyQuaternion(this.locomotion.rigQuaternion)
      .normalize()
    const camera = this.locomotion.cameraPosition(pose.position)
    const desired = camera.clone().addScaledVector(forward, distance)
    const target = desired.clone().add(forward)
    this.locomotion.recenter(pose, desired, target, this.effectiveScale())
    this.applyRigTransform()
    this.resetBoundaryCache()
    this.updateBoundaryVisualization()
    return true
  }

  /* ------------------------------------------------------------------ *
   * Play-area boundary
   * ------------------------------------------------------------------ */

  private resetBoundaryCache(): void {
    this.virtualCenterX = Number.NaN
    this.virtualCenterZ = Number.NaN
    this.virtualRadiusKey = Number.NaN
  }

  private refreshBoundedPolygon(): void {
    if (!this.boundedSpace) return
    const polygon = boundedFloorPolygon(this.boundedSpace)
    this.boundedPolygon = polygon
    store.ui.xrHasBoundedFloor = polygon.length >= 3
  }

  private ensureBoundaryLine(): THREE.LineLoop | null {
    if (this.boundaryLine) return this.boundaryLine
    const scene = this.framing?.scene
    if (!scene) return null
    const capacity = 64
    this.boundaryPositions = new Float32Array(capacity * 3)
    const geometry = new THREE.BufferGeometry()
    this.boundaryAttribute = new THREE.BufferAttribute(this.boundaryPositions, 3)
    this.boundaryAttribute.setUsage(THREE.DynamicDrawUsage)
    geometry.setAttribute('position', this.boundaryAttribute)
    geometry.setDrawRange(0, 0)
    const material = new THREE.LineBasicMaterial({
      color: 0x5ec8ff,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
    })
    const line = new THREE.LineLoop(geometry, material)
    line.frustumCulled = false
    line.renderOrder = 20
    line.visible = false
    line.name = 'xr-play-area-boundary'
    scene.add(line)
    this.boundaryLine = line
    return line
  }

  private disposeBoundaryLine(): void {
    const line = this.boundaryLine
    if (line) {
      line.parent?.remove(line)
      line.geometry.dispose()
      ;(line.material as THREE.Material).dispose()
    }
    this.boundaryLine = null
    this.boundaryPositions = null
    this.boundaryAttribute = null
  }

  private currentBoundaryPolygon(): { source: XrBoundarySource; points: XrBoundaryPoint[] } {
    if (this.boundedPolygon.length >= 3) {
      return { source: 'bounded-floor', points: this.boundedPolygon }
    }
    const radius = clampXrBoundaryRadius(this.virtualBoundaryRadius())
    const center = this.locomotion.originPosition
    if (
      !(Math.abs(center.x - this.virtualCenterX) < 1e-4) ||
      !(Math.abs(center.z - this.virtualCenterZ) < 1e-4) ||
      radius !== this.virtualRadiusKey
    ) {
      this.virtualCenterX = center.x
      this.virtualCenterZ = center.z
      this.virtualRadiusKey = radius
      this.virtualPolygon = virtualBoundaryCircle({ x: center.x, z: center.z }, radius, 48)
    }
    return { source: 'virtual', points: this.virtualPolygon }
  }

  private updateBoundaryVisualization(): void {
    const framing = this.framing
    if (!framing || !this.locomotion.calibrated) return
    const show = this.showBoundary() && this.session !== null
    const { source, points } = show ? this.currentBoundaryPolygon() : { source: 'none' as const, points: [] }
    this.boundarySourceValue = source
    if (!show || points.length < 3) {
      if (this.boundaryLine) this.boundaryLine.visible = false
      this.boundaryEvaluation = { inside: true, distance: Number.POSITIVE_INFINITY, warning: 'none' }
      this.boundaryWarningSync()
      return
    }

    const margin = clampXrBoundaryMargin(this.boundaryWarningMargin())
    this.boundaryEvaluation = evaluateBoundary(
      { x: this.pose.position.x, z: this.pose.position.z },
      points,
      margin,
    )
    this.boundaryWarningSync()

    const line = this.ensureBoundaryLine()
    const positions = this.boundaryPositions
    const attribute = this.boundaryAttribute
    if (!line || !positions || !attribute) return
    const count = Math.min(points.length, positions.length / 3)
    for (let index = 0; index < count; index += 1) {
      const point = points[index]
      if (!point) continue
      this.locomotion.xrFloorPointToScene(point, XR_BOUNDARY_FLOOR_Z, this.scratchVector)
      positions[index * 3] = this.scratchVector.x
      positions[index * 3 + 1] = this.scratchVector.y
      positions[index * 3 + 2] = this.scratchVector.z
    }
    line.geometry.setDrawRange(0, count)
    attribute.needsUpdate = true
    line.visible = true
    const material = line.material as THREE.LineBasicMaterial
    if (this.boundaryEvaluation.warning === 'outside') {
      material.color.setHex(0xff5d6c)
      material.opacity = 1
    } else if (this.boundaryEvaluation.warning === 'near') {
      material.color.setHex(0xffc857)
      material.opacity = 1
    } else if (source === 'bounded-floor') {
      material.color.setHex(0x5ec8ff)
      material.opacity = 0.85
    } else {
      material.color.setHex(0x8f7bff)
      material.opacity = 0.65
    }
  }

  private boundaryWarningSync(): void {
    const warning = this.boundaryEvaluation.warning
    if (store.ui.xrBoundarySource !== this.boundarySourceValue) {
      store.ui.xrBoundarySource = this.boundarySourceValue
    }
    if (store.ui.xrBoundaryWarning !== warning) store.ui.xrBoundaryWarning = warning
    const distance = Number.isFinite(this.boundaryEvaluation.distance)
      ? Math.round(this.boundaryEvaluation.distance * 1000) / 1000
      : null
    if (store.ui.xrBoundaryDistance !== distance) store.ui.xrBoundaryDistance = distance
  }

  /* ------------------------------------------------------------------ *
   * Restore
   * ------------------------------------------------------------------ */

  /** Restore the flags, camera/control state and all scene transforms. */
  private restore(statusMessage = 'Session ended'): void {
    const saved = this.saved
    const session = this.session
    const hadMode = this.currentMode
    this.clearReferenceSpaceListeners()
    if (session) {
      session.removeEventListener('end', this.onEnd)
      session.removeEventListener('select', this.onSelectEvent)
      session.removeEventListener('visibilitychange', this.onVisibilityChange)
    }
    this.disposeBoundaryLine()
    this.saved = null
    this.session = null
    this.currentMode = null
    this.resetSessionState()
    this.setTracking('ended', statusMessage)

    store.ui.xrActive = false
    store.ui.xrMode = null
    if (hadMode) this.onModeChange?.(null)
    if (!saved) return

    this.renderer.xr.enabled = saved.enabled

    const framing = this.framing
    if (!framing) return

    const camera = framing.camera
    if (camera.parent === framing.rig) framing.rig.remove(camera)
    if (saved.cameraParent) saved.cameraParent.add(camera)
    if (saved.camera) restoreTransform(camera, saved.camera)
    if (camera instanceof THREE.PerspectiveCamera && saved.cameraState) {
      camera.up.copy(saved.cameraState.up)
      camera.near = saved.cameraState.near
      camera.far = saved.cameraState.far
      camera.fov = saved.cameraState.fov
      camera.aspect = saved.cameraState.aspect
      camera.zoom = saved.cameraState.zoom
      camera.updateProjectionMatrix()
    }
    if (saved.rig) restoreTransform(framing.rig, saved.rig)
    if (saved.root) restoreTransform(framing.root, saved.root)
  }
}

function saveTransform(object: THREE.Object3D): SavedTransform {
  return {
    position: object.position.clone(),
    quaternion: object.quaternion.clone(),
    scale: object.scale.clone(),
  }
}

function restoreTransform(object: THREE.Object3D, saved: SavedTransform): void {
  object.position.copy(saved.position)
  object.quaternion.copy(saved.quaternion)
  object.scale.copy(saved.scale)
  object.updateMatrix()
  object.updateMatrixWorld(true)
}

/** End a session without letting a hostile implementation break the caller. */
async function endSession(session: XrSessionLike): Promise<void> {
  try {
    await session.end?.()
  } catch {
    // The session is already gone: nothing left to clean up here.
  }
}

/** Re-export coordinate helpers so consumers can use one import path. */
export { XR_TO_GOURCE_ROTATION, xrVectorToGource, yawQuaternion }
