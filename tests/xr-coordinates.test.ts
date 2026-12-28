import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  GOURCE_FORWARD,
  GOURCE_RIGHT,
  GOURCE_TO_XR_ROTATION,
  GOURCE_UP,
  XR_FORWARD,
  XR_RIGHT,
  XR_TO_GOURCE_ROTATION,
  XR_UP,
  gourceQuaternionToXr,
  gourceVectorToXr,
  xrDisplacementToGource,
  xrForwardInGource,
  xrQuaternionToGource,
  xrVectorToGource,
  yawQuaternion,
  yawToFaceTarget,
} from '../src/render/xr-coordinates'

const close = (actual: THREE.Vector3, expected: THREE.Vector3) => {
  expect(actual.x).toBeCloseTo(expected.x, 6)
  expect(actual.y).toBeCloseTo(expected.y, 6)
  expect(actual.z).toBeCloseTo(expected.z, 6)
}

describe('coordinate conversion between WebXR (Y-up) and Gource (Z-up)', () => {
  it('maps the three axes and preserves handedness', () => {
    close(xrVectorToGource(XR_RIGHT), GOURCE_RIGHT)
    close(xrVectorToGource(XR_UP), GOURCE_UP)
    close(xrVectorToGource(XR_FORWARD), GOURCE_FORWARD)
    // Cross product handedness: X × Y = Z in both frames.
    const x = xrVectorToGource(new THREE.Vector3(1, 0, 0))
    const y = xrVectorToGource(new THREE.Vector3(0, 1, 0))
    const z = xrVectorToGource(new THREE.Vector3(0, 0, 1))
    expect(new THREE.Vector3().crossVectors(x, y).dot(z)).toBeCloseTo(1, 6)
    // Proper rotation (determinant +1), no reflection.
    const matrix = new THREE.Matrix4().makeRotationFromQuaternion(XR_TO_GOURCE_ROTATION)
    expect(matrix.determinant()).toBeCloseTo(1, 6)
    expect(GOURCE_TO_XR_ROTATION.angleTo(XR_TO_GOURCE_ROTATION.clone().invert())).toBeLessThan(1e-9)
  })

  it('converts natural physical movement directions correctly', () => {
    // Move forward/back, sideways, vertically in WebXR tracking space.
    close(xrVectorToGource(new THREE.Vector3(0, 0, -1)), new THREE.Vector3(0, 1, 0))
    close(xrVectorToGource(new THREE.Vector3(0, 0, 1)), new THREE.Vector3(0, -1, 0))
    close(xrVectorToGource(new THREE.Vector3(1, 0, 0)), new THREE.Vector3(1, 0, 0))
    close(xrVectorToGource(new THREE.Vector3(-1, 0, 0)), new THREE.Vector3(-1, 0, 0))
    close(xrVectorToGource(new THREE.Vector3(0, 1, 0)), new THREE.Vector3(0, 0, 1))
    close(xrVectorToGource(new THREE.Vector3(0, -1, 0)), new THREE.Vector3(0, 0, -1))
  })

  it('round-trips positions and rotations between frames', () => {
    const samples = [
      new THREE.Vector3(1.2, 3.4, -5.6),
      new THREE.Vector3(-0.3, 0, 2.1),
      new THREE.Vector3(0, 1.6, 0),
    ]
    for (const sample of samples) {
      close(gourceVectorToXr(xrVectorToGource(sample)), sample)
    }
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, -0.7, 1.1, 'YXZ'))
    const inGource = xrQuaternionToGource(q)
    const back = gourceQuaternionToXr(inGource)
    expect(back.angleTo(q)).toBeLessThan(1e-6)
    expect(inGource.length()).toBeCloseTo(1, 12)
  })

  it('maps looking left/right, up/down and tilting the head without Euler loss', () => {
    const identity = new THREE.Quaternion()
    const left = new THREE.Quaternion().setFromAxisAngle(XR_UP, Math.PI / 2)
    const right = new THREE.Quaternion().setFromAxisAngle(XR_UP, -Math.PI / 2)
    const up = new THREE.Quaternion().setFromAxisAngle(XR_RIGHT, Math.PI / 4)
    const down = new THREE.Quaternion().setFromAxisAngle(XR_RIGHT, -Math.PI / 4)
    const roll = new THREE.Quaternion().setFromAxisAngle(XR_FORWARD, 0.6)

    const forward = xrForwardInGource(identity)
    close(forward, new THREE.Vector3(0, 1, 0))

    const leftForward = xrForwardInGource(left)
    const rightForward = xrForwardInGource(right)
    expect(leftForward.x).toBeCloseTo(-1, 6)
    expect(rightForward.x).toBeCloseTo(1, 6)

    const upForward = xrForwardInGource(up)
    const downForward = xrForwardInGource(down)
    expect(upForward.z).toBeGreaterThan(0)
    expect(downForward.z).toBeLessThan(0)
    expect(upForward.z).toBeCloseTo(-downForward.z, 6)

    const rolled = xrQuaternionToGource(roll)
    const rolledForward = new THREE.Vector3(0, 0, -1).applyQuaternion(rolled)
    // Rolling around the view direction leaves the forward direction unchanged
    // but rotates the camera's right/up axes.
    close(rolledForward, new THREE.Vector3(0, 1, 0))
    const rightInGource = new THREE.Vector3(1, 0, 0).applyQuaternion(rolled)
    expect(rightInGource.z).not.toBeCloseTo(0, 2)
  })

  it('scales and yaws tracking displacements into Gource', () => {
    const delta = new THREE.Vector3(1, 0, -2) // right 1, forward 2, up 0
    close(xrDisplacementToGource(delta, 1, 0), new THREE.Vector3(1, 2, 0))
    close(xrDisplacementToGource(delta, 2, 0), new THREE.Vector3(2, 4, 0))
    close(
      xrDisplacementToGource(delta, 1, Math.PI / 2),
      new THREE.Vector3(-2, 1, 0),
    )
  })

  it('computes yaw to face a target and builds Gource yaw quaternions', () => {
    const identity = new THREE.Quaternion()
    // At origin with physical forward mapped to Gource +Y, target at +X needs -90° yaw.
    const yaw = yawToFaceTarget(identity, { x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 })
    expect(yaw).toBeCloseTo(-Math.PI / 2, 6)
    const q = yawQuaternion(yaw)
    const forward = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(forward.x).toBeCloseTo(1, 6)
    expect(forward.y).toBeCloseTo(0, 6)
  })
})
