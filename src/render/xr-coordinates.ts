import * as THREE from 'three'

/**
 * Coordinate conversion layer between native WebXR tracking space and Gource.
 *
 * Gource (and the Three.js tabletop scene) is **Z-up**: the repository lies on
 * the XY plane and +Z is the plane normal / vertical axis. The camera's forward
 * direction for the tabletop is +Y (the default orbit looks from -Y towards +Y
 * with +Z up).
 *
 * WebXR reference spaces are **Y-up** (right-handed): the viewer initially
 * looks along -Z, +X is to the right and +Y is up/floor normal. The two frames
 * are both right-handed, so their conversion is a proper rotation — no mirroring
 * or handedness flip is involved:
 *
 *     R = Rx(+90°)
 *     (x, y, z)_xr  ->  (x, -z, y)_gource
 *     forward (-Z)  ->  +Y   (towards the tabletop / activity)
 *     right   (+X)  ->  +X
 *     up      (+Y)  ->  +Z
 *
 * Rotating the XR rig by R maps the headset's local Y-up frame into the Gource
 * Z-up world. A tracked pose is therefore applied as:
 *
 *     rigQuaternion = yawAroundGourceZ · R
 *     cameraWorld   = rigPosition + rigQuaternion · viewerPositionXr
 *     cameraWorldQ  = rigQuaternion · viewerQuaternionXr
 *
 * We use quaternions throughout (never Euler angles for orientation), keep the
 * headset camera's local pose untouched, and apply all positions through this
 * single module so no conversion logic leaks into the renderer or locomotion
 * loop.
 */

/** WebXR +Y up to Gource +Z up: Rx(+90°). */
export const XR_TO_GOURCE_ROTATION = new THREE.Quaternion().setFromAxisAngle(
  new THREE.Vector3(1, 0, 0),
  Math.PI / 2,
)

/** Inverse of {@link XR_TO_GOURCE_ROTATION}: Rx(-90°). */
export const GOURCE_TO_XR_ROTATION = XR_TO_GOURCE_ROTATION.clone().invert()

/** Unit axes in both frames, exported for readable tests and callers. */
export const GOURCE_UP = new THREE.Vector3(0, 0, 1)
export const GOURCE_FORWARD = new THREE.Vector3(0, 1, 0)
export const GOURCE_RIGHT = new THREE.Vector3(1, 0, 0)

export const XR_UP = new THREE.Vector3(0, 1, 0)
export const XR_FORWARD = new THREE.Vector3(0, 0, -1)
export const XR_RIGHT = new THREE.Vector3(1, 0, 0)

/** A vector/point with only x/y/z (works for THREE.Vector3 and DOMPoint). */
export interface Vector3Like {
  x: number
  y: number
  z: number
}

/** A quaternion with x/y/z/w (works for THREE.Quaternion and DOMPointReadOnly). */
export interface QuaternionLike {
  x: number
  y: number
  z: number
  w: number
}

/**
 * Convert a vector/position from WebXR's Y-up reference space into the Gource
 * Z-up frame (rotation only, no scaling).
 */
export function xrVectorToGource(source: Vector3Like, target = new THREE.Vector3()): THREE.Vector3 {
  return target.set(source.x, -source.z, source.y)
}

/** Convert a vector/position from Gource Z-up into WebXR Y-up. */
export function gourceVectorToXr(source: Vector3Like, target = new THREE.Vector3()): THREE.Vector3 {
  return target.set(source.x, source.z, -source.y)
}

/**
 * Convert a WebXR orientation quaternion to the Gource world.
 *
 * This is the orientation a camera (whose local axes remain WebXR camera axes)
 * has under the converted XR rig: `q_gource = R · q_xr`. The rotation is
 * left-multiplied, which preserves the handedness and all three degrees of
 * rotational freedom (yaw, pitch and roll).
 */
export function xrQuaternionToGource(source: QuaternionLike, target = new THREE.Quaternion()): THREE.Quaternion {
  return target.set(source.x, source.y, source.z, source.w).premultiply(XR_TO_GOURCE_ROTATION)
}

/** Inverse of {@link xrQuaternionToGource}: `q_xr = R⁻¹ · q_gource`. */
export function gourceQuaternionToXr(source: QuaternionLike, target = new THREE.Quaternion()): THREE.Quaternion {
  return target.set(source.x, source.y, source.z, source.w).premultiply(GOURCE_TO_XR_ROTATION)
}

/** Quaternion for a rotation about the Gource vertical (+Z) axis. */
export function yawQuaternion(yawRadians: number, target = new THREE.Quaternion()): THREE.Quaternion {
  return target.setFromAxisAngle(GOURCE_UP, Number.isFinite(yawRadians) ? yawRadians : 0)
}

/**
 * Convert an XR tracking-space displacement to a Gource displacement with an
 * optional movement multiplier and player yaw:
 * `delta_g = yaw · R · delta_xr · scale`.
 */
export function xrDisplacementToGource(
  deltaXr: Vector3Like,
  scale = 1,
  yawRadians = 0,
  target = new THREE.Vector3(),
): THREE.Vector3 {
  xrVectorToGource(deltaXr, target)
  if (Number.isFinite(scale) && scale !== 1) target.multiplyScalar(scale)
  if (Number.isFinite(yawRadians) && yawRadians !== 0) {
    target.applyAxisAngle(GOURCE_UP, yawRadians)
  }
  return target
}

/** Heading of a Gource direction in radians around +Z (atan2(y, x)). */
export function gourceHeading(direction: Vector3Like): number {
  return Math.atan2(direction.y, direction.x)
}

/** Normalise an angle to (-π, π]. */
export function wrapAngle(angle: number): number {
  if (!Number.isFinite(angle)) return 0
  let value = angle
  while (value > Math.PI) value -= Math.PI * 2
  while (value <= -Math.PI) value += Math.PI * 2
  return value
}

/** The camera's forward direction in Gource coordinates for an XR orientation. */
export function xrForwardInGource(quaternionXr: QuaternionLike, target = new THREE.Vector3()): THREE.Vector3 {
  const q = new THREE.Quaternion().set(quaternionXr.x, quaternionXr.y, quaternionXr.z, quaternionXr.w)
  target.copy(XR_FORWARD).applyQuaternion(q)
  return xrVectorToGource(target, target).normalize()
}

/**
 * Player yaw (around Gource +Z) that makes a headset's current horizontal
 * forward direction point from `cameraPosition` towards `targetPosition`.
 */
export function yawToFaceTarget(
  orientationXr: QuaternionLike,
  cameraPosition: Vector3Like,
  targetPosition: Vector3Like,
): number {
  const forward = xrForwardInGource(orientationXr)
  const current = Math.atan2(forward.y, forward.x)
  const dx = targetPosition.x - cameraPosition.x
  const dy = targetPosition.y - cameraPosition.y
  if (Math.hypot(dx, dy) < 1e-6) return 0
  return wrapAngle(Math.atan2(dy, dx) - current)
}
