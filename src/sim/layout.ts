/**
 * Planar (2D) layout helpers and a faithful port of Gource's directory/file
 * positioning physics.
 *
 * The static layout helpers at the top are used when the dynamic layout is
 * disabled. The Gource section below follows the original implementation in
 * `src/dirnode.cpp` and `src/file.cpp` of Gource:
 *
 *  - directory areas/radii (`RDirNode::calcRadius`),
 *  - file ring destinations (`RDirNode::updateFilePositions` / `calcFileDest`),
 *  - directory forces (`RDirNode::applyForces` / `applyForceDir`),
 *  - directory integration (`RDirNode::move`),
 *  - file easing (`RFile::logic`),
 *  - deterministic starting positions and hashing (`RDirNode::setInitialPosition`,
 *    `vec2Hash` from Core/stringhash.cpp).
 *
 * Everything lives on the XY plane; `z` is kept at 0.
 */

export interface Vec2 {
  x: number
  y: number
}

export interface Vec3 {
  x: number
  y: number
  /** Always 0 in the 2D scene. */
  z: number
}

/** FNV-1a hash, stable across runs and platforms (static layout / visuals). */
export function hashString(text: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Deterministic pseudo-random value in [0,1) from a hash and salt. */
export function hashUnit(text: string, salt: number): number {
  return (hashString(`${salt}:${text}`) % 100000) / 100000
}

export const LAYOUT = {
  /** Distance from a directory to its child directories at depth 1 (static layout). */
  baseDistance: 9,
  /** Additional distance per level of depth (static layout). */
  distancePerDepth: 2.4,
  /** Innermost radius at which a directory's files start (static layout). */
  fileRingRadius: 1.1,
  /** How fast nodes ease towards a new static layout position (per second). */
  reflowRate: 4.5,
  /** Visual sphere radii (world units). Gource's own file/physics dimensions are in GOURCE. */
  dirRadius: 2.0,
  fileRadius: 2.72,
  /** Root node scale multiplier. */
  rootRadius: 1.15,
  /** Log size mapping bounds for file spheres. */
  minFileRadius: 1.2,
  maxFileRadius: 4.2,
}

/**
 * Original Gource dimensions and constants (Gource world units).
 *
 * They are deliberately reproduced verbatim so the physics is numerically the
 * same as Gource's `RDirNode` / `RFile`, including the slightly different
 * wording of the two radius formulas:
 *   dir_radius    = max(1, sqrt(dir_area)) * 1.5
 *   parent_radius = max(1, sqrt(total_file_area) * 1.5)
 */
export const GOURCE = {
  /** gGourceFileDiameter (file.cpp). */
  fileDiameter: 8.0,
  /** RFile visual size = fileDiameter * 1.05, radius = size * 0.5. */
  fileSize: 8.4,
  fileRadius: 4.2,
  /** Radius used for area accounting: fileDiameter * 0.5. */
  paddedFileRadius: 4.0,
  /** Area reserved by one file in a directory. */
  fileArea: Math.PI * 4.0 * 4.0,
  /** gGourceDirPadding (dirnode.cpp). */
  dirPadding: 1.5,
  /** gGourceForceGravity (dirnode.cpp). */
  gravity: 10.0,
  /** Default elasticity (gGourceSettings.elasticity, default 0.0). */
  elasticity: 0.0,
  /** RFile::speed (file.cpp). */
  fileSpeed: 5.0,
  /** gStringHashSeed (Core/stringhash.cpp default). */
  hashSeed: 31,
  /** gGourceMaxQuadTreeDepth (gource.cpp). */
  maxQuadTreeDepth: 6,
  /** Minimum directory/own radius in Gource units. */
  minRadius: 1.0,
  /** Default Gource frame cap max_tick_rate = 1/60. */
  maxStep: 1 / 60,
  /** Physics steps used when a snapshot has to settle immediately (seek/filter). */
  settleSteps: 180,
  /** Extra clearance between the enclosing circles of two project volumes. */
  projectGap: 6.0,
}

export function depthOfPath(path: string): number {
  if (!path) return 0
  let depth = 0
  for (let index = 0; index < path.length; index += 1) if (path.charCodeAt(index) === 47) depth += 1
  return depth + 1
}

const GOLDEN = 2.399963229728653

/**
 * Position of a directory node relative to its parent directory (static layout).
 * The angle is hashed from the full path, with a golden-angle term so sibling
 * directories spread around the parent instead of stacking on one axis.
 */
export function directoryOffset(path: string, depth: number): Vec3 {
  const angle = hashUnit(path, 1) * Math.PI * 2 + depth * GOLDEN
  const distance =
    LAYOUT.baseDistance + depth * LAYOUT.distancePerDepth + hashUnit(path, 3) * LAYOUT.baseDistance * 0.45
  return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, z: 0 }
}

/**
 * Position of a file node relative to its directory when the dynamic layout is
 * disabled (or before a directory has been laid out).
 */
export function fileOffset(path: string): Vec3 {
  const angle = hashUnit(path, 11) * Math.PI * 2
  const distance = LAYOUT.fileRingRadius + hashUnit(path, 13) * 0.8
  return { x: Math.cos(angle) * distance, y: Math.sin(angle) * distance, z: 0 }
}

export function addVec(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: 0 }
}

export function distance(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return Math.sqrt(dx * dx + dy * dy)
}

export function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: 0 }
}

export const ORIGIN: Vec3 = { x: 0, y: 0, z: 0 }

/* -------------------------------------------------------------------------- *
 * Gource hashing (Core/stringhash.cpp)
 * -------------------------------------------------------------------------- */

/**
 * Gource's `stringHash`:
 *
 *   int val = 0; int n = str.size();
 *   for (int i = 0; i < n; i++) val = val + str[i] * (gStringHashSeed ^ (n - i));
 *   if (val < 0) val = -val;
 *
 * `int` is 32-bit and overflow wraps (via Math.imul here).
 */
const utf8 = new TextEncoder()

export function gourceStringHash(text: string, seed = GOURCE.hashSeed): number {
  // Gource iterates a std::string (UTF-8 bytes); on the usual signed-char
  // platform each byte 0x80..0xff contributes as a negative int.
  const bytes = utf8.encode(text)
  let val = 0
  const n = bytes.length
  for (let index = 0; index < n; index += 1) {
    const code = (bytes[index] << 24) >> 24
    const term = (seed ^ (n - index)) | 0
    val = (val + Math.imul(code, term)) | 0
  }
  if (val < 0) val = -val
  return val
}

/** Core/vectors.cpp `normalise`: returns v unchanged for a zero vector. */
export function normalise(x: number, y: number): Vec2 {
  const length = Math.sqrt(x * x + y * y)
  if (length > 0) return { x: x / length, y: y / length }
  return { x, y }
}

/** Core/stringhash.cpp `vec2Hash`. */
export function gourceVec2Hash(text: string, seed = GOURCE.hashSeed): Vec2 {
  const hash = gourceStringHash(text, seed)
  const x = ((Math.trunc(hash / 7) % 255) - 127) | 0
  const y = ((Math.trunc(hash / 3) % 255) - 127) | 0
  return normalise(x, y)
}

/* -------------------------------------------------------------------------- *
 * Gource radii (RDirNode::calcRadius)
 * -------------------------------------------------------------------------- */

/** Directory area from its whole subtree: `max(1, sqrt(area)) * 1.5`. */
export function gourceDirRadius(area: number): number {
  return Math.max(GOURCE.minRadius, Math.sqrt(Math.max(0, area))) * GOURCE.dirPadding
}

/**
 * Radius of a directory's own files: `max(1, sqrt(area) * 1.5)`.
 * This is Gource's `parent_radius`, which children are placed against.
 */
export function gourceParentRadius(ownFileArea: number): number {
  return Math.max(GOURCE.minRadius, Math.sqrt(Math.max(0, ownFileArea)) * GOURCE.dirPadding)
}

/* -------------------------------------------------------------------------- *
 * Gource file rings (RDirNode::updateFilePositions / calcFileDest)
 * -------------------------------------------------------------------------- */

export interface GourceFilePlacement {
  /** Local destination relative to the directory (dest * distance). */
  x: number
  y: number
  /** Ring distance d in Gource units. */
  distance: number
  /** Unit destination vector. */
  destX: number
  destY: number
  /** Zero-based ring number (0 = first file at the directory centre). */
  ring: number
}

/**
 * `RDirNode::calcFileDest`: place `fileNo` of `maxFiles` evenly around a ring.
 * Gource uses `(sin(2π f), cos(2π f))` with a half-slot offset.
 */
export function gourceCalcFileDest(maxFiles: number, fileNo: number): Vec2 {
  const count = Math.max(1, maxFiles)
  const arc = 1.0 / count
  const frac = arc * 0.5 + arc * fileNo
  return { x: Math.sin(frac * Math.PI * 2.0), y: Math.cos(frac * Math.PI * 2.0) }
}

/**
 * Exact port of `RDirNode::updateFilePositions` for the visible files of one
 * directory. Gource iterates its file list in insertion order, skipping hidden
 * files; the returned array therefore corresponds to visible files in order.
 *
 * The first file sits at distance 0 (directory centre), then rings step
 * outwards by one file diameter (8 units) with capacities floor(diameter * π):
 * 1, 6, 9, 12, ...
 */
export function gourceUpdateFilePositions(visibleFiles: number): GourceFilePlacement[] {
  const placements: GourceFilePlacement[] = []
  if (visibleFiles <= 0) return placements

  let maxFiles = 1
  let diameter = 1
  let fileNo = 0
  let d = 0.0
  let ring = 0
  let filesLeft = visibleFiles

  while (filesLeft > 0) {
    // Gource processes one visible file per loop iteration.
    const dest = gourceCalcFileDest(maxFiles, fileNo)
    const px = dest.x * d
    const py = dest.y * d
    placements.push({
      x: px === 0 ? 0 : px,
      y: py === 0 ? 0 : py,
      distance: d,
      destX: dest.x,
      destY: dest.y,
      ring,
    })

    filesLeft -= 1
    fileNo += 1

    if (fileNo >= maxFiles) {
      diameter += 1
      d += GOURCE.fileDiameter
      maxFiles = Math.max(1, Math.trunc(diameter * Math.PI))
      if (filesLeft < maxFiles) {
        maxFiles = filesLeft
      }
      fileNo = 0
      ring += 1
      // Gource can end with maxFiles == 0 on the final file; the loop ends.
      if (maxFiles > 0 && filesLeft > 0 && fileNo >= maxFiles) {
        // Defensive: never loop without progress.
        maxFiles = Math.max(1, maxFiles)
      }
    }
  }

  return placements
}

/* -------------------------------------------------------------------------- *
 * Gource directory forces (RDirNode::applyForces / applyForceDir)
 * -------------------------------------------------------------------------- */

export interface GourceDirNode {
  id: number
  /** Parent directory id, -1 for the root. */
  parent: number
  children: number[]
  x: number
  y: number
  /** RDirNode::getRadius() = dir_radius (whole subtree). */
  dirRadius: number
  /** RDirNode::getParentRadius() = parent_radius (this node's own files). */
  ownRadius: number
  /** Gource isVisible()/non-empty: participates in the quadtree and sibling repulsion. */
  visible: boolean
  /** Extension used for multi-project volumes that stay in explicit ring slots. */
  fixed?: boolean
  accelX: number
  accelY: number
  prevAccelX: number
  prevAccelY: number
}

/**
 * Deterministic replacement for Gource's `rand()` in the coincident-node branch
 * of `applyForceDir`. Gource uses `(rand()%100-50, rand()%100-50)`; keeping the
 * same range and unit normalisation but deriving it from the node pair keeps
 * web-gource's deterministic replay contract.
 */
function coincidentDirection(a: number, b: number): Vec2 {
  const hash = gourceVec2Hash(`${a}:${b}`, GOURCE.hashSeed + 1)
  if (Math.abs(hash.x) + Math.abs(hash.y) > 1e-6) return hash
  const angle = ((Math.imul(a + 1, 1103515245) + b * 12345) >>> 0) % 360 * (Math.PI / 180)
  return normalise(Math.cos(angle), Math.sin(angle))
}

function isAncestor(
  ancestorId: number,
  nodeId: number,
  byId: Map<number, GourceDirNode>,
): boolean {
  let current = byId.get(nodeId)
  let guard = 0
  while (current && current.parent >= 0 && guard < 512) {
    if (current.parent === ancestorId) return true
    current = byId.get(current.parent)
    guard += 1
  }
  return false
}

function applyForceDir(self: GourceDirNode, other: GourceDirNode): void {
  if (other.id === self.id) return
  const dx = other.x - self.x
  const dy = other.y - self.y
  const posd2 = dx * dx + dy * dy
  const sumRadius = self.dirRadius + other.dirRadius
  const distance2 = posd2 - sumRadius * sumRadius
  // Original: if (distance2 > 0.0) return; touching counts as overlap.
  if (distance2 > 0) return

  const posd = Math.sqrt(posd2)
  const dist = posd - self.dirRadius - other.dirRadius

  if (posd < 0.00001) {
    const n = coincidentDirection(self.id, other.id)
    self.accelX += n.x
    self.accelY += n.y
    return
  }

  const n = normalise(dx, dy)
  self.accelX += dist * n.x
  self.accelY += dist * n.y
}

/**
 * Faithful port of `RDirNode::applyForces` (for all nodes in one pass).
 *
 * `nodes` must contain every directory (including the root, parent -1). Only
 * visible, non-fixed, non-root nodes receive forces, but fixed/ancestor nodes
 * still participate as collision targets exactly as Gource's quadtree items do.
 * A broadphase sweep replaces the QuadTree; the force equations are identical.
 */
export function gourceApplyForces(nodes: GourceDirNode[], gravity = GOURCE.gravity): void {
  if (nodes.length === 0) return
  const byId = new Map<number, GourceDirNode>()
  for (const node of nodes) {
    node.accelX = 0
    node.accelY = 0
    byId.set(node.id, node)
  }

  const active = nodes.filter((node) => node.visible)
  if (active.length === 0) return

  // Broadphase: Gource's QuadTree visits every item whose bounds (pos ± radius)
  // overlap this node's quadItemBounds. A sweep over minX reproduces that set.
  const sorted = [...active].sort((a, b) => a.x - a.dirRadius - (b.x - b.dirRadius) || a.id - b.id)
  for (let i = 0; i < sorted.length; i += 1) {
    const a = sorted[i]
    const aMinX = a.x - a.dirRadius
    const aMaxX = a.x + a.dirRadius
    const aMinY = a.y - a.dirRadius
    const aMaxY = a.y + a.dirRadius
    for (let j = i + 1; j < sorted.length; j += 1) {
      const b = sorted[j]
      const bMinX = b.x - b.dirRadius
      if (bMinX > aMaxX) break
      const bMaxX = b.x + b.dirRadius
      if (bMaxX < aMinX) continue
      const bMinY = b.y - b.dirRadius
      const bMaxY = b.y + b.dirRadius
      if (bMaxY < aMinY || bMinY > aMaxY) continue

      // DirForceFunctor exclusions: self, parent, child, ancestor, descendant.
      if (a.parent === b.id || b.parent === a.id) continue
      if (isAncestor(a.id, b.id, byId) || isAncestor(b.id, a.id, byId)) continue

      if (!a.fixed && a.parent >= 0) applyForceDir(a, b)
      if (!b.fixed && b.parent >= 0) applyForceDir(b, a)
    }
  }

  for (const node of nodes) {
    if (!node.visible || node.fixed || node.parent < 0) continue
    const parent = byId.get(node.parent)
    if (!parent) continue

    // Always call on parent no matter how far away (DirForceFunctor skips it).
    applyForceDir(node, parent)

    // Gravity towards the ideal clearance from the parent.
    const parentDist =
      Math.hypot(parent.x - node.x, parent.y - node.y) - (node.dirRadius + parent.ownRadius)
    const toParent = normalise(parent.x - node.x, parent.y - node.y)
    node.accelX += gravity * parentDist * toParent.x
    node.accelY += gravity * parentDist * toParent.y

    // Push along the parent_parent -> parent normal by (parent radius + own radius).
    const grandparent = parent.parent >= 0 ? byId.get(parent.parent) : undefined
    if (grandparent) {
      const edgeX = parent.x - grandparent.x
      const edgeY = parent.y - grandparent.y
      const edgeNormal = normalise(edgeX, edgeY)
      const destX = parent.x + (parent.dirRadius + node.dirRadius) * edgeNormal.x - node.x
      const destY = parent.y + (parent.dirRadius + node.dirRadius) * edgeNormal.y - node.y
      node.accelX += destX
      node.accelY += destY
    }

    // Sibling repulsion, scaled by the parent circumference / visible children.
    const siblings = parent.children
    if (siblings.length > 0) {
      let sibX = 0
      let sibY = 0
      let visible = 1
      for (const siblingId of siblings) {
        const sibling = byId.get(siblingId)
        if (!sibling || sibling.id === node.id) continue
        if (!sibling.visible) continue
        visible += 1
        const n = normalise(sibling.x - node.x, sibling.y - node.y)
        sibX -= n.x
        sibY -= n.y
      }
      if (visible > 1) {
        const sliceSize = (parent.dirRadius * Math.PI) / (visible + 1)
        node.accelX += sibX * sliceSize
        node.accelY += sibY * sliceSize
      }
    }
  }
}

/**
 * Faithful port of `RDirNode::move`:
 *
 *   pos += accel * dt;
 *   if (elasticity > 0) { ... prev_accel blend ... pos += accel3; }
 *   accel = 0;
 *
 * Note Gource adds the elasticity term without multiplying by dt.
 */
export function gourceMoveDir(node: GourceDirNode, dt: number, elasticity = GOURCE.elasticity): void {
  if (node.parent < 0) return
  node.x += node.accelX * dt
  node.y += node.accelY * dt
  if (elasticity > 0) {
    const diffX = node.accelX - node.prevAccelX
    const diffY = node.accelY - node.prevAccelY
    const m = dt * elasticity
    const accel3X = node.prevAccelX * (1 - m) + diffX * m
    const accel3Y = node.prevAccelY * (1 - m) + diffY * m
    node.x += accel3X
    node.y += accel3Y
    node.prevAccelX = accel3X
    node.prevAccelY = accel3Y
  }
  node.accelX = 0
  node.accelY = 0
}

/**
 * `RDirNode::setInitialPosition`.
 *
 * `abspath` should be Gource's directory path with a trailing slash (RDirNode
 * normalises every path that way). `parentParentPos` is null when the parent is
 * the root.
 */
export function gourceInitialPosition(
  abspath: string,
  parentPos: Vec2,
  parentParentPos: Vec2 | null,
): Vec2 {
  const pos = { x: parentPos.x, y: parentPos.y }
  if (parentParentPos) {
    const parentNormal = normalise(parentPos.x - parentParentPos.x, parentPos.y - parentParentPos.y)
    const dir = gourceVec2Hash(abspath)
    const combined = normalise(parentNormal.x * 2.0 + dir.x, parentNormal.y * 2.0 + dir.y)
    pos.x += combined.x
    pos.y += combined.y
  } else {
    const dir = gourceVec2Hash(abspath)
    pos.x += dir.x
    pos.y += dir.y
  }
  return pos
}

/** `RFile::logic`: files have no momentum and ease to dest*distance at speed 5/s. */
export function gourceStepFile(local: Vec2, dest: Vec2, dt: number): Vec2 {
  const accelX = dest.x - local.x
  const accelY = dest.y - local.y
  let stepX = accelX * GOURCE.fileSpeed * dt
  let stepY = accelY * GOURCE.fileSpeed * dt
  if (stepX * stepX + stepY * stepY > accelX * accelX + accelY * accelY) {
    stepX = accelX
    stepY = accelY
  }
  return { x: local.x + stepX, y: local.y + stepY }
}

/**
 * `RDirNode::updateSplinePoint` — the moving control point for the curved
 * branch spline. Exposed for completeness of the Gource node step.
 */
export function gourceUpdateSplinePoint(
  pos: Vec2,
  parentPos: Vec2,
  spos: Vec2,
  dt: number,
): Vec2 {
  const tdx = (parentPos.x - pos.x) * 0.5
  const tdy = (parentPos.y - pos.y) * 0.5
  const midX = pos.x + tdx
  const midY = pos.y + tdy
  const deltaX = midX - spos.x
  const deltaY = midY - spos.y
  const deltaLen2 = deltaX * deltaX + deltaY * deltaY
  const tdLen2 = tdx * tdx + tdy * tdy
  let sx = spos.x
  let sy = spos.y
  if (deltaLen2 > tdLen2) {
    const deltaLen = Math.sqrt(deltaLen2)
    const tdLen = Math.sqrt(tdLen2)
    const n = normalise(deltaX, deltaY)
    sx += n.x * (deltaLen - tdLen)
    sy += n.y * (deltaLen - tdLen)
  }
  const t = Math.min(1, dt * 2)
  // delta is re-read after the correction, as in the C++ code.
  const fx = midX - sx
  const fy = midY - sy
  sx += fx * t
  sy += fy * t
  return { x: sx, y: sy }
}

export function splitPath(path: string): { parent: string; name: string } {
  const index = path.lastIndexOf('/')
  if (index === -1) return { parent: '', name: path }
  return { parent: path.slice(0, index), name: path.slice(index + 1) }
}
