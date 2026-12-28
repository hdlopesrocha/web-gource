import type { ChangeKind, TimelineAuthor, TimelineCommit, TimelineFileChange } from '../timeline/types'
import {
  addVec,
  depthOfPath,
  directoryOffset,
  fileOffset,
  GOURCE,
  gourceApplyForces,
  gourceDirRadius,
  gourceInitialPosition,
  gourceMoveDir,
  gourceParentRadius,
  gourceStepFile,
  gourceUpdateFilePositions,
  hashUnit,
  LAYOUT,
  ORIGIN,
  splitPath,
  type GourceDirNode,
  type Vec2,
  type Vec3,
} from './layout'

/** Node kinds in the animated tree. */
export type SimNodeKind = 'root' | 'dir' | 'file'

export interface SimNode {
  id: number
  /** Repository-relative path (`''` for the root). */
  path: string
  name: string
  kind: SimNodeKind
  parent: number
  children: number[]
  /** Current (animated) position. */
  position: Vec3
  /** Where the dynamic layout wants this node to be. */
  targetPosition: Vec3
  /** Visual radius in world units (derived from the size mode). */
  radius: number
  /** File size in bytes as reported by the host (0 when unknown). */
  sizeBytes: number
  /** True when `sizeBytes` came from the host instead of being estimated. */
  sizeKnown: boolean
  /** Accumulated added + removed lines (the fallback size proxy). */
  activity: number
  /** Timeline index of the first appearance. */
  bornIndex: number
  /** Index and kind of the most recent change to this node. */
  lastChangeIndex: number
  lastKind: ChangeKind | null
  /** Number of changes recorded in the loaded window. */
  changes: number
  additions: number
  deletions: number
  /** True while the node is visible at the current playback position. */
  visible: boolean
  /** Extent of this node's *own* files (not its whole subtree). */
  ownDiscRadius: number
  /** Actual radius of the ring the node's own files are placed on. */
  contentRadius: number
  /** Area this node's whole subtree occupies, in file areas (Gource's model). */
  subtreeArea: number
  /** False until the node has been given a starting position. */
  positionInitialized: boolean
  /**
   * Radius of everything that belongs to this node: for a file its circle, for a
   * directory the extent of its whole subtree. The parent packs its children by
   * this value, which is what keeps folder clusters from overlapping.
   */
  clusterRadius: number
  /** Previous position after a rename, so the renderer can animate the move. */
  movedFrom?: Vec3
  /**
   * Project key when this node is the root of one project's volume. The node is
   * a direct child of the scene root, so separate repositories stay in separate
   * clusters instead of sharing an owner directory.
   */
  projectKey?: string
  /**
   * Tight radius that encloses every node in this project volume, measured from
   * the project root. Only set on project volume roots; the stable ring layout
   * uses it to reserve room around each project slot.
   */
  volumeRadius?: number
}

/**
 * A short lived link between an author and a file it just changed, drawn as a
 * beam from the avatar to the node (the Gource "tether").
 */
export interface SimTether {
  nodeId: number
  kind: ChangeKind
  /** Simulated time the tether appeared. */
  start: number
  /** Simulated time it disappears. */
  until: number
  /**
   * Size of the change in this file (added + removed lines, or the bytes it
   * gained). Drives how strong the beam is drawn.
   */
  strength: number
  /** Largest change seen in the loaded window, used to normalise `strength`. */
  reference: number
}

/** An author currently present in the scene. */
export interface SimAuthor {
  author: TimelineAuthor
  /** Current position, and the point it is heading to. */
  position: Vec3
  /** Velocity used by the spring that moves the avatar. */
  velocity: Vec3
  target: Vec3
  targetNodeId: number
  lastActiveAt: number
  appearedAt: number
  appliedCommits: number
  lastKind: ChangeKind | null
  visible: boolean
  /** Active beams from this author to recently changed files. */
  tethers: SimTether[]
}

/** Events produced by applying timeline commits; consumed by the renderer. */
export type SimEvent =
  | { type: 'node-added'; node: SimNode }
  | { type: 'node-changed'; node: SimNode; kind: ChangeKind }
  | { type: 'node-removed'; node: SimNode }
  | { type: 'activity'; node: SimNode; kind: ChangeKind; strength: number }
  | { type: 'author'; author: SimAuthor; node: SimNode | null; kind: ChangeKind; strength: number }
  | { type: 'commit'; commit: TimelineCommit; author: SimAuthor | null }

export interface SimulationStats {
  nodes: number
  files: number
  dirs: number
  visibleFiles: number
  appliedCommits: number
  totalCommits: number
  activeAuthors: number
  additions: number
  deletions: number
}

/**
 * How file circles are sized.
 *  - `bytes`    : real file size from the host (falls back to line activity)
 *  - `activity` : accumulated added + removed lines
 *  - `uniform`  : every file the same size
 */
export type SizeMode = 'bytes' | 'activity' | 'uniform'

export interface SimulationOptions {
  /** Seconds of inactivity before an avatar fades out. */
  idleTimeout: number
  /** How many recent commits define the author set after a seek. */
  seekAuthorWindow: number
  /** Spring stiffness of avatar motion (higher = snappier). */
  motionStiffness: number
  /** Upper bound on avatar speed in world units per second. */
  maxSpeed: number
  /** Seconds a tether stays visible after a file change. */
  tetherDuration: number
  /** Maximum number of simultaneous tethers per author. */
  maxTethers: number
}

export const DEFAULT_SIMULATION_OPTIONS: SimulationOptions = {
  idleTimeout: 2.6,
  seekAuthorWindow: 14,
  // Critically damped spring: ~0.4 s to travel between files, never a teleport.
  motionStiffness: 34,
  maxSpeed: 220,
  tetherDuration: 1.6,
  maxTethers: 12,
}

/**
 * The animated repository state: pure logic, no rendering, no DOM, no timers.
 *
 * Determinism: the scene state is a function of the applied commit range, so
 * the same history with the same settings always produces the same sequence of
 * visual events.
 *
 * Structure:
 *  - nodes are append-only (deleted files are flagged, not removed), which
 *    keeps node ids stable for the renderer;
 *  - visibility is derived from per-node *toggle indexes*: a node is visible
 *    when an odd number of add/delete toggles happened at or before the current
 *    index. That makes seeking O(nodes) instead of O(events);
 *  - node mutation counters are accumulated only "fresh" (never replayed), so
 *    seeking backwards and playing forward again cannot double count.
 */
export class Simulation {
  private nodeList: SimNode[] = []
  private nodeByPath = new Map<string, SimNode>()
  /** Project keys from the current commits; each becomes a top-level volume. */
  private projectRoots = new Set<string>()
  private authorList = new Map<string, SimAuthor>()
  private events: SimEvent[] = []
  private options: SimulationOptions

  /** Visibility toggles: first one per node, extras only for re-appearances. */
  private firstToggle: number[] = []
  private extraToggles = new Map<number, number[]>()

  private visibleFiles = 0
  private totalAdditions = 0
  private totalDeletions = 0
  private sizeMode: SizeMode = 'bytes'
  /** Largest file size seen (bytes) and largest line activity, for scaling. */
  private maxBytes = 0
  private maxActivity = 0
  /** Host-reported sizes for the whole snapshot (path → bytes). */
  private fileSizes = new Map<string, number>()
  /** Largest change strength seen, used to normalise beam brightness. */
  private maxChangeStrength = 1
  /** Nodes currently easing towards a new layout position. */
  private movingNodes = new Set<number>()
  /** Nodes that moved since the last drain, for the renderer. */
  private movedNodes: number[] = []
  /** Directories whose layout must be refreshed after the current commit. */
  private pendingReflow = new Set<number>()
  /** Gource file local position/destination relative to parent, indexed by node id. */
  private fileLocal: Vec2[] = []
  private fileDest: Vec2[] = []
  /** Whether a directory contains any visible file in its subtree (Gource non-empty). */
  private dirActive: boolean[] = []
  /** Own files of each directory that are still easing towards their ring slot. */
  private movingFilesByDir: Set<number>[] = []
  /** Reused Gource directory force entries, indexed by node id. */
  private forceBuffer: GourceDirNode[] = []
  private forceByNodeId: (GourceDirNode | undefined)[] = []
  private forceBufferDirCount = -1
  private dirCount = 0
  /** Follow Gource's dynamic folder/file physics. */
  dynamicLayout = true
  /** Reference size for the circle scale (95th percentile of the snapshot). */
  private sizeReferenceBytes = 1024
  private activitySamples: { position: Vec3; time: number }[] = []
  private time = 0

  /** Highest commit index whose changes have been folded into node state. */
  private maxAppliedIndex = -1
  /** Timeline index of the current playback position (-1 = before the start). */
  currentIndex = -1
  /** Set when visibility changed in bulk and the renderer must resync. */
  needsFullSync = false
  /** Simulated time of a commit index; injected by the engine from the schedule. */
  scheduleTime: (index: number) => number = () => 0

  constructor(
    private commits: readonly TimelineCommit[],
    private authorById: Map<string, TimelineAuthor>,
    options: Partial<SimulationOptions> = {},
  ) {
    this.options = { ...DEFAULT_SIMULATION_OPTIONS, ...options }
    this.refreshProjectRoots()
    this.reset()
  }

  /** Rebuild the set of project prefixes that start a top-level volume. */
  private refreshProjectRoots(): void {
    this.projectRoots.clear()
    for (const commit of this.commits) {
      const key = commit.projectKey?.replace(/\/+$/, '')
      if (key) this.projectRoots.add(key)
    }
  }

  /**
   * Swap in an extended commit list during incremental loading.
   * Node state is untouched because new commits only append at higher indexes.
   */
  setCommits(commits: readonly TimelineCommit[], authorById: Map<string, TimelineAuthor>): void {
    this.commits = commits
    this.authorById = authorById
    this.refreshProjectRoots()
  }

  get nodes(): readonly SimNode[] {
    return this.nodeList
  }

  get authors(): IterableIterator<SimAuthor> {
    return this.authorList.values()
  }

  get authorCount(): number {
    return this.authorList.size
  }

  get root(): SimNode {
    return this.nodeList[0]
  }

  get currentTime(): number {
    return this.time
  }

  get(id: number): SimNode | undefined {
    return this.nodeList[id]
  }

  find(path: string): SimNode | undefined {
    return this.nodeByPath.get(path)
  }

  reset(): void {
    this.nodeList = []
    this.nodeByPath.clear()
    this.authorList.clear()
    this.events = []
    this.firstToggle = []
    this.extraToggles.clear()
    this.visibleFiles = 0
    this.totalAdditions = 0
    this.totalDeletions = 0
    this.maxBytes = 0
    this.maxActivity = 0
    this.maxChangeStrength = 1
    this.movingNodes.clear()
    this.movedNodes = []
    this.pendingReflow.clear()
    this.fileLocal = []
    this.fileDest = []
    this.dirActive = []
    this.movingFilesByDir = []
    this.forceBuffer = []
    this.forceByNodeId = []
    this.activitySamples = []
    this.time = 0
    this.maxAppliedIndex = -1
    this.currentIndex = -1
    this.needsFullSync = true

    const root: SimNode = {
      id: 0,
      path: '',
      name: '/',
      kind: 'root',
      parent: -1,
      children: [],
      position: { ...ORIGIN },
      targetPosition: { ...ORIGIN },
      radius: LAYOUT.dirRadius * LAYOUT.rootRadius,
      clusterRadius: gourceDirRadius(0),
      ownDiscRadius: gourceParentRadius(0),
      contentRadius: 0,
      subtreeArea: 0,
      positionInitialized: true,
      sizeBytes: 0,
      sizeKnown: false,
      activity: 0,
      bornIndex: 0,
      lastChangeIndex: -1,
      lastKind: null,
      changes: 0,
      additions: 0,
      deletions: 0,
      visible: true,
    }
    this.nodeList.push(root)
    this.nodeByPath.set('', root)
    this.fileLocal[0] = { x: 0, y: 0 }
    this.fileDest[0] = { x: 0, y: 0 }
    this.dirActive[0] = false
    this.movingFilesByDir[0] = new Set<number>()
    this.dirCount = 1
    this.forceBufferDirCount = -1
    this.firstToggle[0] = 0
  }

  /** Keep the parallel per-node physics arrays aligned with nodeList. */
  private ensurePhysicsSize(): void {
    while (this.fileLocal.length < this.nodeList.length) {
      this.fileLocal.push({ x: 0, y: 0 })
      this.fileDest.push({ x: 0, y: 0 })
      this.dirActive.push(false)
      this.movingFilesByDir.push(new Set<number>())
      this.forceByNodeId.push(undefined)
    }
  }

  private markMoved(id: number): void {
    this.movedNodes.push(id)
  }

  /** True when a directory contains at least one visible file in its subtree. */
  private isDirActive(id: number): boolean {
    return this.dirActive[id] === true
  }

  /* ------------------------------------------------------------------ *
   * Dynamic layout — faithful Gource physics
   * ------------------------------------------------------------------ */

  /**
   * `RDirNode::calcRadius`.
   *
   * `dir_radius` (clusterRadius) uses the whole subtree area; `parent_radius`
   * (ownDiscRadius) only counts this directory's own visible files. Files all
   * reserve GOURCE.fileArea regardless of their visual sphere size, exactly as
   * in Gource where every file has the same diameter.
   */
  private computeDirRadii(dir: SimNode): boolean {
    const previousOwn = dir.ownDiscRadius
    const previousCluster = dir.clusterRadius
    const previousActive = this.dirActive[dir.id] === true

    let ownFileArea = 0
    let childArea = 0
    let active = false
    for (const childId of dir.children) {
      const child = this.nodeList[childId]
      if (!child || !child.visible) continue
      if (child.kind === 'file') {
        ownFileArea += GOURCE.fileArea
        active = true
      } else if (child.kind === 'dir') {
        childArea += child.subtreeArea
        if (this.isDirActive(child.id)) active = true
      }
    }

    dir.ownDiscRadius = gourceParentRadius(ownFileArea)
    dir.subtreeArea = ownFileArea + childArea
    dir.clusterRadius = gourceDirRadius(dir.subtreeArea)
    this.dirActive[dir.id] = active

    return (
      Math.abs(previousOwn - dir.ownDiscRadius) > 1e-6 ||
      Math.abs(previousCluster - dir.clusterRadius) > 1e-6 ||
      previousActive !== active
    )
  }

  /**
   * `RDirNode::updateFilePositions` + `calcFileDest`.
   *
   * Visible files of the directory take the fixed-diameter Gource ring slots in
   * file-list order; hidden files get destination (0,0), which is what Gource
   * sets for them. The actual eased movement is done in `gourceLogic`.
   */
  reflowDirectory(dirId: number): boolean {
    if (!this.dynamicLayout) return false
    const dir = this.nodeList[dirId]
    if (!dir || dir.kind === 'file') return false
    this.ensurePhysicsSize()
    const movingFiles = this.movingFilesByDir[dirId] ?? new Set<number>()
    this.movingFilesByDir[dirId] = movingFiles

    let visibleOwnFiles = 0
    for (const childId of dir.children) {
      const child = this.nodeList[childId]
      if (child && child.visible && child.kind === 'file') visibleOwnFiles += 1
    }

    const placements = gourceUpdateFilePositions(visibleOwnFiles)
    let placementIndex = 0
    let changed = false
    let contentRadius = 0
    const base = dir.position

    for (const childId of dir.children) {
      const child = this.nodeList[childId]
      if (!child || child.kind !== 'file') continue
      if (child.visible) {
        const placement = placements[placementIndex]
        placementIndex += 1
        if (!placement) continue
        const dest = { x: placement.x, y: placement.y }
        const previous = this.fileDest[child.id] ?? { x: 0, y: 0 }
        if (Math.abs(previous.x - dest.x) > 1e-6 || Math.abs(previous.y - dest.y) > 1e-6) changed = true
        this.fileDest[child.id] = dest
        const local = this.fileLocal[child.id] ?? { x: 0, y: 0 }
        if (Math.abs(local.x - dest.x) > 1e-9 || Math.abs(local.y - dest.y) > 1e-9) {
          movingFiles.add(child.id)
        } else {
          movingFiles.delete(child.id)
        }
        child.targetPosition = {
          x: base.x + dest.x,
          y: base.y + dest.y,
          z: 0,
        }
        contentRadius = Math.max(contentRadius, Math.hypot(dest.x, dest.y) + child.radius)
      } else {
        // Hidden files in Gource keep the (0,0) destination.
        movingFiles.delete(child.id)
        this.fileDest[child.id] = { x: 0, y: 0 }
        child.targetPosition = { x: base.x, y: base.y, z: 0 }
      }
    }

    dir.contentRadius = contentRadius
    return changed
  }

  /**
   * Recompute radii and file-ring destinations for a directory and every
   * ancestor, deepest first (Gource's `fileUpdated`/`nodeUpdated` recursion).
   */
  private updateDirChain(dirId: number): void {
    if (!this.dynamicLayout) return
    let current = dirId
    let guard = 0
    while (current >= 0 && guard < 512) {
      const dir = this.nodeList[current]
      if (!dir || dir.kind === 'file') break
      this.computeDirRadii(dir)
      this.reflowDirectory(current)
      current = dir.parent
      guard += 1
    }
  }

  /** Reflow the directories a commit changed. Forces run once per frame, as in Gource. */
  reflowDirs(dirIds: Iterable<number>): void {
    if (!this.dynamicLayout) return
    for (const dirId of dirIds) this.updateDirChain(dirId)
  }

  /** Reflow one directory (and whatever its growth affects above it). */
  reflowChain(dirId: number): void {
    this.reflowDirs([dirId])
  }

  /** Put every node back on its path-derived position (static layout). */
  resetToStaticLayout(): void {
    this.ensurePhysicsSize()
    for (const node of this.nodeList) {
      if (node.kind === 'dir' && node.parent >= 0) {
        const parent = this.nodeList[node.parent]
        const target = addVec(parent.targetPosition, directoryOffset(node.path, depthOfPath(node.path)))
        const dx = node.targetPosition.x - target.x
        const dy = node.targetPosition.y - target.y
        if (dx * dx + dy * dy < 0.0004) continue
        node.targetPosition = target
        this.movingNodes.add(node.id)
      }
    }
    for (const node of this.nodeList) {
      if (node.kind !== 'file') continue
      const parent = this.nodeList[node.parent]
      if (!parent) continue
      const target = addVec(parent.targetPosition, fileOffset(node.path))
      const dx = node.targetPosition.x - target.x
      const dy = node.targetPosition.y - target.y
      if (dx * dx + dy * dy < 0.0004) continue
      node.targetPosition = target
      this.movingNodes.add(node.id)
    }
  }

  /**
   * Shift a whole subtree rigidly (multi-project volume anchors).
   * Files are stored in world coordinates, so they shift with their directory.
   */
  private shiftSubtree(node: SimNode, dx: number, dy: number): void {
    for (const childId of node.children) {
      const child = this.nodeList[childId]
      if (!child) continue
      child.position = { x: child.position.x + dx, y: child.position.y + dy, z: 0 }
      child.targetPosition = { x: child.targetPosition.x + dx, y: child.targetPosition.y + dy, z: 0 }
      this.markMoved(child.id)
      if (child.kind === 'dir') this.shiftSubtree(child, dx, dy)
    }
  }

  /**
   * Tight enclosing radius of each project volume, measured from the project
   * root's current position. Multi-project anchoring is a web-gource extension
   * around Gource's single-root physics: each project's internal tree is still
   * positioned by the Gource forces.
   */
  private updateProjectVolumeRadii(): void {
    if (this.projectRoots.size === 0) return
    for (const key of this.projectRoots) {
      const node = this.nodeByPath.get(key)
      if (!node || node.kind !== 'dir') continue
      let radius = node.radius
      const stack = [...node.children]
      let guard = 0
      while (stack.length > 0 && guard < 200_000) {
        const childId = stack.pop()
        if (childId === undefined) break
        const child = this.nodeList[childId]
        if (!child || !child.visible) continue
        const d = Math.hypot(child.position.x - node.position.x, child.position.y - node.position.y)
        radius = Math.max(radius, d + child.radius)
        if (child.kind === 'dir') stack.push(...child.children)
        guard += 1
      }
      node.volumeRadius = radius
    }
  }

  /** Lay multi-project volumes on stable, evenly spaced ring slots. */
  private updateProjectAnchors(): void {
    const roots = [...this.projectRoots]
      .sort()
      .map((key) => this.nodeByPath.get(key))
      .filter((node): node is SimNode => Boolean(node && node.kind === 'dir'))
    if (roots.length === 0) return
    if (roots.length === 1) {
      this.anchorProject(roots[0], 0, 0)
      return
    }

    const radii = roots.map((node) => node.volumeRadius ?? node.clusterRadius)
    let ring = Math.max(...radii) + GOURCE.projectGap
    const sinStep = Math.sin(Math.PI / roots.length)
    if (sinStep > 1e-4) {
      for (let index = 0; index < roots.length; index += 1) {
        const next = (index + 1) % roots.length
        const needed = (radii[index] + radii[next] + GOURCE.projectGap) / (2 * sinStep)
        ring = Math.max(ring, needed)
      }
    }

    const angleStep = (Math.PI * 2) / roots.length
    for (let index = 0; index < roots.length; index += 1) {
      const angle = -Math.PI / 2 + angleStep * index
      this.anchorProject(roots[index], Math.cos(angle) * ring, Math.sin(angle) * ring)
    }
  }

  /** Move a project root to its ring slot, carrying its whole subtree. */
  private anchorProject(node: SimNode, x: number, y: number): void {
    const dx = x - node.position.x
    const dy = y - node.position.y
    node.positionInitialized = true
    if (dx * dx + dy * dy < 1e-9) {
      node.targetPosition = { x, y, z: 0 }
      return
    }
    node.position = { x, y, z: 0 }
    node.targetPosition = { x, y, z: 0 }
    this.markMoved(node.id)
    this.shiftSubtree(node, dx, dy)
  }

  /**
   * One Gource update step: update bounds implicitly, apply forces to every
   * directory from the current positions, then walk the tree pre-order moving
   * directories, easing files and recursing into children.
   */
  private stepGource(dt: number, updateFiles = true): void {
    if (!this.dynamicLayout || this.nodeList.length === 0) return
    const gdt = Math.min(Math.max(dt, 0), GOURCE.maxStep)

    if (this.projectRoots.size > 0) {
      this.updateProjectVolumeRadii()
      this.updateProjectAnchors()
    }

    this.ensurePhysicsSize()
    const nodes = this.forceBuffer
    if (this.forceBufferDirCount !== this.dirCount) {
      nodes.length = 0
      this.forceByNodeId = new Array(this.nodeList.length).fill(undefined)
      for (const node of this.nodeList) {
        if (node.kind === 'file') continue
        const entry: GourceDirNode = {
          id: node.id,
          parent: node.parent,
          children: node.children,
          x: node.position.x,
          y: node.position.y,
          dirRadius: node.clusterRadius,
          ownRadius: node.ownDiscRadius,
          visible: this.isDirActive(node.id),
          fixed: Boolean(node.projectKey),
          accelX: 0,
          accelY: 0,
          prevAccelX: 0,
          prevAccelY: 0,
        }
        nodes.push(entry)
        this.forceByNodeId[node.id] = entry
      }
      this.forceBufferDirCount = this.dirCount
    } else {
      for (const entry of nodes) {
        const node = this.nodeList[entry.id]
        if (!node) continue
        entry.parent = node.parent
        entry.children = node.children
        entry.x = node.position.x
        entry.y = node.position.y
        entry.dirRadius = node.clusterRadius
        entry.ownRadius = node.ownDiscRadius
        entry.visible = this.isDirActive(node.id)
        entry.fixed = Boolean(node.projectKey)
      }
    }

    gourceApplyForces(nodes)
    this.gourceLogic(0, gdt, updateFiles)
  }

  /** Recursive part of `RDirNode::logic` + `RFile::logic`. */
  private gourceLogic(dirId: number, dt: number, updateFiles = true): void {
    const dir = this.nodeList[dirId]
    if (!dir || dir.kind === 'file') return
    if (dirId !== 0 && (!dir.visible || !this.isDirActive(dirId))) return

    let dirMoved = false
    if (dir.parent >= 0 && !dir.projectKey) {
      const entry = this.forceByNodeId[dirId]
      if (entry) {
        if (!dir.positionInitialized) {
          const parent = this.nodeList[dir.parent]
          const grandparent = parent && parent.parent >= 0 ? this.nodeList[parent.parent] : undefined
          const initial = gourceInitialPosition(
            `${dir.path}/`,
            parent ? parent.position : ORIGIN,
            grandparent ? grandparent.position : null,
          )
          entry.x = initial.x
          entry.y = initial.y
          dir.position = { x: initial.x, y: initial.y, z: 0 }
          dir.targetPosition = { x: initial.x, y: initial.y, z: 0 }
          dir.positionInitialized = true
          dirMoved = true
          this.markMoved(dir.id)
        }

        gourceMoveDir(entry, dt, GOURCE.elasticity)
        if (entry.x !== dir.position.x || entry.y !== dir.position.y) {
          dir.position = { x: entry.x, y: entry.y, z: 0 }
          dir.targetPosition = { x: entry.x, y: entry.y, z: 0 }
          dirMoved = true
          this.markMoved(dir.id)
        }
      }
    }

    // Files move their local position towards dest*distance, then follow the
    // directory because their world position is local + dir position. Skip the
    // loop entirely when neither the directory nor any of its files moved.
    const movingFiles = this.movingFilesByDir[dirId]
    if (updateFiles && (dirMoved || (movingFiles && movingFiles.size > 0))) {
      for (const childId of dir.children) {
        const child = this.nodeList[childId]
        if (!child || child.kind !== 'file' || !child.visible) continue
        const dest = this.fileDest[child.id] ?? { x: 0, y: 0 }
        let local = this.fileLocal[child.id] ?? { x: 0, y: 0 }
        if (movingFiles && movingFiles.has(child.id)) {
          const next = gourceStepFile(local, dest, dt)
          if (Math.abs(next.x - dest.x) <= 1e-7 && Math.abs(next.y - dest.y) <= 1e-7) {
            local = dest
            movingFiles.delete(child.id)
          } else {
            local = next
          }
          this.fileLocal[child.id] = local
        }
        const nextX = dir.position.x + local.x
        const nextY = dir.position.y + local.y
        if (nextX !== child.position.x || nextY !== child.position.y) {
          child.position = { x: nextX, y: nextY, z: 0 }
          this.markMoved(child.id)
        }
        const targetX = dir.position.x + dest.x
        const targetY = dir.position.y + dest.y
        if (targetX !== child.targetPosition.x || targetY !== child.targetPosition.y) {
          child.targetPosition = { x: targetX, y: targetY, z: 0 }
        }
      }
    }

    for (const childId of dir.children) {
      const child = this.nodeList[childId]
      if (child && child.kind === 'dir') this.gourceLogic(childId, dt, updateFiles)
    }
  }

  /** Sync targetPosition from the authoritative Gource positions. */
  private syncLayoutTargets(): void {
    for (const node of this.nodeList) {
      if (node.kind === 'file') {
        const parent = this.nodeList[node.parent]
        const dest = this.fileDest[node.id] ?? { x: 0, y: 0 }
        const base = parent ? parent.position : ORIGIN
        node.targetPosition = { x: base.x + dest.x, y: base.y + dest.y, z: 0 }
      } else {
        node.targetPosition = { x: node.position.x, y: node.position.y, z: 0 }
      }
    }
  }

  /**
   * Reflow every directory and settle the Gource physics (after a seek, size
   * change or filter). Radii are computed bottom-up, file destinations are
   * recomputed, then the same frame steps playback uses are run.
   */
  reflowAll(): void {
    if (!this.dynamicLayout) return
    this.ensurePhysicsSize()
    for (let index = this.nodeList.length - 1; index >= 0; index -= 1) {
      const node = this.nodeList[index]
      if (node.kind === 'file') continue
      this.computeDirRadii(node)
    }
    for (const node of this.nodeList) {
      if (node.kind === 'file') continue
      this.reflowDirectory(node.id)
    }
    if (this.projectRoots.size > 0) {
      this.updateProjectVolumeRadii()
      this.updateProjectAnchors()
    }
    // Directory physics only during the bulk settle; file local easing is
    // independent of directory motion (RFile::logic), so it is evaluated with
    // the exact closed form of settleSteps constant-destination steps.
    for (let step = 0; step < GOURCE.settleSteps; step += 1) {
      this.stepGource(GOURCE.maxStep, false)
    }
    const fileFactor = Math.pow(
      1 - Math.min(1, GOURCE.fileSpeed * GOURCE.maxStep),
      GOURCE.settleSteps,
    )
    for (const node of this.nodeList) {
      if (node.kind !== 'file' || !node.visible) continue
      const parent = this.nodeList[node.parent]
      const dest = this.fileDest[node.id] ?? { x: 0, y: 0 }
      const local = this.fileLocal[node.id] ?? { x: 0, y: 0 }
      let x = dest.x + (local.x - dest.x) * fileFactor
      let y = dest.y + (local.y - dest.y) * fileFactor
      if (Math.abs(x - dest.x) <= 1e-7 && Math.abs(y - dest.y) <= 1e-7) {
        x = dest.x
        y = dest.y
      }
      this.fileLocal[node.id] = { x, y }
      const base = parent ? parent.position : ORIGIN
      node.position = { x: base.x + x, y: base.y + y, z: 0 }
      node.targetPosition = { x: base.x + dest.x, y: base.y + dest.y, z: 0 }
      const movingFiles = parent ? this.movingFilesByDir[parent.id] : undefined
      if (movingFiles) {
        if (Math.abs(x - dest.x) > 1e-9 || Math.abs(y - dest.y) > 1e-9) movingFiles.add(node.id)
        else movingFiles.delete(node.id)
      }
    }
    if (this.projectRoots.size > 0) {
      this.updateProjectVolumeRadii()
      this.updateProjectAnchors()
      this.updateProjectVolumeRadii()
    }
    this.syncLayoutTargets()
    // Settling is a bulk operation (seek / filter / toggle): callers resync
    // through needsFullSync rather than individual dirty ids.
    this.movedNodes = []
  }

  /** Snap a freshly created node onto its layout position (static mode). */
  private snapToTarget(node: SimNode): void {
    node.position = { ...node.targetPosition }
    this.movingNodes.delete(node.id)
  }

  /** Node ids that moved since the last call (consumed by the renderer). */
  drainMovedNodes(): number[] {
    if (this.movedNodes.length === 0) return []
    const moved = this.movedNodes
    this.movedNodes = []
    return moved
  }

  /** Extent of the tree, used by the camera and the minimap. */
  treeExtent(): number {
    let extent = 0
    for (const node of this.nodeList) {
      if (!node.visible) continue
      const radius = Math.max(node.clusterRadius, node.volumeRadius ?? 0)
      extent = Math.max(extent, Math.hypot(node.position.x, node.position.y) + radius)
    }
    return extent
  }

  /* ------------------------------------------------------------------ *
   * Sizing
   * ------------------------------------------------------------------ */

  /**
   * Radius of a file circle.
   *
   * The mapping is logarithmic so that a few huge files do not flatten the
   * scale of everything else; it is documented in the UI legend.
   */
  private fileRadiusFor(sizeBytes: number, activity: number, sizeKnown: boolean): number {
    if (this.sizeMode === 'uniform') return LAYOUT.fileRadius
    if (this.sizeMode === 'bytes' && sizeKnown && sizeBytes > 0) {
      return fileRadiusForBytes(sizeBytes, this.sizeReferenceBytes)
    }
    // Unknown sizes (or activity mode): fall back to line activity.
    return fileRadiusForActivity(activity, Math.max(8, this.maxActivity))
  }

  /** Switch how file circles are sized and rewrite every radius. */
  setSizeMode(mode: SizeMode): void {
    if (mode === this.sizeMode) return
    this.sizeMode = mode
    for (const node of this.nodeList) {
      if (node.kind !== 'file') continue
      node.radius = this.fileRadiusFor(node.sizeBytes, node.activity, node.sizeKnown)
    }
    this.needsFullSync = true
  }

  get currentSizeMode(): SizeMode {
    return this.sizeMode
  }

  /**
   * Attach host-reported file sizes (path → bytes).
   * Files that are not in the map keep their activity-based fallback.
   */
  setFileSizes(sizes: Map<string, number>): void {
    if (sizes.size === 0) return
    // Keep the map: files created later (or re-added after a delete) must pick
    // up their size too, not just the nodes that already exist.
    let scaleChanged = false
    for (const [path, bytes] of sizes) {
      if (!this.fileSizes.has(path)) scaleChanged = true
      this.fileSizes.set(path, bytes)
      if (bytes > this.maxBytes) this.maxBytes = bytes
    }
    if (scaleChanged) {
      const reference = sizeReferenceFrom(this.fileSizes.values())
      if (reference !== this.sizeReferenceBytes) {
        this.sizeReferenceBytes = reference
        scaleChanged = true
      }
    }

    let touched = 0
    for (const node of this.nodeList) {
      if (node.kind !== 'file') continue
      const bytes = this.fileSizes.get(node.path)
      if (bytes === undefined) continue
      if (node.sizeKnown && node.sizeBytes === bytes) continue
      node.sizeBytes = bytes
      node.sizeKnown = true
      touched += 1
    }

    // Recompute every radius when the reference changed, otherwise only the
    // nodes that actually received a size.
    if (scaleChanged) {
      for (const node of this.nodeList) {
        if (node.kind !== 'file') continue
        node.radius = this.fileRadiusFor(node.sizeBytes, node.activity, node.sizeKnown)
      }
    } else if (touched > 0) {
      for (const node of this.nodeList) {
        if (node.kind !== 'file') continue
        const bytes = this.fileSizes.get(node.path)
        if (bytes === undefined) continue
        node.radius = this.fileRadiusFor(node.sizeBytes, node.activity, node.sizeKnown)
      }
    }
    if (scaleChanged || touched > 0) {
      this.needsFullSync = true
      // Gource's layout uses a fixed file diameter; visual sphere sizes can
      // change without moving any ring slot.
    }
  }

  /** Reference values used by the size legend in the UI. */
  get sizeReference(): { bytes: number; activity: number; mode: SizeMode } {
    return {
      bytes: this.sizeReferenceBytes,
      activity: Math.max(8, this.maxActivity),
      mode: this.sizeMode,
    }
  }

  /** Number of file nodes whose size is known, and the total file count. */
  sizeCoverage(): { known: number; total: number; bytes: number } {
    let known = 0
    let total = 0
    let bytes = 0
    for (const node of this.nodeList) {
      if (node.kind !== 'file') continue
      total += 1
      if (node.sizeKnown) {
        known += 1
        bytes += node.sizeBytes
      }
    }
    return { known, total, bytes }
  }

  /* ------------------------------------------------------------------ *
   * Visibility bookkeeping
   * ------------------------------------------------------------------ */

  private recordToggle(nodeId: number, index: number): void {
    if (this.firstToggle[nodeId] === undefined) {
      this.firstToggle[nodeId] = index
      return
    }
    const list = this.extraToggles.get(nodeId)
    if (list) list.push(index)
    else this.extraToggles.set(nodeId, [index])
  }

  /** True when the node is visible at `index` (odd number of toggles ≤ index). */
  private isVisible(nodeId: number, index: number): boolean {
    const first = this.firstToggle[nodeId]
    if (first === undefined || first > index) return false
    let count = 1
    const extras = this.extraToggles.get(nodeId)
    if (extras) {
      for (const toggle of extras) {
        if (toggle <= index) count += 1
        else break
      }
    }
    return count % 2 === 1
  }

  private refreshVisibility(index: number): void {
    this.visibleFiles = 0
    for (const node of this.nodeList) {
      const visible = this.isVisible(node.id, index)
      node.visible = visible
      if (visible && node.kind === 'file') this.visibleFiles += 1
    }
  }

  /* ------------------------------------------------------------------ *
   * Playback
   * ------------------------------------------------------------------ */

  /** Apply commits until `index` has been consumed. Returns how many were applied. */
  applyUpTo(index: number): number {
    let applied = 0
    while (this.currentIndex < index) {
      const next = this.currentIndex + 1
      if (next >= this.commits.length) break
      this.applyCommit(next)
      applied += 1
    }
    return applied
  }

  /**
   * Move to a commit index without replaying effects.
   *
   * Node state (counters) always reflects the highest applied index, while the
   * visible flags and the author set are re-derived for the requested index.
   */
  seek(index: number): void {
    const target = Math.max(-1, Math.min(this.commits.length - 1, Math.floor(index)))
    if (target === this.currentIndex) return

    // Seeking forward past everything applied so far must still materialize the
    // tree: node state is built by applying commits, so replay them silently.
    const applied = target > this.maxAppliedIndex
    if (applied) this.applyUpTo(target)

    this.refreshVisibility(target)
    this.currentIndex = target
    this.time = target >= 0 ? this.scheduleTime(target) : 0
    this.authorList.clear()
    this.activitySamples = []

    const from = Math.max(0, target - this.options.seekAuthorWindow + 1)
    for (let position = from; position <= target; position += 1) {
      const commit = this.commits[position]
      if (!commit) continue
      const author = this.touchAuthor(commit)
      if (!author) continue
      author.appliedCommits += 1
      author.lastActiveAt = this.scheduleTime(position)
      author.visible = position >= Math.max(0, target - 2)
      const node = this.lastTouchedNode(commit)
      if (node) {
        author.targetNodeId = node.id
        author.target = { ...node.position }
        if (author.appliedCommits === 1) {
          author.position = { ...node.position }
          author.velocity = { x: 0, y: 0, z: 0 }
        }
      }
    }

    this.events = []
    this.needsFullSync = true
    this.movingNodes.clear()
    this.movedNodes = []
    if (this.dynamicLayout) {
      // Recompute the visible tree and settle the Gource physics; a fresh
      // forward replay starts from the same initial positions as playback.
      this.reflowAll()
    } else {
      // Static mode: place everything on its path-derived position instantly.
      for (const node of this.nodeList) {
        node.position = { ...node.targetPosition }
      }
    }
    for (const node of this.nodeList) this.movedNodes.push(node.id)
  }

  private applyCommit(index: number): void {
    const commit = this.commits[index]
    if (!commit) return
    const fresh = index > this.maxAppliedIndex
    if (fresh) this.maxAppliedIndex = index
    this.time = this.scheduleTime(index)
    this.currentIndex = index

    const author = this.touchAuthor(commit)
    if (author) {
      author.appliedCommits += 1
      author.lastActiveAt = this.time
      author.visible = true
    }

    const touched: SimNode[] = []
    this.pendingReflow.clear()
    for (const change of commit.changes) {
      const node = this.applyChange(change, index, author, fresh)
      if (node) touched.push(node)
    }
    if (this.pendingReflow.size > 0) this.reflowDirs(this.pendingReflow)
    this.pendingReflow.clear()

    if (author) {
      const focus = touched.length > 0 ? touched[touched.length - 1] : this.root
      author.targetNodeId = focus.id
      if (touched.length > 1) {
        let x = 0
        let y = 0
        let z = 0
        for (const node of touched) {
          x += node.position.x
          y += node.position.y
          z += node.position.z
        }
        author.target = { x: x / touched.length, y: y / touched.length, z: z / touched.length }
      } else {
        author.target = { ...focus.position }
      }

      // A brand new avatar flies in from outside the tree instead of appearing
      // on top of the file it is about to touch.
      if (author.appliedCommits <= 1 && this.currentIndex > 0) {
        author.position = spawnPositionFor(author, focus.position)
        author.velocity = { x: 0, y: 0, z: 0 }
      }

      // Tether the author to every file this commit touched.
      this.attachTethers(author, touched, focus, commit.changes)

      this.pushEvent({
        type: 'author',
        author,
        node: focus,
        kind: focus.lastKind ?? 'modify',
        strength: touched.length,
      })
    }

    if (touched.length > 0) this.recordActivity(touched[touched.length - 1].position)
    this.pushEvent({ type: 'commit', commit, author })
  }

  private applyChange(
    change: TimelineFileChange,
    index: number,
    author: SimAuthor | null,
    fresh: boolean,
  ): SimNode | null {
    if (change.kind === 'rename' && change.from) {
      const existing = this.nodeByPath.get(change.from)
      if (existing && existing.kind === 'file') return this.renameNode(existing, change.path, index, change, author, fresh)
      // A rename from an unknown source is indistinguishable from an addition.
    }

    if (change.kind === 'delete') {
      const node = this.ensureFile(change.path, index, fresh)
      if (node.visible) {
        node.visible = false
        if (fresh) this.recordToggle(node.id, index)
        this.visibleFiles = Math.max(0, this.visibleFiles - 1)
        this.pendingReflow.add(node.parent)
      }
      if (fresh) {
        node.lastKind = 'delete'
        node.lastChangeIndex = index
        node.changes += 1
        node.deletions += change.deletions
        this.totalDeletions += change.deletions
      }
      this.pushEvent({ type: 'node-changed', node, kind: 'delete' })
      this.pushEvent({ type: 'node-removed', node })
      this.pushEvent({ type: 'activity', node, kind: 'delete', strength: change.deletions + 1 })
      if (author) author.lastKind = 'delete'
      return node
    }

    const node = this.ensureFile(change.path, index, fresh)
    const kind: ChangeKind = node.changes === 0 ? 'add' : 'modify'
    if (fresh) {
      node.lastKind = kind
      node.lastChangeIndex = index
      node.changes += 1
      node.additions += change.additions
      node.deletions += change.deletions
      node.activity += change.additions + change.deletions
      this.maxActivity = Math.max(this.maxActivity, node.activity)
      this.totalAdditions += change.additions
      this.totalDeletions += change.deletions
      node.radius = this.fileRadiusFor(node.sizeBytes, node.activity, node.sizeKnown)
      node.clusterRadius = node.radius
    }
    this.pushEvent({ type: 'node-changed', node, kind })
    this.pushEvent({ type: 'activity', node, kind, strength: change.additions + change.deletions + 1 })
    if (author) author.lastKind = kind
    return node
  }

  private renameNode(
    node: SimNode,
    newPath: string,
    index: number,
    change: TimelineFileChange,
    author: SimAuthor | null,
    fresh: boolean,
  ): SimNode {
    const oldPath = node.path
    if (node.path === newPath) return node
    const { parent: parentPath, name } = splitPath(newPath)
    const parent = this.ensureDirectory(parentPath, index, fresh)
    const oldParentId = node.parent
    if (node.parent !== parent.id) {
      const previousParent = this.nodeList[node.parent]
      previousParent.children = previousParent.children.filter((id) => id !== node.id)
      node.parent = parent.id
      parent.children.push(node.id)
    }
    this.nodeByPath.delete(oldPath)
    this.nodeByPath.set(newPath, node)
    node.movedFrom = { ...node.position }
    node.path = newPath
    node.name = name
    if (this.dynamicLayout) {
      this.ensurePhysicsSize()
      // A renamed file is a fresh local file in its new directory.
      this.fileLocal[node.id] = { x: 0, y: 0 }
      this.fileDest[node.id] = { x: 0, y: 0 }
      node.position = { ...parent.position }
      node.targetPosition = { ...parent.position }
    } else {
      node.position = addVec(parent.position, fileOffset(newPath))
      node.targetPosition = { ...node.position }
    }
    // Sizes belong to paths: a renamed file takes its new path's size.
    const renamedSize = this.fileSizes.get(newPath)
    if (renamedSize !== undefined) {
      node.sizeBytes = renamedSize
      node.sizeKnown = true
      this.maxBytes = Math.max(this.maxBytes, renamedSize)
    }
    if (fresh) {
      node.lastKind = 'rename'
      node.lastChangeIndex = index
      node.changes += 1
      node.additions += change.additions
      node.deletions += change.deletions
      this.totalAdditions += change.additions
      this.totalDeletions += change.deletions
    }
    this.pushEvent({ type: 'node-changed', node, kind: 'rename' })
    this.pushEvent({ type: 'activity', node, kind: 'rename', strength: change.additions + change.deletions + 1 })
    if (author) author.lastKind = 'rename'
    // Reflow both the old and the new directory (and their ancestors).
    if (oldParentId !== node.parent) this.pendingReflow.add(oldParentId)
    this.pendingReflow.add(node.parent)
    return node
  }

  /** Get or create a file node, creating missing parent directories. */
  private ensureFile(path: string, index: number, fresh: boolean): SimNode {
    this.ensurePhysicsSize()
    const existing = this.nodeByPath.get(path)
    if (existing) {
      if (!existing.visible) {
        existing.visible = true
        if (fresh) this.recordToggle(existing.id, index)
        this.visibleFiles += 1
        // The folders on its path may still be hidden — a restart rewinds to
        // before the first commit, which hides everything — so bring them back
        // with the file that is being touched.
        const { parent: parentPath } = splitPath(path)
        this.ensureDirectory(parentPath, index, fresh)
        // A file that reappears is a new file in Gource's file list (the
        // removed RFile was deleted), so it takes the last ring slot.
        const currentParent = this.nodeList[existing.parent]
        if (currentParent) {
          const at = currentParent.children.indexOf(existing.id)
          if (at >= 0) {
            currentParent.children.splice(at, 1)
            currentParent.children.push(existing.id)
          }
        }
        if (this.dynamicLayout) {
          const parent = this.nodeList[existing.parent]
          this.fileLocal[existing.id] = { x: 0, y: 0 }
          this.fileDest[existing.id] = { x: 0, y: 0 }
          if (parent) {
            existing.position = { ...parent.position }
            existing.targetPosition = { ...parent.position }
          }
        } else {
          this.movingNodes.add(existing.id)
        }
        this.pendingReflow.add(existing.parent)
      }
      return existing
    }
    const { parent: parentPath, name } = splitPath(path)
    const parent = this.ensureDirectory(parentPath, index, fresh)
    const position = this.dynamicLayout
      ? { ...parent.position }
      : addVec(parent.position, fileOffset(path))
    const node: SimNode = {
      id: this.nodeList.length,
      path,
      name,
      kind: 'file',
      parent: parent.id,
      children: [],
      position,
      targetPosition: { ...position },
      radius: LAYOUT.fileRadius,
      clusterRadius: LAYOUT.fileRadius,
      ownDiscRadius: LAYOUT.fileRadius,
      contentRadius: LAYOUT.fileRadius,
      subtreeArea: 0,
      positionInitialized: true,
      sizeBytes: 0,
      sizeKnown: false,
      activity: 0,
      bornIndex: index,
      lastChangeIndex: index,
      lastKind: null,
      changes: 0,
      additions: 0,
      deletions: 0,
      visible: true,
    }
    const knownSize = this.fileSizes.get(path)
    if (knownSize !== undefined) {
      node.sizeBytes = knownSize
      node.sizeKnown = true
      this.maxBytes = Math.max(this.maxBytes, knownSize)
    }
    node.radius = this.fileRadiusFor(node.sizeBytes, node.activity, node.sizeKnown)
    node.clusterRadius = node.radius
    this.nodeList.push(node)
    this.ensurePhysicsSize()
    this.fileLocal[node.id] = { x: 0, y: 0 }
    this.fileDest[node.id] = { x: 0, y: 0 }
    this.nodeByPath.set(path, node)
    parent.children.push(node.id)
    if (fresh) this.recordToggle(node.id, index)
    this.visibleFiles += 1
    this.pushEvent({ type: 'node-added', node })
    // The directory's ring slots are recomputed once per commit; the file
    // itself starts at its directory and eases to its slot at Gource's speed.
    this.pendingReflow.add(parent.id)
    if (!this.dynamicLayout) this.snapToTarget(node)
    return node
  }

  /** Get or create a directory node. */
  ensureDirectory(path: string, index: number, fresh: boolean): SimNode {
    // A directory that was hidden (a restart rewinds to before the first
    // commit, which hides everything) becomes visible again as soon as one of
    // its files is touched — otherwise the files come back without their
    // folders.
    if (!path) {
      if (!this.root.visible) {
        this.root.visible = true
        if (fresh) this.recordToggle(this.root.id, index)
      }
      return this.root
    }
    this.ensurePhysicsSize()
    const existing = this.nodeByPath.get(path)
    if (existing) {
      if (!existing.visible) {
        existing.visible = true
        if (fresh) this.recordToggle(existing.id, index)
        this.pendingReflow.add(existing.id)
        if (!this.dynamicLayout) this.movingNodes.add(existing.id)
        // The whole chain above may still be hidden, so walk it up. A project
        // volume hangs directly off the root instead of an owner directory.
        const { parent: parentPath } = splitPath(path)
        this.ensureDirectory(this.projectRoots.has(path) ? '' : parentPath, index, fresh)
      }
      return existing
    }
    const { parent: parentPath, name } = splitPath(path)
    const isProjectRoot = this.projectRoots.has(path)
    const parent = this.ensureDirectory(isProjectRoot ? '' : parentPath, index, fresh)
    const depth = depthOfPath(path)
    let position: Vec3
    if (this.dynamicLayout) {
      // RDirNode::setInitialPosition uses the parent's direction from the
      // grandparent plus vec2Hash(path). Initialize on creation so the first
      // rendered frame already has every directory at its Gource start point.
      const grandparent = parent.parent >= 0 ? this.nodeList[parent.parent] : undefined
      const initial = gourceInitialPosition(
        `${path}/`,
        parent.position,
        grandparent ? grandparent.position : null,
      )
      position = { x: initial.x, y: initial.y, z: 0 }
    } else {
      position = addVec(parent.position, directoryOffset(path, depth))
    }
    const node: SimNode = {
      id: this.nodeList.length,
      path,
      name,
      kind: 'dir',
      parent: parent.id,
      children: [],
      position,
      targetPosition: { ...position },
      radius: LAYOUT.dirRadius * (1 + Math.min(0.6, hashUnit(path, 7) * 0.6)),
      clusterRadius: gourceDirRadius(0),
      ownDiscRadius: gourceParentRadius(0),
      contentRadius: 0,
      subtreeArea: 0,
      positionInitialized: true,
      sizeBytes: 0,
      sizeKnown: false,
      activity: 0,
      bornIndex: index,
      lastChangeIndex: index,
      lastKind: null,
      changes: 0,
      additions: 0,
      deletions: 0,
      visible: true,
      ...(isProjectRoot ? { projectKey: path } : {}),
    }
    this.nodeList.push(node)
    this.ensurePhysicsSize()
    this.nodeByPath.set(path, node)
    parent.children.push(node.id)
    this.dirCount += 1
    if (fresh) this.recordToggle(node.id, index)
    this.pushEvent({ type: 'node-added', node })
    return node
  }

  private touchAuthor(commit: TimelineCommit): SimAuthor | null {
    const existing = this.authorList.get(commit.authorId)
    if (existing) return existing
    const author = this.authorById.get(commit.authorId)
    if (!author) return null
    const state: SimAuthor = {
      author,
      position: { ...ORIGIN },
      velocity: { x: 0, y: 0, z: 0 },
      target: { ...ORIGIN },
      targetNodeId: this.root.id,
      lastActiveAt: this.time,
      appearedAt: this.time,
      appliedCommits: 0,
      lastKind: null,
      visible: true,
      tethers: [],
    }
    this.authorList.set(author.id, state)
    return state
  }

  private lastTouchedNode(commit: TimelineCommit): SimNode | null {
    for (let index = commit.changes.length - 1; index >= 0; index -= 1) {
      const node = this.nodeByPath.get(commit.changes[index].path)
      if (node) return node
    }
    return null
  }

  /** Remember which files a commit touched so beams can be drawn to them. */
  private attachTethers(author: SimAuthor, touched: SimNode[], fallback: SimNode, changes: TimelineFileChange[]): void {
    // Strength per file: how much this particular file changed.
    const strengthOf = (path: string): number => {
      let lines = 0
      let bytes = 0
      for (const change of changes) {
        if (change.path !== path) continue
        lines += change.additions + change.deletions
        // A big file changing at all is a bigger event than a tiny one.
        if (change.sizeBytes !== undefined) bytes = Math.max(bytes, change.sizeBytes)
      }
      // Line churn dominates, with the file's size as a secondary factor.
      return Math.max(lines, bytes / 200, 1)
    }
    const until = this.time + this.options.tetherDuration
    const targets = touched.length > 0 ? touched : [fallback]
    for (const node of targets) {
      const kind = node.lastKind ?? 'modify'
      const strength = strengthOf(node.path)
      this.maxChangeStrength = Math.max(this.maxChangeStrength, strength)
      const existing = author.tethers.find((tether) => tether.nodeId === node.id)
      if (existing) {
        existing.kind = kind
        existing.start = this.time
        existing.until = until
        existing.strength = strength
        existing.reference = this.maxChangeStrength
        continue
      }
      author.tethers.push({
        nodeId: node.id,
        kind,
        start: this.time,
        until,
        strength,
        reference: this.maxChangeStrength,
      })
    }
    if (author.tethers.length > this.options.maxTethers) {
      author.tethers.splice(0, author.tethers.length - this.options.maxTethers)
    }
  }

  /**
   * Advance avatar motion and fade idle authors. Called once per frame.
   *
   * Motion is a critically damped spring with a speed limit: avatars travel
   * visibly between files (like Gource) instead of teleporting, and they settle
   * without oscillating.
   */
  update(dt: number, time: number): void {
    // Track the playback clock: tethers and highlights are timed in simulated
    // seconds, so they scale with the playback speed like the commits do.
    this.time = time
    const step = Math.min(Math.max(dt, 0), 0.1)
    const stiffness = this.options.motionStiffness
    const damping = 2 * Math.sqrt(stiffness)
    if (this.dynamicLayout) {
      // Gource physics: one capped frame step per update.
      this.stepGource(dt)
    } else if (this.movingNodes.size > 0) {
      const rate = 1 - Math.exp(-step * LAYOUT.reflowRate)
      for (const id of this.movingNodes) {
        const node = this.nodeList[id]
        if (!node) {
          this.movingNodes.delete(id)
          continue
        }
        const target = node.targetPosition
        const nx = node.position.x + (target.x - node.position.x) * rate
        const ny = node.position.y + (target.y - node.position.y) * rate
        node.position = { x: nx, y: ny, z: 0 }
        this.movedNodes.push(id)
        const remainingX = target.x - nx
        const remainingY = target.y - ny
        if (remainingX * remainingX + remainingY * remainingY < 0.0025) {
          node.position = { ...target }
          this.movingNodes.delete(id)
        }
      }
    }

    for (const author of this.authorList.values()) {
      const dx = author.target.x - author.position.x
      const dy = author.target.y - author.position.y
      const dz = author.target.z - author.position.z
      // Spring acceleration towards the target, with damping.
      let vx = author.velocity.x + (dx * stiffness - author.velocity.x * damping) * step
      let vy = author.velocity.y + (dy * stiffness - author.velocity.y * damping) * step
      let vz = author.velocity.z + (dz * stiffness - author.velocity.z * damping) * step

      // Clamp the speed so a far away target cannot cause a jump.
      const speed = Math.hypot(vx, vy, vz)
      const limit = this.options.maxSpeed
      if (speed > limit) {
        const scale = limit / speed
        vx *= scale
        vy *= scale
        vz *= scale
      }

      author.velocity = { x: vx, y: vy, z: vz }
      author.position = {
        x: author.position.x + vx * step,
        y: author.position.y + vy * step,
        z: author.position.z + vz * step,
      }

      if (author.tethers.length > 0) {
        author.tethers = author.tethers.filter((tether) => tether.until > time)
      }

      if (author.visible && time - author.lastActiveAt > this.options.idleTimeout) {
        author.visible = false
        this.pushEvent({ type: 'author', author, node: null, kind: author.lastKind ?? 'modify', strength: 0 })
      }
    }
  }

  /** True while the author is travelling (used for trails). */
  authorSpeed(author: SimAuthor): number {
    return Math.hypot(author.velocity.x, author.velocity.y)
  }

  /** Drop long-idle authors so memory stays bounded on huge histories. */
  pruneAuthors(time: number, keep: number): void {
    if (this.authorList.size <= keep) return
    const sorted = [...this.authorList.values()].sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    for (const author of sorted.slice(keep)) {
      if (time - author.lastActiveAt > 30) this.authorList.delete(author.author.id)
    }
  }

  private recordActivity(position: Vec3): void {
    this.activitySamples.push({ position: { ...position }, time: this.time })
    if (this.activitySamples.length > 64) this.activitySamples.shift()
  }

  /** Centroid of recent activity, used as the default camera focus. */
  recentActivityCenter(windowSeconds: number): Vec3 | null {
    const cutoff = this.time - windowSeconds
    let x = 0
    let y = 0
    let z = 0
    let count = 0
    for (let index = this.activitySamples.length - 1; index >= 0; index -= 1) {
      const sample = this.activitySamples[index]
      if (sample.time < cutoff) break
      x += sample.position.x
      y += sample.position.y
      z += sample.position.z
      count += 1
    }
    if (count === 0) return null
    return { x: x / count, y: y / count, z: z / count }
  }

  /** Centroid of the currently visible authors. */
  authorCentroid(): Vec3 | null {
    let x = 0
    let y = 0
    let z = 0
    let count = 0
    for (const author of this.authorList.values()) {
      if (!author.visible) continue
      x += author.position.x
      y += author.position.y
      z += author.position.z
      count += 1
    }
    if (count === 0) return null
    return { x: x / count, y: y / count, z: z / count }
  }

  /** Bounding box of the currently visible nodes (for camera framing). */
  bounds(): { center: Vec3; radius: number } {
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const node of this.nodeList) {
      if (!node.visible) continue
      const { position } = node
      if (position.x < minX) minX = position.x
      if (position.y < minY) minY = position.y
      if (position.x > maxX) maxX = position.x
      if (position.y > maxY) maxY = position.y
    }
    if (!Number.isFinite(minX)) return { center: { ...ORIGIN }, radius: 10 }
    const center = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: 0 }
    const radius = Math.max(6, Math.hypot(maxX - minX, maxY - minY) / 2)
    return { center, radius }
  }

  stats(): SimulationStats {
    let dirs = 0
    let active = 0
    for (const node of this.nodeList) if (node.kind === 'dir') dirs += 1
    for (const author of this.authorList.values()) if (author.visible) active += 1
    return {
      nodes: this.nodeList.length,
      files: this.nodeList.length - dirs - 1,
      dirs,
      visibleFiles: this.visibleFiles,
      appliedCommits: this.currentIndex + 1,
      totalCommits: this.commits.length,
      activeAuthors: active,
      additions: this.totalAdditions,
      deletions: this.totalDeletions,
    }
  }

  private pushEvent(event: SimEvent): void {
    this.events.push(event)
  }

  drainEvents(): SimEvent[] {
    if (this.events.length === 0) return []
    const events = this.events
    this.events = []
    return events
  }
}

function clampRadius(value: number): number {
  return Math.min(LAYOUT.maxFileRadius, Math.max(LAYOUT.minFileRadius, value))
}

/** Exponent applied to the normalised size; >1 spreads the mid range apart. */
const SIZE_CURVE = 1.35

/**
 * Circle radius for a file of `bytes` bytes, given the reference size (the
 * 95th percentile of the repository, so a single generated file cannot squash
 * everything else).
 *
 * The mapping is logarithmic with a mild power curve: circle sizes stay
 * readable across four orders of magnitude while differences between ordinary
 * files remain clearly visible. The UI legend uses the same function.
 */
export function fileRadiusForBytes(bytes: number, referenceBytes: number): number {
  const reference = Math.max(1024, referenceBytes)
  const normalised = Math.log1p(Math.max(0, bytes)) / Math.log1p(reference)
  const shaped = Math.pow(Math.min(1, Math.max(0, normalised)), SIZE_CURVE)
  return clampRadius(LAYOUT.minFileRadius + (LAYOUT.maxFileRadius - LAYOUT.minFileRadius) * shaped)
}

/** 95th percentile of a list of sizes, used as the size reference. */
export function sizeReferenceFrom(sizes: Iterable<number>): number {
  const values = [...sizes].filter((value) => Number.isFinite(value) && value > 0).sort((a, b) => a - b)
  if (values.length === 0) return 1024
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * 0.95) - 1))
  return Math.max(1024, values[index])
}

/** Circle radius used when only line activity is known. */
export function fileRadiusForActivity(activity: number, referenceActivity: number): number {
  const reference = Math.max(8, referenceActivity)
  const ratio = Math.log1p(Math.max(0, activity)) / Math.log1p(reference)
  return clampRadius(LAYOUT.fileRadius * (0.7 + 0.9 * ratio))
}

/**
 * Deterministic "fly in" start position: outside the tree, in the direction of
 * the node the author is heading to, so the avatar enters from the edge.
 */
function spawnPositionFor(author: SimAuthor, target: Vec3): Vec3 {
  const length = Math.hypot(target.x, target.y)
  if (length < 0.001) return { x: target.x + 30, y: target.y + 18, z: 0 }
  const scale = 1.55
  const jitter = (hashUnit(author.author.id, 5) - 0.5) * 12
  return {
    x: target.x * scale + jitter,
    y: target.y * scale + jitter * 0.6,
    z: 0,
  }
}
