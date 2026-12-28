import * as THREE from 'three'
import {
  GOURCE_UP,
  XR_TO_GOURCE_ROTATION,
  gourceHeading,
  wrapAngle,
  xrVectorToGource,
  yawQuaternion,
  yawToFaceTarget,
  type QuaternionLike,
  type Vector3Like,
} from './xr-coordinates'

/**
 * Physical locomotion and play-area boundary maths for WebXR.
 *
 * The headset camera is never touched: Three.js keeps posing the camera's
 * local transform from the XR frame, and this class moves the separate player
 * rig in Gource world coordinates. Given a tracked pose `p_xr` and the
 * calibrated origin pose `p0_xr`:
 *
 *   delta_g   = yaw · R · (p_xr − p0_xr)
 *   rigPos    = baseRigPos + (scale − 1) · delta_g
 *   cameraPos = rigPos + yaw · R · p_xr
 *             = baseRigPos + yaw · R · (p0_xr + scale · (p_xr − p0_xr))
 *
 * At scale 1 the rig stays still and the user's physical movement moves the
 * camera 1:1 through the world (headset local pose untouched). At other scales
 * the rig carries the extra displacement while the camera keeps its physical
 * local pose. Changing the scale rebases the origin at the current pose so the
 * view never jumps while a session is active.
 *
 * Orientation is mapped by `rigQuaternion = yaw · R`; the headset's full
 * quaternion (yaw, pitch and roll) is preserved by the Three.js XR camera.
 */

export interface XrPose {
  position: THREE.Vector3
  orientation: THREE.Quaternion
  /** True when WebXR reports orientation-only / synthesized position. */
  emulatedPosition: boolean
}

export const XR_MOVE_SCALE_MIN = 0.25
export const XR_MOVE_SCALE_MAX = 8
export const XR_MOVE_SENSITIVITY_MIN = 0.25
export const XR_MOVE_SENSITIVITY_MAX = 3
export const XR_BOUNDARY_RADIUS_MIN = 0.5
export const XR_BOUNDARY_RADIUS_MAX = 10
export const XR_BOUNDARY_MARGIN_MIN = 0
export const XR_BOUNDARY_MARGIN_MAX = 2

export function clampXrMovementScale(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(XR_MOVE_SCALE_MAX, Math.max(XR_MOVE_SCALE_MIN, value))
}

export function clampXrMovementSensitivity(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(XR_MOVE_SENSITIVITY_MAX, Math.max(XR_MOVE_SENSITIVITY_MIN, value))
}

export function clampXrBoundaryRadius(value: number): number {
  if (!Number.isFinite(value)) return 2
  return Math.min(XR_BOUNDARY_RADIUS_MAX, Math.max(XR_BOUNDARY_RADIUS_MIN, value))
}

export function clampXrBoundaryMargin(value: number): number {
  if (!Number.isFinite(value)) return 0.3
  return Math.min(XR_BOUNDARY_MARGIN_MAX, Math.max(XR_BOUNDARY_MARGIN_MIN, value))
}

/** 1:1 physical movement scale (virtual metres per physical metre). */
export const XR_DEFAULT_MOVEMENT_SCALE = 1
export const XR_DEFAULT_MOVEMENT_SENSITIVITY = 1

const scratchHeadingQuaternion = new THREE.Quaternion()

export class XrLocomotion {
  /** Player rig transform in the Gource/Three scene (Z-up, metres). */
  readonly rigPosition = new THREE.Vector3()
  readonly rigQuaternion = new THREE.Quaternion()
  /** Calibrated tracking-space origin (WebXR Y-up). */
  readonly originPosition = new THREE.Vector3()
  readonly originOrientation = new THREE.Quaternion()
  /** Rig position at the calibrated origin (before movement scaling). */
  private baseRigPosition = new THREE.Vector3()
  private yaw = 0
  private yawQuaternionValue = new THREE.Quaternion()
  private movementScale = XR_DEFAULT_MOVEMENT_SCALE
  private calibratedValue = false
  private hasLastPose = false
  private readonly lastPosePosition = new THREE.Vector3()
  private readonly lastPoseOrientation = new THREE.Quaternion()
  private readonly scratchVector = new THREE.Vector3()

  get calibrated(): boolean {
    return this.calibratedValue
  }

  get yawRadians(): number {
    return this.yaw
  }

  get scale(): number {
    return this.movementScale
  }

  get hasPose(): boolean {
    return this.hasLastPose
  }

  get basePosition(): THREE.Vector3 {
    return this.baseRigPosition
  }

  get lastPose(): { position: THREE.Vector3; orientation: THREE.Quaternion } {
    return { position: this.lastPosePosition, orientation: this.lastPoseOrientation }
  }

  /** Forget all calibration and tracking state (new session / teardown). */
  reset(): void {
    this.calibratedValue = false
    this.hasLastPose = false
    this.rigPosition.set(0, 0, 0)
    this.rigQuaternion.identity()
    this.originPosition.set(0, 0, 0)
    this.originOrientation.identity()
    this.baseRigPosition.set(0, 0, 0)
    this.lastPosePosition.set(0, 0, 0)
    this.lastPoseOrientation.identity()
    this.yaw = 0
    this.yawQuaternionValue.identity()
    this.movementScale = XR_DEFAULT_MOVEMENT_SCALE
  }

  private setYaw(yaw: number): void {
    this.yaw = wrapAngle(yaw)
    yawQuaternion(this.yaw, this.yawQuaternionValue)
    this.rigQuaternion.copy(this.yawQuaternionValue).multiply(XR_TO_GOURCE_ROTATION)
  }

  /**
   * Bind a tracked pose to a desired camera world position and yaw.
   *
   * The player rig is placed so the headset camera sits at `desiredCamera`
   * while the camera's local (headset) pose is left untouched.
   */
  calibrate(
    pose: XrPose,
    desiredCamera: Vector3Like,
    yawRadians = 0,
    scale = this.movementScale,
  ): void {
    this.setYaw(yawRadians)
    this.movementScale = clampXrMovementScale(scale)
    this.originPosition.copy(pose.position)
    this.originOrientation.copy(pose.orientation)
    // rigQuaternion = yaw * R; rotate the calibrated viewer position by it.
    this.scratchVector.copy(pose.position).applyQuaternion(this.rigQuaternion)
    this.baseRigPosition.copy(desiredCamera).sub(this.scratchVector)
    this.calibratedValue = true
    this.applyPose(pose)
  }

  /**
   * Anchor the tracking origin directly in the scene without a camera offset.
   *
   * Used for the initial session calibration: a reference-space point `p_xr`
   * maps to `baseRigPosition + yaw · R · p_xr`, so the reference floor origin
   * and axes coincide with the Gource walking plane. Physical walking then
   * moves the viewer through a scene that stays fixed in that plane.
   */
  anchor(
    pose: XrPose,
    baseRigPosition: Vector3Like,
    yawRadians = 0,
    scale = this.movementScale,
  ): void {
    this.setYaw(yawRadians)
    this.movementScale = clampXrMovementScale(scale)
    this.originPosition.copy(pose.position)
    this.originOrientation.copy(pose.orientation)
    this.baseRigPosition.set(baseRigPosition.x, baseRigPosition.y, baseRigPosition.z)
    this.calibratedValue = true
    this.applyPose(pose)
  }

  /**
   * Recenter the player around a desired camera position and look target.
   *
   * Yaw is adjusted so the current physical forward heading points from
   * `desiredCamera` towards `target`; pitch and roll are never overwritten.
   */
  recenter(
    pose: XrPose,
    desiredCamera: Vector3Like,
    target: Vector3Like,
    scale = this.movementScale,
  ): void {
    const hasHeading = Math.hypot(target.x - desiredCamera.x, target.y - desiredCamera.y) > 1e-6
    const yaw = hasHeading ? yawToFaceTarget(pose.orientation, desiredCamera, target) : this.yaw
    this.setYaw(yaw)
    this.movementScale = clampXrMovementScale(scale)
    this.originPosition.copy(pose.position)
    this.originOrientation.copy(pose.orientation)
    this.scratchVector.copy(pose.position).applyQuaternion(this.rigQuaternion)
    this.baseRigPosition.copy(desiredCamera).sub(this.scratchVector)
    this.calibratedValue = true
    this.applyPose(pose)
  }

  /**
   * Recalibrate the tracking origin to the current pose without moving the
   * virtual camera. Existing locomotion scale is preserved.
   */
  recalibrate(pose: XrPose): boolean {
    if (!this.calibratedValue) return false
    this.originPosition.copy(pose.position)
    this.originOrientation.copy(pose.orientation)
    // At delta 0 the rig sits at baseRigPosition. Keeping the current rig
    // position here guarantees the camera world transform does not jump.
    this.baseRigPosition.copy(this.rigPosition)
    this.applyPose(pose)
    return true
  }

  /**
   * Update the player rig from one tracked pose and movement multiplier.
   *
   * Returns true when calibrated and updated. When the scale changes mid
   * session the origin is rebased to the current pose so there is no sudden
   * jump in the rendered view.
   */
  update(pose: XrPose, requestedScale = this.movementScale): boolean {
    if (!this.calibratedValue) return false
    const nextScale = clampXrMovementScale(requestedScale)
    if (nextScale !== this.movementScale) {
      this.originPosition.copy(pose.position)
      this.originOrientation.copy(pose.orientation)
      this.baseRigPosition.copy(this.rigPosition)
      this.movementScale = nextScale
    }
    this.applyPose(pose)
    return true
  }

  private applyPose(pose: XrPose): void {
    this.scratchVector.copy(pose.position).sub(this.originPosition)
    xrVectorToGource(this.scratchVector, this.scratchVector)
    this.scratchVector.applyQuaternion(this.yawQuaternionValue)
    this.rigPosition
      .copy(this.baseRigPosition)
      .addScaledVector(this.scratchVector, this.movementScale - 1)
    this.lastPosePosition.copy(pose.position)
    this.lastPoseOrientation.copy(pose.orientation)
    this.hasLastPose = true
  }

  /** World-space camera position for the current rig and XR pose. */
  cameraPosition(posePosition: Vector3Like, target = new THREE.Vector3()): THREE.Vector3 {
    target.set(posePosition.x, posePosition.y, posePosition.z).applyQuaternion(this.rigQuaternion).add(this.rigPosition)
    return target
  }

  /**
   * Map a point in the XR reference space (e.g. a floor boundary vertex) into
   * the Gource scene through the current rig transform.
   */
  xrPointToScene(point: Vector3Like, target = new THREE.Vector3()): THREE.Vector3 {
    target.set(point.x, point.y, point.z).applyQuaternion(this.rigQuaternion).add(this.rigPosition)
    return target
  }

  /**
   * Map a physical point's horizontal coordinates into the Gource scene at an
   * explicit world height (used for the floor boundary ring).
   */
  xrFloorPointToScene(
    pointXr: XrBoundaryPoint,
    floorZ: number,
    target = new THREE.Vector3(),
  ): THREE.Vector3 {
    this.scratchVector.set(pointXr.x, 0, pointXr.z).applyQuaternion(this.rigQuaternion)
    target.set(this.scratchVector.x + this.rigPosition.x, this.scratchVector.y + this.rigPosition.y, floorZ)
    return target
  }

  /** Heading of the current XR forward direction in Gource XY. */
  currentHeading(orientationXr: QuaternionLike): number {
    scratchHeadingQuaternion.set(
      orientationXr.x,
      orientationXr.y,
      orientationXr.z,
      orientationXr.w,
    )
    this.scratchVector.set(0, 0, -1).applyQuaternion(scratchHeadingQuaternion)
    xrVectorToGource(this.scratchVector, this.scratchVector)
    return gourceHeading(this.scratchVector)
  }
}

/* -------------------------------------------------------------------------- *
 * Play-area boundaries
 * -------------------------------------------------------------------------- */

export type XrBoundarySource = 'bounded-floor' | 'virtual' | 'none'
export type XrBoundaryWarning = 'none' | 'near' | 'outside'

/** A horizontal point in physical WebXR space (x east/right, z back). */
export interface XrBoundaryPoint {
  x: number
  z: number
}

export interface XrBoundaryEvaluation {
  inside: boolean
  /** Distance to the nearest boundary edge in metres (Infinity without bounds). */
  distance: number
  warning: XrBoundaryWarning
}

/** Extract a floor polygon from a WebXR bounded-floor reference space. */
export function boundedFloorPolygon(space: unknown): XrBoundaryPoint[] {
  if (!space || typeof space !== 'object') return []
  const geometry = (space as { boundsGeometry?: unknown }).boundsGeometry
  if (!Array.isArray(geometry)) return []
  const points: XrBoundaryPoint[] = []
  for (const transform of geometry) {
    const position = (transform as { position?: { x?: number; z?: number } } | null)?.position
    if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.z)) continue
    points.push({ x: position.x as number, z: position.z as number })
  }
  return points.length >= 3 ? points : []
}

/** Build a user-defined circular play boundary around a physical origin point. */
export function virtualBoundaryCircle(
  center: XrBoundaryPoint,
  radius: number,
  segments = 48,
): XrBoundaryPoint[] {
  const safeRadius = Math.max(0.05, Number.isFinite(radius) ? radius : 2)
  const count = Math.max(8, Math.min(64, Math.round(segments)))
  const points: XrBoundaryPoint[] = []
  for (let index = 0; index < count; index += 1) {
    const angle = (index / count) * Math.PI * 2
    points.push({
      x: center.x + Math.cos(angle) * safeRadius,
      z: center.z + Math.sin(angle) * safeRadius,
    })
  }
  return points
}

/** Evaluate a tracked floor position against a boundary polygon. */
export function evaluateBoundary(
  position: XrBoundaryPoint,
  polygon: readonly XrBoundaryPoint[],
  warningMargin = 0.3,
): XrBoundaryEvaluation {
  if (polygon.length < 3) {
    return { inside: true, distance: Number.POSITIVE_INFINITY, warning: 'none' }
  }
  const margin = Number.isFinite(warningMargin) ? Math.max(0, warningMargin) : 0
  let inside = false
  let distance = Number.POSITIVE_INFINITY
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index]
    const b = polygon[previous]
    if (!a || !b) continue
    const intersects =
      a.z > position.z !== b.z > position.z &&
      position.x < ((b.x - a.x) * (position.z - a.z)) / (b.z - a.z || 1e-12) + a.x
    if (intersects) inside = !inside
    distance = Math.min(distance, distanceToSegment(position, a, b))
  }
  const warning: XrBoundaryWarning = !inside ? 'outside' : distance <= margin ? 'near' : 'none'
  return { inside, distance, warning }
}

function distanceToSegment(point: XrBoundaryPoint, a: XrBoundaryPoint, b: XrBoundaryPoint): number {
  const dx = b.x - a.x
  const dz = b.z - a.z
  const lengthSq = dx * dx + dz * dz
  if (lengthSq <= 1e-12) return Math.hypot(point.x - a.x, point.z - a.z)
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.z - a.z) * dz) / lengthSq))
  return Math.hypot(point.x - (a.x + dx * t), point.z - (a.z + dz * t))
}

export { GOURCE_UP }
