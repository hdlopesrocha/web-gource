import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  XrLocomotion,
  boundedFloorPolygon,
  clampXrBoundaryMargin,
  clampXrBoundaryRadius,
  clampXrMovementScale,
  clampXrMovementSensitivity,
  evaluateBoundary,
  virtualBoundaryCircle,
  type XrPose,
} from '../src/render/xr-locomotion'

function pose(x = 0, y = 1.6, z = 0, orientation = new THREE.Quaternion()): XrPose {
  return {
    position: new THREE.Vector3(x, y, z),
    orientation: orientation.clone(),
    emulatedPosition: false,
  }
}

describe('XrLocomotion', () => {
  it('calibrates an origin and maps physical displacement 1:1 by default', () => {
    const locomotion = new XrLocomotion()
    const originPose = pose(0, 1.6, 0)
    locomotion.calibrate(originPose, { x: 0, y: -1.2, z: 1.6 }, 0, 1)
    expect(locomotion.calibrated).toBe(true)
    expect(locomotion.originPosition.equals(originPose.position)).toBe(true)
    expect(locomotion.originOrientation.equals(originPose.orientation)).toBe(true)

    const rigStart = locomotion.rigPosition.clone()
    const cameraStart = locomotion.cameraPosition(originPose.position)
    expect(cameraStart.x).toBeCloseTo(0, 6)
    expect(cameraStart.y).toBeCloseTo(-1.2, 6)
    expect(cameraStart.z).toBeCloseTo(1.6, 6)

    // Physical step: 1 m forward (-Z XR), 0.5 m right (+X), 0.2 m up (+Y).
    const moved = pose(0.5, 1.8, -1)
    locomotion.update(moved, 1)
    const cameraMoved = locomotion.cameraPosition(moved.position)
    // Forward (-Z) maps to +Y; right (+X) to +X; up (+Y) to +Z.
    expect(cameraMoved.x).toBeCloseTo(cameraStart.x + 0.5, 6)
    expect(cameraMoved.y).toBeCloseTo(cameraStart.y + 1, 6)
    expect(cameraMoved.z).toBeCloseTo(cameraStart.z + 0.2, 6)
    // At 1:1 the player rig itself does not move; the tracked pose does.
    expect(locomotion.rigPosition.distanceTo(rigStart)).toBeLessThan(1e-9)
  })

  it('anchors the reference floor origin to the walking plane without an offset', () => {
    const locomotion = new XrLocomotion()
    const originPose = pose(0.2, 1.6, -0.1)
    locomotion.anchor(originPose, { x: 0, y: 0, z: 0 }, 0, 1)
    const camera = locomotion.cameraPosition(originPose.position)
    // Reference floor origin maps to scene floor origin; initial pose maps to
    // Gource (x, -z, y) with the eye above the walking plane.
    expect(camera.x).toBeCloseTo(0.2, 6)
    expect(camera.y).toBeCloseTo(0.1, 6)
    expect(camera.z).toBeCloseTo(1.6, 6)
    expect(locomotion.rigPosition.length()).toBeLessThan(1e-9)

    const moved = pose(0.2, 1.6, -1.1)
    locomotion.update(moved, 1)
    const movedCamera = locomotion.cameraPosition(moved.position)
    expect(movedCamera.y - camera.y).toBeCloseTo(1, 6)
    expect(locomotion.rigPosition.length()).toBeLessThan(1e-9)
  })

  it('applies movement scale to the rig while keeping the local head pose untouched', () => {
    const locomotion = new XrLocomotion()
    const originPose = pose()
    locomotion.calibrate(originPose, { x: 0, y: 0, z: 1.6 }, 0, 2)
    const moved = pose(0, 1.6, -1) // 1 m forward
    locomotion.update(moved, 2)
    // Camera world displacement is 2 m (scale 2 × physical 1 m).
    const camera = locomotion.cameraPosition(moved.position)
    expect(camera.y).toBeCloseTo(2, 6)
    // Rig carries the extra displacement (+1 m Gource +Y).
    expect(locomotion.rigPosition.y).toBeCloseTo(1, 6)
    // Input pose object is never modified.
    expect(moved.position.z).toBe(-1)
  })

  it('rebases on scale change so the view never jumps', () => {
    const locomotion = new XrLocomotion()
    locomotion.calibrate(pose(), { x: 0, y: 0, z: 1.6 }, 0, 1)
    const moved = pose(0.2, 1.6, -0.5)
    locomotion.update(moved, 1)
    const cameraBefore = locomotion.cameraPosition(moved.position)
    locomotion.update(moved, 3)
    const cameraAfter = locomotion.cameraPosition(moved.position)
    expect(cameraAfter.distanceTo(cameraBefore)).toBeLessThan(1e-9)
    // Subsequent movement uses the new scale from the rebased origin.
    const next = pose(0.2, 1.6, -1.0)
    locomotion.update(next, 3)
    const nextCamera = locomotion.cameraPosition(next.position)
    expect(nextCamera.y - cameraAfter.y).toBeCloseTo(0.5 * 3, 6)
  })

  it('recalibrates without moving the camera and keeps head orientation untouched', () => {
    const locomotion = new XrLocomotion()
    locomotion.calibrate(pose(), { x: 0, y: 0, z: 1.6 }, 0, 1)
    const moved = pose(0.3, 1.5, -0.4)
    locomotion.update(moved, 1)
    const cameraBefore = locomotion.cameraPosition(moved.position)
    const rigBefore = locomotion.rigPosition.clone()
    expect(locomotion.recalibrate(moved)).toBe(true)
    const cameraAfter = locomotion.cameraPosition(moved.position)
    expect(cameraAfter.distanceTo(cameraBefore)).toBeLessThan(1e-9)
    expect(locomotion.rigPosition.distanceTo(rigBefore)).toBeLessThan(1e-9)
    expect(locomotion.originPosition.equals(moved.position)).toBe(true)
    // Moving after recalibration is measured from the new origin.
    const next = pose(0.3, 1.5, -0.6)
    locomotion.update(next, 1)
    expect(locomotion.cameraPosition(next.position).y - cameraAfter.y).toBeCloseTo(0.2, 6)
  })

  it('recenters to a camera placement and faces the target by yaw only', () => {
    const locomotion = new XrLocomotion()
    const orientation = new THREE.Quaternion()
    const currentPose = pose(0.4, 1.6, -0.2, orientation)
    locomotion.recenter(currentPose, { x: 0, y: -1.2, z: 1.6 }, { x: 0, y: 0, z: 0.75 }, 1)
    const camera = locomotion.cameraPosition(currentPose.position)
    expect(camera.x).toBeCloseTo(0, 6)
    expect(camera.y).toBeCloseTo(-1.2, 6)
    expect(camera.z).toBeCloseTo(1.6, 6)
    // Forward (+Y) faces the target direction (+Y).
    expect(locomotion.yawRadians).toBeCloseTo(0, 6)
    // Pitch/roll of the tracked orientation are never replaced or altered.
    expect(locomotion.lastPose.orientation.angleTo(orientation)).toBeLessThan(1e-9)

    // A second recenter with a sideways target rotates yaw but not the local pose.
    const yawOrientation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.3)
    locomotion.recenter(pose(0, 1.6, 0, yawOrientation), { x: 0, y: -1.2, z: 1.6 }, { x: 1, y: -1.2, z: 1.6 }, 1)
    expect(locomotion.lastPose.orientation.angleTo(yawOrientation)).toBeLessThan(1e-6)
  })

  it('maps floor boundary points into the scene around the player', () => {
    const locomotion = new XrLocomotion()
    locomotion.calibrate(pose(0, 1.6, 0), { x: 0, y: -1.2, z: 1.6 }, 0, 1)
    const point = locomotion.xrFloorPointToScene({ x: 1, z: -2 }, 0.02)
    // Scene x is offset by rig base x/y computed during calibration. The
    // relative transform is what matters: rotation + translation from rig.
    const expected = new THREE.Vector3(1, 0, -2)
      .applyQuaternion(locomotion.rigQuaternion)
      .add(locomotion.rigPosition)
    expected.z = 0.02
    expect(point.distanceTo(expected)).toBeLessThan(1e-6)
  })
})

describe('play-area boundaries', () => {
  it('reads bounded-floor polygon geometry and rejects invalid bounds', () => {
    const square = {
      boundsGeometry: [
        { position: { x: -1, y: 0, z: -1 } },
        { position: { x: 1, y: 0, z: -1 } },
        { position: { x: 1, y: 0, z: 1 } },
        { position: { x: -1, y: 0, z: 1 } },
      ],
    }
    expect(boundedFloorPolygon(square)).toEqual([
      { x: -1, z: -1 },
      { x: 1, z: -1 },
      { x: 1, z: 1 },
      { x: -1, z: 1 },
    ])
    expect(boundedFloorPolygon({ boundsGeometry: [] })).toEqual([])
    expect(boundedFloorPolygon(null)).toEqual([])
  })

  it('builds a user-defined virtual circle boundary', () => {
    const circle = virtualBoundaryCircle({ x: 0.5, z: -0.25 }, 2, 16)
    expect(circle).toHaveLength(16)
    for (const point of circle) {
      expect(Math.hypot(point.x - 0.5, point.z + 0.25)).toBeCloseTo(2, 6)
    }
  })

  it('evaluates inside, near and outside positions against a polygon', () => {
    const square = [
      { x: -1, z: -1 },
      { x: 1, z: -1 },
      { x: 1, z: 1 },
      { x: -1, z: 1 },
    ]
    const inside = evaluateBoundary({ x: 0, z: 0 }, square, 0.3)
    expect(inside.inside).toBe(true)
    expect(inside.warning).toBe('none')
    expect(inside.distance).toBeCloseTo(1, 6)

    const near = evaluateBoundary({ x: 0.85, z: 0 }, square, 0.3)
    expect(near.inside).toBe(true)
    expect(near.warning).toBe('near')
    expect(near.distance).toBeCloseTo(0.15, 6)

    const outside = evaluateBoundary({ x: 1.4, z: 0 }, square, 0.3)
    expect(outside.inside).toBe(false)
    expect(outside.warning).toBe('outside')
    expect(outside.distance).toBeCloseTo(0.4, 6)

    const none = evaluateBoundary({ x: 10, z: 10 }, [], 0.3)
    expect(none.warning).toBe('none')
    expect(none.distance).toBe(Number.POSITIVE_INFINITY)
  })

  it('clamps movement and boundary settings to safe ranges', () => {
    expect(clampXrMovementScale(Number.NaN)).toBe(1)
    expect(clampXrMovementScale(0)).toBe(0.25)
    expect(clampXrMovementScale(100)).toBe(8)
    expect(clampXrMovementSensitivity(-1)).toBe(0.25)
    expect(clampXrMovementSensitivity(99)).toBe(3)
    expect(clampXrBoundaryRadius(0)).toBe(0.5)
    expect(clampXrBoundaryRadius(100)).toBe(10)
    expect(clampXrBoundaryMargin(-5)).toBe(0)
    expect(clampXrBoundaryMargin(50)).toBe(2)
  })
})
