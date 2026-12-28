// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  XR_AR_OPTIONAL_FEATURES,
  XR_BOUNDARY_FLOOR_Z,
  XR_CAMERA_FAR,
  XR_CAMERA_NEAR,
  XR_OPTIONAL_FEATURES,
  XR_PLAYER_STANDOFF,
  XR_REQUIRED_FEATURES,
  XR_TABLE_HEIGHT,
  XR_TO_GOURCE_ROTATION,
  XR_VIEW_DEFAULT_HEIGHT,
  XrSession,
  isArSupported,
  isXrSupported,
  type XrFrameLike,
  type XrReferenceSpaceLike,
  type XrSessionLike,
  type XrSystemLike,
  type XrViewerPoseLike,
} from '../src/render/xr'
import { store } from '../src/state/store'

/**
 * Native WebXR lifecycle, tracking, locomotion and boundary tests.
 *
 * There is no headset or WebGL in jsdom, so `navigator.xr`, the session,
 * reference spaces, XR frames and Three's WebXR manager are faked. The tests
 * verify the real logic: capability detection, reference-space selection and
 * fallback, viewer-pose consumption, 6DoF locomotion, calibration, tracking
 * loss/recovery, reference resets, boundary warnings, session teardown and
 * complete state restoration. Hardware rendering cannot be verified here.
 */

type Listener = (event?: unknown) => void

interface FakeReferenceSpace extends XrReferenceSpaceLike {
  type: string
  boundsGeometry?: unknown[]
  listeners: Set<Listener>
  fireReset(): void
}

function fakeReferenceSpace(
  type: string,
  options: { bounds?: Array<{ x: number; z: number }> } = {},
): FakeReferenceSpace {
  const listeners = new Set<Listener>()
  const space: FakeReferenceSpace = {
    type,
    listeners,
    addEventListener: vi.fn((event: string, listener: Listener) => {
      if (event === 'reset') listeners.add(listener)
    }),
    removeEventListener: vi.fn((event: string, listener: Listener) => {
      if (event === 'reset') listeners.delete(listener)
    }),
    fireReset() {
      for (const listener of [...listeners]) listener()
    },
  }
  if (options.bounds) {
    space.boundsGeometry = options.bounds.map((point) => ({
      position: { x: point.x, y: 0, z: point.z, w: 1 },
    }))
  }
  return space
}

interface FakeSessionResult {
  session: XrSessionLike
  listeners: Map<string, Set<Listener>>
  spaces: Map<string, FakeReferenceSpace>
  requests: string[]
  fire(type: string, event?: unknown): void
  setVisibility(state: 'visible' | 'hidden'): void
  end: ReturnType<typeof vi.fn>
}

function fakeSession(
  options: {
    supportedSpaces?: string[]
    rejectAll?: boolean
    bounds?: Array<{ x: number; z: number }>
    endThrows?: boolean
  } = {},
): FakeSessionResult {
  const listeners = new Map<string, Set<Listener>>()
  const spaces = new Map<string, FakeReferenceSpace>()
  const requests: string[] = []
  const supported = options.supportedSpaces ?? ['local-floor', 'local', 'unbounded']
  for (const type of supported) {
    spaces.set(
      type,
      fakeReferenceSpace(type, type === 'bounded-floor' ? { bounds: options.bounds ?? [] } : {}),
    )
  }
  if (options.bounds && !spaces.has('bounded-floor')) {
    spaces.set('bounded-floor', fakeReferenceSpace('bounded-floor', { bounds: options.bounds }))
  }
  const requestReferenceSpace = vi.fn(async (type: string) => {
    requests.push(type)
    if (options.rejectAll) throw Object.assign(new Error(`no ${type}`), { name: 'NotSupportedError' })
    const space = spaces.get(type)
    if (!space) throw Object.assign(new Error(`no ${type}`), { name: 'NotSupportedError' })
    return space
  })
  const end = vi.fn(async () => {
    if (options.endThrows) throw new Error('end failed')
    for (const listener of [...(listeners.get('end') ?? [])]) listener()
  })
  const addEventListener = vi.fn((type: string, listener: Listener) => {
    let set = listeners.get(type)
    if (!set) {
      set = new Set()
      listeners.set(type, set)
    }
    set.add(listener)
  })
  const removeEventListener = vi.fn((type: string, listener: Listener) => {
    listeners.get(type)?.delete(listener)
  })
  const session: XrSessionLike = {
    addEventListener,
    removeEventListener,
    end,
    requestReferenceSpace,
    visibilityState: 'visible',
  }
  return {
    session,
    listeners,
    spaces,
    requests,
    end,
    fire(type, event) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event)
    },
    setVisibility(state) {
      ;(session as { visibilityState?: string }).visibilityState = state
      this.fire('visibilitychange')
    },
  }
}

interface FakePoseOptions {
  emulatedPosition?: boolean
}

function viewerPose(
  x: number,
  y: number,
  z: number,
  quaternion = new THREE.Quaternion(),
  options: FakePoseOptions = {},
): XrViewerPoseLike {
  return {
    transform: {
      position: { x, y, z, w: 1 },
      orientation: { x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w },
    },
    emulatedPosition: options.emulatedPosition === true,
  }
}

function fakeFrame(initialPose: XrViewerPoseLike | null = null) {
  let currentPose = initialPose
  const getViewerPose = vi.fn((_space: XrReferenceSpaceLike): XrViewerPoseLike | null => currentPose)
  return {
    frame: { getViewerPose } as XrFrameLike,
    getViewerPose,
    setPose(pose: XrViewerPoseLike | null) {
      currentPose = pose
    },
  }
}

function fakeRenderer() {
  const xr = {
    enabled: false,
    isPresenting: false,
    setReferenceSpaceType: vi.fn(),
    setSession: vi.fn(async (_session: unknown): Promise<void> => undefined),
    getReferenceSpace: vi.fn((): XrReferenceSpaceLike | null => null),
    setReferenceSpace: vi.fn(),
  }
  return { xr }
}

function fakeXr(session: XrSessionLike, supported = true): XrSystemLike {
  return {
    isSessionSupported: vi.fn(async () => supported),
    requestSession: vi.fn(async () => session),
  }
}

function makeFraming() {
  const root = new THREE.Group()
  root.position.set(0.5, -0.5, 0.25)
  const rig = new THREE.Group()
  rig.position.set(1, 2, 3)
  const scene = new THREE.Group()
  scene.add(rig)
  const camera = new THREE.PerspectiveCamera(45, 1.7, 0.4, 1234)
  camera.position.set(4, 5, 6)
  camera.quaternion.setFromEuler(new THREE.Euler(0.1, 0.2, 0.3))
  camera.up.set(0, 0, 1)
  return {
    rig,
    scene,
    camera,
    root,
    bounds: () => ({ center: { x: 10, y: -5, z: 0 }, radius: 20 }),
  }
}

/** Simulate Three's per-frame camera local pose from the XR frame. */
function applyCameraLocal(camera: THREE.Camera, pose: XrViewerPoseLike): void {
  const p = pose.transform.position
  const q = pose.transform.orientation
  camera.position.set(p.x, p.y, p.z)
  camera.quaternion.set(q.x, q.y, q.z, q.w)
  camera.updateMatrixWorld(true)
}

function cameraWorld(camera: THREE.Camera, rig: THREE.Object3D, pose: XrViewerPoseLike): {
  position: THREE.Vector3
  quaternion: THREE.Quaternion
} {
  const p = pose.transform.position
  const q = pose.transform.orientation
  const localQ = new THREE.Quaternion(q.x, q.y, q.z, q.w)
  rig.updateMatrixWorld(true)
  return {
    position: new THREE.Vector3(p.x, p.y, p.z).applyQuaternion(rig.quaternion).add(rig.position),
    quaternion: rig.quaternion.clone().multiply(localQ),
    // Keep the camera helper exercised: local pose remains whatever Three set.
    ...(camera ? {} : {}),
  }
}

const identity = new THREE.Quaternion()

beforeEach(() => {
  store.ui.xrSupported = false
  store.ui.xrArSupported = false
  store.ui.xrActive = false
  store.ui.xrMode = null
  store.ui.xrError = null
  store.ui.xrTracking = 'unavailable'
  store.ui.xrTrackingMessage = ''
  store.ui.xrReferenceSpace = null
  store.ui.xrCalibrated = false
  store.ui.xrHasBoundedFloor = false
  store.ui.xrBoundarySource = 'none'
  store.ui.xrBoundaryWarning = 'none'
  store.ui.xrBoundaryDistance = null
})

describe('WebXR capability detection', () => {
  it('reports unsupported when navigator.xr is missing', async () => {
    const nav = navigator as unknown as { xr?: unknown }
    const had = 'xr' in nav
    const previous = nav.xr
    delete nav.xr
    try {
      expect(await isXrSupported()).toBe(false)
      expect(await isArSupported()).toBe(false)
    } finally {
      if (had) nav.xr = previous
    }
    expect(await isXrSupported(null)).toBe(false)
    expect(await isArSupported(null)).toBe(false)
  })

  it('probes immersive-vr and immersive-ar independently', async () => {
    const xr: XrSystemLike = {
      isSessionSupported: vi.fn(async (mode: string) => mode === 'immersive-ar'),
      requestSession: vi.fn(),
    }
    expect(await isXrSupported(xr)).toBe(false)
    expect(await isArSupported(xr)).toBe(true)
    expect(xr.isSessionSupported).toHaveBeenCalledWith('immersive-vr')
    expect(xr.isSessionSupported).toHaveBeenCalledWith('immersive-ar')
  })

  it('treats isSessionSupported rejections as unsupported', async () => {
    const xr: XrSystemLike = {
      isSessionSupported: vi.fn(async () => {
        throw new Error('no immersive device')
      }),
      requestSession: vi.fn(),
    }
    expect(await isXrSupported(xr)).toBe(false)
    expect(await isArSupported(xr)).toBe(false)
  })
})

describe('XrSession lifecycle and reference spaces', () => {
  it('requests immersive-vr, prefers local-floor and reads bounded-floor bounds', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ bounds: [{ x: -1, z: -1 }, { x: 1, z: -1 }, { x: 1, z: 1 }, { x: -1, z: 1 }] })
    const xr = fakeXr(fake.session)
    const framing = makeFraming()
    const controller = new XrSession({ renderer, xr, framing })

    await controller.enter()

    expect(xr.requestSession).toHaveBeenCalledWith('immersive-vr', {
      requiredFeatures: [...XR_REQUIRED_FEATURES],
      optionalFeatures: [...XR_OPTIONAL_FEATURES],
    })
    // Probes in preference order: local-floor selected, bounded-floor queried for bounds.
    expect(fake.requests.slice(0, 2)).toEqual(['local-floor', 'bounded-floor'])
    expect(renderer.xr.enabled).toBe(true)
    expect(renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith('local-floor')
    expect(renderer.xr.setSession).toHaveBeenCalledWith(fake.session)
    expect(renderer.xr.setReferenceSpace).toHaveBeenCalledWith(fake.spaces.get('local-floor'))
    expect(controller.active).toBe(true)
    expect(controller.mode).toBe('vr')
    expect(controller.activeReferenceSpaceType).toBe('local-floor')
    expect(controller.hasBoundedFloor).toBe(true)
    expect(store.ui.xrActive).toBe(true)
    expect(store.ui.xrMode).toBe('vr')
    expect(store.ui.xrReferenceSpace).toBe('local-floor')
    expect(store.ui.xrHasBoundedFloor).toBe(true)
    expect(store.ui.xrTracking).toBe('starting')
    expect(store.ui.xrError).toBeNull()

    // Repository plane framing: Z-up root centred on the walking/floor plane,
    // camera parented to a separate rig.
    const scale = 1.5 / 40
    expect(framing.camera.parent).toBe(framing.rig)
    expect(framing.rig.parent).toBe(framing.scene)
    expect(framing.root.scale.x).toBeCloseTo(scale, 6)
    expect(framing.root.position.x).toBeCloseTo(-10 * scale, 6)
    expect(framing.root.position.y).toBeCloseTo(5 * scale + XR_PLAYER_STANDOFF, 6)
    expect(framing.root.position.z).toBeCloseTo(XR_TABLE_HEIGHT, 6)
    expect(XR_TABLE_HEIGHT).toBe(1)
    expect(framing.camera.near).toBe(XR_CAMERA_NEAR)
    expect(framing.camera.far).toBe(XR_CAMERA_FAR)
  })

  it('requests immersive-ar with floor-preferred AR spaces and switches mode', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ supportedSpaces: ['local', 'local-floor'] })
    const xr = fakeXr(fake.session)
    const framing = makeFraming()
    const modes: ('vr' | 'ar' | null)[] = []
    const controller = new XrSession({
      renderer,
      xr,
      framing,
      onModeChange: (mode) => modes.push(mode),
    })

    await controller.enter('ar')

    expect(xr.requestSession).toHaveBeenCalledWith('immersive-ar', {
      requiredFeatures: [...XR_REQUIRED_FEATURES],
      optionalFeatures: [...XR_AR_OPTIONAL_FEATURES],
    })
    // Floor-relative spaces are preferred so the walking plane matches the floor.
    expect(fake.requests[0]).toBe('local-floor')
    expect(renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith('local-floor')
    expect(controller.mode).toBe('ar')
    expect(store.ui.xrMode).toBe('ar')
    expect(modes).toEqual(['ar'])

    fake.fire('end')
    expect(controller.mode).toBeNull()
    expect(store.ui.xrMode).toBeNull()
    expect(store.ui.xrActive).toBe(false)
    expect(store.ui.xrTracking).toBe('ended')
    expect(modes).toEqual(['ar', null])
  })

  it('falls back to local for AR when no floor-relative space is available', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ supportedSpaces: ['local'] })
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session) })
    await controller.enter('ar')
    expect(controller.activeReferenceSpaceType).toBe('local')
    expect(renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith('local')
  })

  it('falls back through reference spaces when local-floor is unavailable', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ supportedSpaces: ['local', 'unbounded'] })
    // local-floor and bounded-floor are not in supportedSpaces, so they reject.
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session) })

    await controller.enter('vr')

    expect(fake.requests.slice(0, 4)).toEqual(['local-floor', 'bounded-floor', 'local', 'bounded-floor'])
    expect(controller.activeReferenceSpaceType).toBe('local')
    expect(renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith('local')
    expect(store.ui.xrReferenceSpace).toBe('local')
    expect(store.ui.xrHasBoundedFloor).toBe(false)
  })

  it('uses unbounded when local-floor, bounded-floor and local are unavailable', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ supportedSpaces: ['unbounded'] })
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session) })
    await controller.enter('vr')
    expect(controller.activeReferenceSpaceType).toBe('unbounded')
    expect(renderer.xr.setReferenceSpaceType).toHaveBeenCalledWith('unbounded')
  })

  it('fails cleanly when no reference space is available', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession({ rejectAll: true })
    const framing = makeFraming()
    const originalRoot = framing.root.position.clone()
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session), framing })

    await controller.enter()

    expect(store.ui.xrError).toMatch(/reference space/i)
    expect(controller.active).toBe(false)
    expect(store.ui.xrActive).toBe(false)
    expect(store.ui.xrMode).toBeNull()
    expect(renderer.xr.setSession).not.toHaveBeenCalled()
    expect(renderer.xr.enabled).toBe(false)
    expect(fake.end).toHaveBeenCalled()
    expect(framing.root.position.equals(originalRoot)).toBe(true)
    expect(framing.camera.parent).toBeNull()
  })

  it('reports permission denial, missing WebXR and AR wording without partial state', async () => {
    const renderer = fakeRenderer()
    const denied = Object.assign(new Error('denied'), { name: 'NotAllowedError' })
    const xr: XrSystemLike = {
      isSessionSupported: async () => true,
      requestSession: async () => {
        throw denied
      },
    }
    const controller = new XrSession({ renderer, xr })
    await controller.enter()
    expect(store.ui.xrError).toMatch(/denied/i)
    expect(store.ui.xrActive).toBe(false)
    expect(controller.active).toBe(false)
    expect(store.ui.xrTracking).toBe('ready')

    const noXr = new XrSession({ renderer, xr: null })
    await noXr.enter('ar')
    expect(store.ui.xrError).toMatch(/Immersive AR is not available/i)
    expect(store.ui.xrTracking).toBe('unavailable')

    const deniedAr = new XrSession({ renderer, xr })
    await deniedAr.enter('ar')
    expect(store.ui.xrError).toMatch(/AR access was denied/i)
  })

  it('restores every transform, camera state and renderer flag when the session ends', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession()
    const framing = makeFraming()
    const { rig, scene, camera, root } = framing
    const original = {
      rigPos: rig.position.clone(),
      rigQuat: rig.quaternion.clone(),
      rootPos: root.position.clone(),
      rootQuat: root.quaternion.clone(),
      rootScale: root.scale.clone(),
      camPos: camera.position.clone(),
      camQuat: camera.quaternion.clone(),
      camUp: camera.up.clone(),
      near: camera.near,
      far: camera.far,
      fov: camera.fov,
      aspect: camera.aspect,
      zoom: camera.zoom,
    }
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session), framing })

    await controller.enter()
    expect(rig.parent).toBe(scene)
    expect(camera.parent).toBe(rig)
    expect(camera.near).toBe(XR_CAMERA_NEAR)

    fake.fire('end')

    expect(store.ui.xrActive).toBe(false)
    expect(store.ui.xrTracking).toBe('ended')
    expect(store.ui.xrMode).toBeNull()
    expect(store.ui.xrCalibrated).toBe(false)
    expect(renderer.xr.enabled).toBe(false)
    expect(camera.parent).toBeNull()
    expect(camera.position.distanceTo(original.camPos)).toBeLessThan(1e-9)
    expect(camera.quaternion.angleTo(original.camQuat)).toBeLessThan(1e-6)
    expect(camera.up.distanceTo(original.camUp)).toBeLessThan(1e-9)
    expect(camera.near).toBe(original.near)
    expect(camera.far).toBe(original.far)
    expect(camera.fov).toBe(original.fov)
    expect(camera.aspect).toBe(original.aspect)
    expect(camera.zoom).toBe(original.zoom)
    expect(root.position.distanceTo(original.rootPos)).toBeLessThan(1e-9)
    expect(root.scale.distanceTo(original.rootScale)).toBeLessThan(1e-9)
    expect(root.quaternion.angleTo(original.rootQuat)).toBeLessThan(1e-9)
    expect(rig.position.distanceTo(original.rigPos)).toBeLessThan(1e-9)
    expect(rig.quaternion.angleTo(original.rigQuat)).toBeLessThan(1e-9)
    // Listeners are removed from both the session and reference spaces.
    for (const set of fake.listeners.values()) expect(set.size).toBe(0)
    for (const space of fake.spaces.values()) expect(space.listeners.size).toBe(0)
  })

  it('rolls back when setSession itself fails', async () => {
    const renderer = fakeRenderer()
    renderer.xr.setSession.mockImplementation(async () => {
      throw new Error('attach failed')
    })
    const fake = fakeSession()
    const framing = makeFraming()
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session), framing })

    await controller.enter()

    expect(store.ui.xrError).toMatch(/attach failed/i)
    expect(store.ui.xrActive).toBe(false)
    expect(store.ui.xrMode).toBeNull()
    expect(renderer.xr.enabled).toBe(false)
    expect(framing.camera.parent).toBeNull()
    expect(framing.root.scale.x).toBe(1)
    expect(fake.end).toHaveBeenCalled()
  })

  it('ignores further enters after dispose and removes its listeners', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession()
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session) })

    await controller.enter()
    controller.dispose()
    expect(store.ui.xrActive).toBe(false)
    expect(controller.active).toBe(false)
    for (const set of fake.listeners.values()) expect(set.size).toBe(0)

    await controller.enter()
    expect(renderer.xr.setSession).toHaveBeenCalledTimes(1)
  })

  it('relays a controller select and detaches the listener on exit', async () => {
    const renderer = fakeRenderer()
    const fake = fakeSession()
    const onSelect = vi.fn()
    const controller = new XrSession({ renderer, xr: fakeXr(fake.session), onSelect })

    await controller.enter()
    expect(fake.listeners.get('select')?.size).toBe(1)
    fake.fire('select')
    expect(onSelect).toHaveBeenCalledTimes(1)

    await controller.exit()
    expect(fake.listeners.get('select')?.size ?? 0).toBe(0)
    fake.fire('select')
    expect(onSelect).toHaveBeenCalledTimes(1)
  })
})

describe('native 6DoF tracking and physical locomotion', () => {
  async function activeSession(
    options: {
      view?: () => 'origin' | 'top' | 'gource'
      movementScale?: () => number
      movementSensitivity?: () => number
      bounds?: Array<{ x: number; z: number }>
      showBoundary?: () => boolean
      virtualBoundaryRadius?: () => number
      boundaryWarningMargin?: () => number
      supportBounded?: boolean
    } = {},
  ) {
    const renderer = fakeRenderer()
    const fake = fakeSession({
      supportedSpaces: options.supportBounded ? ['local-floor', 'bounded-floor'] : ['local-floor', 'local'],
      bounds: options.bounds,
    })
    const framing = makeFraming()
    const controller = new XrSession({
      renderer,
      xr: fakeXr(fake.session),
      framing,
      view: options.view,
      movementScale: options.movementScale,
      movementSensitivity: options.movementSensitivity,
      showBoundary: options.showBoundary,
      virtualBoundaryRadius: options.virtualBoundaryRadius,
      boundaryWarningMargin: options.boundaryWarningMargin,
    })
    await controller.enter()
    const tracker = fakeFrame(viewerPose(0, 1.6, 0))
    return { controller, renderer, fake, framing, tracker }
  }

  it('samples the real viewer pose from the current XRFrame and reports tracking', async () => {
    const { controller, framing, tracker, fake } = await activeSession()
    const pose = viewerPose(0, 1.6, 0)
    tracker.setPose(pose)
    // Simulate Three having posed the camera locally from the same XR pose.
    applyCameraLocal(framing.camera, pose)
    const localBefore = framing.camera.position.clone()

    expect(controller.updateTracking(tracker.frame, 1 / 90)).toBe(true)

    expect(tracker.getViewerPose).toHaveBeenCalledWith(fake.spaces.get('local-floor'))
    expect(store.ui.xrTracking).toBe('tracking')
    expect(store.ui.xrTrackingMessage).toContain('6DoF')
    expect(store.ui.xrCalibrated).toBe(true)
    expect(store.ui.xrReferenceSpace).toBe('local-floor')
    expect(controller.locomotion.calibrated).toBe(true)
    // The headset camera's local pose is never modified by the session.
    expect(framing.camera.position.distanceTo(localBefore)).toBeLessThan(1e-9)
    expect(framing.camera.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-9)
    // Initial calibration anchors the reference floor origin at the Gource
    // walking-plane origin; the pose supplies the real eye height above it.
    const world = cameraWorld(framing.camera, framing.rig, pose)
    expect(world.position.x).toBeCloseTo(0, 5)
    expect(world.position.y).toBeCloseTo(0, 5)
    expect(world.position.z).toBeCloseTo(1.6, 5)
    expect(framing.rig.position.length()).toBeLessThan(1e-9)
    expect(framing.rig.quaternion.angleTo(XR_TO_GOURCE_ROTATION)).toBeLessThan(1e-9)
  })

  it('maps walking forward/back, sideways, vertically and full head rotation', async () => {
    const { controller, framing, tracker } = await activeSession({ view: () => 'origin' })
    const origin = viewerPose(0, 1.6, 0)
    tracker.setPose(origin)
    controller.updateTracking(tracker.frame)
    const start = cameraWorld(framing.camera, framing.rig, origin)

    // 0.5 m right, 1 m forward, 0.2 m up, with yaw, pitch and roll.
    const orientation = new THREE.Quaternion()
      .setFromEuler(new THREE.Euler(0.35, -0.6, 0.25, 'YXZ'))
    const moved = viewerPose(0.5, 1.8, -1, orientation)
    tracker.setPose(moved)
    applyCameraLocal(framing.camera, moved)
    const localAfter = framing.camera.position.clone()
    controller.updateTracking(tracker.frame)

    // Camera local pose is still exactly what the runtime supplied.
    expect(framing.camera.position.x).toBeCloseTo(0.5, 9)
    expect(framing.camera.position.y).toBeCloseTo(1.8, 9)
    expect(framing.camera.position.z).toBeCloseTo(-1, 9)
    expect(localAfter.x).toBeCloseTo(0.5, 9)

    const end = cameraWorld(framing.camera, framing.rig, moved)
    expect(end.position.x - start.position.x).toBeCloseTo(0.5, 5)
    expect(end.position.y - start.position.y).toBeCloseTo(1, 5)
    expect(end.position.z - start.position.z).toBeCloseTo(0.2, 5)
    // Full quaternion (including roll) is preserved, not locked to the horizon.
    const localQ = new THREE.Quaternion().set(
      orientation.x,
      orientation.y,
      orientation.z,
      orientation.w,
    )
    expect(end.quaternion.angleTo(start.quaternion.clone().multiply(localQ))).toBeLessThan(1e-6)
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(end.quaternion)
    expect(Math.abs(up.x) + Math.abs(up.y)).toBeGreaterThan(0.05)
  })

  it('keeps the scene fixed in the walking plane while the user walks', async () => {
    const { controller, framing, tracker } = await activeSession({ view: () => 'origin' })
    const start = viewerPose(0, 1.6, 0)
    tracker.setPose(start)
    controller.updateTracking(tracker.frame)
    const fixedScenePoint = new THREE.Vector3(0.4, 0.3, 0)
    const rigMatrix = new THREE.Matrix4().compose(
      framing.rig.position,
      framing.rig.quaternion,
      framing.rig.scale,
    )
    const inverseRig = rigMatrix.clone().invert()
    const xrBefore = fixedScenePoint.clone().applyMatrix4(inverseRig)

    const walked = viewerPose(1.2, 1.6, -2.5)
    tracker.setPose(walked)
    controller.updateTracking(tracker.frame)
    framing.rig.updateMatrixWorld(true)
    const rigAfter = new THREE.Matrix4().compose(
      framing.rig.position,
      framing.rig.quaternion,
      framing.rig.scale,
    )
    const xrAfter = fixedScenePoint.clone().applyMatrix4(rigAfter.clone().invert())

    // The user's camera moved by the physical pose delta (forward -Z -> +Y),
    // while the virtual scene point keeps the exact same XR-world coordinates.
    expect(xrAfter.distanceTo(xrBefore)).toBeLessThan(1e-9)
    const cameraBefore = cameraWorld(framing.camera, framing.rig, start)
    const cameraAfter = cameraWorld(framing.camera, framing.rig, walked)
    expect(cameraAfter.position.x - cameraBefore.position.x).toBeCloseTo(1.2, 5)
    expect(cameraAfter.position.y - cameraBefore.position.y).toBeCloseTo(2.5, 5)
    // The repository plane stays fixed parallel to the walking plane at table height.
    expect(framing.root.position.z).toBeCloseTo(XR_TABLE_HEIGHT, 6)
  })

  it('applies movement scale and sensitivity and rebases continuously', async () => {
    let scale = 1
    const sensitivity = 2
    const { controller, framing, tracker } = await activeSession({
      movementScale: () => scale,
      movementSensitivity: () => sensitivity,
    })
    const origin = viewerPose(0, 1.6, 0)
    tracker.setPose(origin)
    controller.updateTracking(tracker.frame)
    const start = cameraWorld(framing.camera, framing.rig, origin)

    // Effective scale = 1 * 2 = 2.
    const first = viewerPose(0, 1.6, -1)
    tracker.setPose(first)
    controller.updateTracking(tracker.frame)
    const firstWorld = cameraWorld(framing.camera, framing.rig, first)
    expect(firstWorld.position.y - start.position.y).toBeCloseTo(2, 5)

    // Changing scale mid-session must not jump the view at the current pose.
    scale = 3 // effective 6
    controller.updateTracking(tracker.frame)
    const rebasedWorld = cameraWorld(framing.camera, framing.rig, first)
    expect(rebasedWorld.position.distanceTo(firstWorld.position)).toBeLessThan(1e-6)

    // Next metre of physical walking is now scaled 6×.
    const second = viewerPose(0, 1.6, -2)
    tracker.setPose(second)
    controller.updateTracking(tracker.frame)
    const secondWorld = cameraWorld(framing.camera, framing.rig, second)
    expect(secondWorld.position.y - rebasedWorld.position.y).toBeCloseTo(6, 5)
  })

  it('recalibrates without jumping and recenters the view on demand', async () => {
    const { controller, framing, tracker } = await activeSession({ view: () => 'gource' })
    const origin = viewerPose(0, 1.6, 0)
    tracker.setPose(origin)
    controller.updateTracking(tracker.frame)
    const start = cameraWorld(framing.camera, framing.rig, origin)

    const moved = viewerPose(0.4, 1.5, -0.6)
    tracker.setPose(moved)
    controller.updateTracking(tracker.frame)
    const beforeRecalibration = cameraWorld(framing.camera, framing.rig, moved)
    expect(controller.recalibrate()).toBe(true)
    const afterRecalibration = cameraWorld(framing.camera, framing.rig, moved)
    expect(afterRecalibration.position.distanceTo(beforeRecalibration.position)).toBeLessThan(1e-9)
    expect(controller.locomotion.originPosition.x).toBeCloseTo(0.4, 9)
    expect(controller.locomotion.originPosition.z).toBeCloseTo(-0.6, 9)

    // Subsequent movement is relative to the new origin.
    controller.updateTracking(tracker.frame)
    const next = viewerPose(0.4, 1.5, -1.0)
    tracker.setPose(next)
    controller.updateTracking(tracker.frame)
    const afterWalk = cameraWorld(framing.camera, framing.rig, next)
    expect(afterWalk.position.y - afterRecalibration.position.y).toBeCloseTo(0.4, 5)

    // Recenter view moves the player to the selected Gource preset placement.
    expect(controller.recenterView()).toBe(true)
    const recentered = cameraWorld(framing.camera, framing.rig, next)
    expect(start.position.y).toBeCloseTo(0, 4)
    expect(recentered.position.y).toBeCloseTo(0, 4)
    expect(recentered.position.x).toBeCloseTo(0, 4)
    expect(recentered.position.z).toBeCloseTo(1.5, 4)
    expect(controller.locomotion.originPosition.distanceTo(next.transform.position as unknown as THREE.Vector3)).toBeLessThan(1e-6)
  })

  it('dollies the player along the view direction without modifying the headset pose', async () => {
    const { controller, framing, tracker } = await activeSession({ view: () => 'origin' })
    const pose = viewerPose(0, 1.6, 0)
    tracker.setPose(pose)
    controller.updateTracking(tracker.frame)
    applyCameraLocal(framing.camera, pose)
    const before = cameraWorld(framing.camera, framing.rig, pose)
    expect(controller.dolly(1)).toBe(true)
    const after = cameraWorld(framing.camera, framing.rig, pose)
    // Forward in Gource is +Y; the dolly moves the anchor without touching local pose.
    expect(after.position.y - before.position.y).toBeCloseTo(1, 5)
    expect(framing.camera.position.z).toBeCloseTo(0, 9)
    expect(framing.camera.position.x).toBeCloseTo(0, 9)
  })

  it('changes view presets by repositioning the player anchor, not the head pose', async () => {
    const { controller, framing, tracker } = await activeSession({ view: () => 'gource' })
    const pose = viewerPose(0, 1.6, 0)
    tracker.setPose(pose)
    controller.updateTracking(tracker.frame)
    applyCameraLocal(framing.camera, pose)

    controller.setView('origin')
    const worldOrigin = cameraWorld(framing.camera, framing.rig, pose)
    expect(worldOrigin.position.x).toBeCloseTo(0, 5)
    expect(worldOrigin.position.y).toBeCloseTo(0, 5)
    expect(worldOrigin.position.z).toBeCloseTo(1.6, 5)
    // Local headset pose is still what Three set from the XR frame.
    expect(framing.camera.position.z).toBeCloseTo(0, 9)

    controller.setView('top')
    const worldTop = cameraWorld(framing.camera, framing.rig, pose)
    expect(worldTop.position.z).toBeGreaterThan(1.6 + XR_VIEW_DEFAULT_HEIGHT - 0.5)
  })

  it('handles reference-space resets without a camera jump and refreshes bounds', async () => {
    const square = [{ x: -1, z: -1 }, { x: 1, z: -1 }, { x: 1, z: 1 }, { x: -1, z: 1 }]
    const { controller, framing, tracker, fake } = await activeSession({
      supportBounded: true,
      bounds: square,
    })
    const pose = viewerPose(0.2, 1.6, -0.3)
    tracker.setPose(pose)
    controller.updateTracking(tracker.frame)
    const cameraBefore = cameraWorld(framing.camera, framing.rig, pose)

    const space = fake.spaces.get('local-floor')!
    space.fireReset()
    expect(store.ui.xrTracking).toBe('recovering')
    expect(store.ui.xrTrackingMessage).toMatch(/reset/i)

    // The runtime redefines the origin: the next pose is in the new coordinates.
    const shifted = viewerPose(3, 1.6, -4)
    tracker.setPose(shifted)
    controller.updateTracking(tracker.frame)
    const cameraAfter = cameraWorld(framing.camera, framing.rig, shifted)
    expect(cameraAfter.position.distanceTo(cameraBefore.position)).toBeLessThan(1e-5)
    expect(store.ui.xrTracking).toBe('recovering')
    // Next valid frame returns to normal tracking.
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('tracking')
    // Bounded-floor bounds were re-read on reset.
    expect(controller.hasBoundedFloor).toBe(true)
  })

  it('reports tracking loss and recovers without jumping or stale state', async () => {
    const { controller, framing, tracker } = await activeSession()
    const pose = viewerPose(0, 1.6, 0)
    tracker.setPose(pose)
    controller.updateTracking(tracker.frame)
    const cameraBefore = cameraWorld(framing.camera, framing.rig, pose)

    tracker.setPose(null)
    expect(controller.updateTracking(tracker.frame)).toBe(false)
    expect(store.ui.xrTracking).toBe('lost')
    expect(store.ui.xrTrackingMessage).toMatch(/unavailable/i)

    // Recovered pose arrives at a different tracking coordinate.
    const recovered = viewerPose(2, 1.8, -2)
    tracker.setPose(recovered)
    expect(controller.updateTracking(tracker.frame)).toBe(true)
    expect(store.ui.xrTracking).toBe('recovering')
    const cameraAfter = cameraWorld(framing.camera, framing.rig, recovered)
    expect(cameraAfter.position.distanceTo(cameraBefore.position)).toBeLessThan(1e-5)

    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('tracking')
    // Next movement is measured from the recovery origin.
    const next = viewerPose(2, 1.8, -2.5)
    tracker.setPose(next)
    controller.updateTracking(tracker.frame)
    const moved = cameraWorld(framing.camera, framing.rig, next)
    expect(moved.position.y - cameraAfter.position.y).toBeCloseTo(0.5, 5)
  })

  it('reports limited (orientation-only) tracking from emulatedPosition', async () => {
    const { controller, tracker } = await activeSession()
    const limited = viewerPose(0, 1.6, 0, identity, { emulatedPosition: true })
    tracker.setPose(limited)
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('limited')
    expect(store.ui.xrTrackingMessage).toMatch(/orientation-only/i)
    expect(controller.isTrackingLimited).toBe(true)

    const full = viewerPose(0, 1.6, 0)
    tracker.setPose(full)
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('tracking')
  })

  it('handles browser suspension and resume visibility events', async () => {
    const { controller, tracker, fake } = await activeSession()
    tracker.setPose(viewerPose(0, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('tracking')

    fake.setVisibility('hidden')
    expect(store.ui.xrTracking).toBe('recovering')
    expect(store.ui.xrTrackingMessage).toMatch(/suspended/i)
    controller.updateTracking(tracker.frame)

    fake.setVisibility('visible')
    expect(store.ui.xrTracking).toBe('recovering')
    expect(store.ui.xrTrackingMessage).toMatch(/resum/i)
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrTracking).toBe('tracking')
  })

  it('handles a throwing XRFrame as tracking loss without crashing', async () => {
    const { controller, tracker } = await activeSession()
    tracker.setPose(viewerPose(0, 1.6, 0))
    controller.updateTracking(tracker.frame)
    tracker.getViewerPose.mockImplementation(() => {
      throw new Error('pose exploded')
    })
    expect(controller.updateTracking(tracker.frame)).toBe(false)
    expect(store.ui.xrTracking).toBe('lost')
    expect(store.ui.xrTrackingMessage).toContain('pose exploded')
  })

  it('can re-enter after exiting and does not keep stale calibration', async () => {
    const renderer = fakeRenderer()
    const first = fakeSession()
    let current = first
    const xr: XrSystemLike = {
      isSessionSupported: vi.fn(async () => true),
      requestSession: vi.fn(async () => current.session),
    }
    const framing = makeFraming()
    const controller = new XrSession({ renderer, xr, framing })

    await controller.enter()
    const pose = viewerPose(0, 1.6, 0)
    const tracker = fakeFrame(pose)
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrCalibrated).toBe(true)
    await controller.exit()
    expect(store.ui.xrCalibrated).toBe(false)
    expect(controller.locomotion.calibrated).toBe(false)

    const second = fakeSession()
    current = second
    await controller.enter()
    expect(store.ui.xrCalibrated).toBe(false)
    expect(controller.active).toBe(true)
    tracker.setPose(viewerPose(0.5, 1.6, -0.5))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrCalibrated).toBe(true)
    expect(controller.locomotion.originPosition.x).toBeCloseTo(0.5, 6)
    // The rig transform cache must be invalidated on re-entry: the new session
    // uses the same calibration values as the first one, which must still be
    // written to the rig instead of being mistaken for an unchanged frame.
    expect(framing.rig.quaternion.angleTo(XR_TO_GOURCE_ROTATION)).toBeLessThan(1e-9)
    expect(second.listeners.get('end')?.size).toBe(1)
    expect(first.listeners.get('end')?.size ?? 0).toBe(0)
  })
})

describe('play-area boundaries in the scene', () => {
  async function boundarySession(options: {
    bounds?: Array<{ x: number; z: number }>
    show?: boolean
    radius?: number
    margin?: number
  }) {
    const renderer = fakeRenderer()
    const fake = fakeSession({
      supportedSpaces: options.bounds ? ['local-floor', 'bounded-floor'] : ['local-floor'],
      bounds: options.bounds,
    })
    const framing = makeFraming()
    const controller = new XrSession({
      renderer,
      xr: fakeXr(fake.session),
      framing,
      showBoundary: () => options.show ?? true,
      virtualBoundaryRadius: () => options.radius ?? 2,
      boundaryWarningMargin: () => options.margin ?? 0.3,
    })
    await controller.enter()
    const tracker = fakeFrame(viewerPose(0, 1.6, 0))
    return { controller, framing, tracker, fake }
  }

  it('visualises bounded-floor bounds and warns near/outside them', async () => {
    const bounds = [{ x: -1, z: -1 }, { x: 1, z: -1 }, { x: 1, z: 1 }, { x: -1, z: 1 }]
    const { controller, framing, tracker } = await boundarySession({ bounds })
    tracker.setPose(viewerPose(0, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(controller.boundarySource).toBe('bounded-floor')
    expect(store.ui.xrBoundarySource).toBe('bounded-floor')
    expect(store.ui.xrBoundaryWarning).toBe('none')
    expect(store.ui.xrBoundaryDistance).toBeCloseTo(1, 5)

    const line = framing.scene.getObjectByName('xr-play-area-boundary') as THREE.LineLoop
    expect(line).toBeTruthy()
    expect(line.visible).toBe(true)
    expect(line.geometry.drawRange.count).toBe(4)
    const position = line.geometry.getAttribute('position') as THREE.BufferAttribute
    expect(position.getZ(0)).toBeCloseTo(XR_BOUNDARY_FLOOR_Z, 6)

    tracker.setPose(viewerPose(0.85, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrBoundaryWarning).toBe('near')
    expect(controller.boundaryWarning).toBe('near')
    expect((line.material as THREE.LineBasicMaterial).color.getHex()).toBe(0xffc857)

    tracker.setPose(viewerPose(1.5, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrBoundaryWarning).toBe('outside')
    expect(store.ui.xrBoundarySource).toBe('bounded-floor')
    expect((line.material as THREE.LineBasicMaterial).color.getHex()).toBe(0xff5d6c)
  })

  it('uses a clearly user-defined virtual boundary when bounded-floor is absent', async () => {
    const { controller, tracker, framing } = await boundarySession({ radius: 2, margin: 0.3 })
    tracker.setPose(viewerPose(0, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(controller.hasBoundedFloor).toBe(false)
    expect(controller.boundarySource).toBe('virtual')
    expect(store.ui.xrBoundarySource).toBe('virtual')
    expect(store.ui.xrBoundaryWarning).toBe('none')
    const line = framing.scene.getObjectByName('xr-play-area-boundary') as THREE.LineLoop
    expect(line.geometry.drawRange.count).toBe(48)

    tracker.setPose(viewerPose(1.85, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrBoundaryWarning).toBe('near')

    tracker.setPose(viewerPose(2.2, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(store.ui.xrBoundaryWarning).toBe('outside')
  })

  it('hides the boundary and clears warnings when visualisation is off', async () => {
    let show = false
    const renderer = fakeRenderer()
    const fake = fakeSession({ supportedSpaces: ['local-floor'] })
    const framing = makeFraming()
    const controller = new XrSession({
      renderer,
      xr: fakeXr(fake.session),
      framing,
      showBoundary: () => show,
      virtualBoundaryRadius: () => 2,
      boundaryWarningMargin: () => 0.3,
    })
    await controller.enter()
    const tracker = fakeFrame(viewerPose(3, 1.6, 0))
    controller.updateTracking(tracker.frame)
    expect(framing.scene.getObjectByName('xr-play-area-boundary')).toBeUndefined()
    expect(store.ui.xrBoundarySource).toBe('none')
    expect(store.ui.xrBoundaryWarning).toBe('none')

    show = true
    tracker.setPose(viewerPose(5.2, 1.6, 0))
    controller.updateTracking(tracker.frame)
    const line = framing.scene.getObjectByName('xr-play-area-boundary') as THREE.LineLoop
    expect(line.visible).toBe(true)
    expect(store.ui.xrBoundaryWarning).toBe('outside')

    show = false
    controller.updateTracking(tracker.frame)
    expect(line.visible).toBe(false)
    expect(store.ui.xrBoundaryWarning).toBe('none')
    expect(store.ui.xrBoundarySource).toBe('none')
  })

  it('removes and disposes the boundary visualisation on exit', async () => {
    const bounds = [{ x: -1, z: -1 }, { x: 1, z: -1 }, { x: 1, z: 1 }, { x: -1, z: 1 }]
    const { controller, framing, tracker } = await boundarySession({ bounds })
    tracker.setPose(viewerPose(0, 1.6, 0))
    controller.updateTracking(tracker.frame)
    const line = framing.scene.getObjectByName('xr-play-area-boundary') as THREE.LineLoop
    expect(line).toBeTruthy()
    await controller.exit()
    expect(framing.scene.getObjectByName('xr-play-area-boundary')).toBeUndefined()
    expect(store.ui.xrBoundarySource).toBe('none')
    expect(store.ui.xrBoundaryWarning).toBe('none')
  })
})
