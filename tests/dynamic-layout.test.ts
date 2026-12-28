import { describe, expect, it } from 'vitest'
import {
  GOURCE,
  gourceApplyForces,
  gourceCalcFileDest,
  gourceDirRadius,
  gourceInitialPosition,
  gourceMoveDir,
  gourceParentRadius,
  gourceStepFile,
  gourceUpdateFilePositions,
  gourceVec2Hash,
  normalise,
  type GourceDirNode,
} from '../src/sim/layout'
import { Simulation } from '../src/sim/simulation'
import { buildTimeline } from '../src/timeline/builder'
import { buildSchedule } from '../src/timeline/schedule'
import type { RawCommit, RepoInfo } from '../src/git/types'

/**
 * Faithful Gource layout physics (src/dirnode.cpp, src/file.cpp):
 *
 *  - directory area/radius formulas (`calcRadius`),
 *  - concentric file rings with a fixed 8-unit file diameter
 *    (`updateFilePositions` / `calcFileDest`),
 *  - directory forces (`applyForces` / `applyForceDir`),
 *  - directory integration (`move`) and file easing (`RFile::logic`),
 *  - hashed starting positions (`setInitialPosition` / `vec2Hash`).
 */

const repo: RepoInfo = {
  provider: 'github',
  owner: 'acme',
  name: 'widget',
  fullName: 'acme/widget',
  htmlUrl: 'https://github.com/acme/widget',
  defaultBranch: 'main',
  isPrivate: false,
}

function raw(partial: Partial<RawCommit> & { sha: string; timestamp: number }): RawCommit {
  return {
    parents: [],
    message: 'message',
    author: { name: 'Dev', email: 'dev@example.com' },
    files: [],
    ...partial,
  }
}

function addFile(path: string, index: number): RawCommit {
  return raw({
    sha: `sha-${index}`,
    timestamp: 1000 + index * 1000,
    files: [{ path, kind: 'add', additions: 5, deletions: 0 }],
  })
}

function makeSimulation(commits: RawCommit[], sizes?: Map<string, number>) {
  const timeline = buildTimeline(repo, commits, { fileSizes: sizes })
  const schedule = buildSchedule(timeline.commits)
  const sim = new Simulation(timeline.commits, timeline.authorById)
  sim.scheduleTime = (index) => schedule.times[index] ?? 0
  sim.setFileSizes(timeline.fileSizes)
  return { sim, timeline }
}

/** Advance the simulation by Gource frames (60 fps). */
function settle(sim: Simulation, seconds = 3): void {
  for (let step = 0; step < Math.ceil(seconds * 60); step += 1) {
    sim.update(1 / 60, sim.currentTime + step / 60)
  }
}

function distanceBetween(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function dirNode(partial: Partial<GourceDirNode> & { id: number; parent: number; x: number; y: number }): GourceDirNode {
  return {
    children: [],
    dirRadius: 1,
    ownRadius: 1,
    visible: true,
    accelX: 0,
    accelY: 0,
    prevAccelX: 0,
    prevAccelY: 0,
    ...partial,
  }
}

describe('Gource constants and hashing', () => {
  it('uses the constants from gource source (file.cpp / dirnode.cpp)', () => {
    expect(GOURCE.fileDiameter).toBe(8)
    expect(GOURCE.fileRadius).toBeCloseTo(4.2, 10)
    expect(GOURCE.paddedFileRadius).toBe(4)
    expect(GOURCE.fileArea).toBeCloseTo(Math.PI * 4 * 4, 10)
    expect(GOURCE.dirPadding).toBe(1.5)
    expect(GOURCE.gravity).toBe(10)
    expect(GOURCE.fileSpeed).toBe(5)
    expect(GOURCE.elasticity).toBe(0)
    expect(GOURCE.hashSeed).toBe(31)
  })

  it('reproduces Core vec2Hash (seed 31, unit vector)', () => {
    const first = gourceVec2Hash('src/')
    expect(gourceVec2Hash('src/')).toEqual(first)
    expect(gourceVec2Hash('src/').x).not.toBe(gourceVec2Hash('docs/').x)
    expect(Math.hypot(first.x, first.y)).toBeCloseTo(1, 10)
    // A different seed changes the hash stream.
    expect(gourceVec2Hash('src/', 32)).not.toEqual(first)
  })
})

describe('Gource radii (RDirNode::calcRadius)', () => {
  it('dir_radius = max(1, sqrt(area)) * 1.5 and scales with sqrt(area)', () => {
    const single = gourceDirRadius(GOURCE.fileArea)
    expect(single).toBeCloseTo(Math.sqrt(GOURCE.fileArea) * 1.5, 10)
    expect(gourceDirRadius(GOURCE.fileArea * 4)).toBeCloseTo(single * 2, 10)
    expect(gourceDirRadius(0)).toBeCloseTo(1.5, 10)
  })

  it('parent_radius = max(1, sqrt(own_file_area) * 1.5)', () => {
    expect(gourceParentRadius(0)).toBe(1)
    expect(gourceParentRadius(GOURCE.fileArea)).toBeCloseTo(
      Math.sqrt(GOURCE.fileArea) * 1.5,
      10,
    )
    // The max(1) sits inside/outside the padding differently from dir_radius.
    expect(gourceDirRadius(0)).not.toBe(gourceParentRadius(0))
  })
})

describe('Gource file rings (updateFilePositions / calcFileDest)', () => {
  it('places the first file at the directory centre', () => {
    const placements = gourceUpdateFilePositions(1)
    expect(placements).toHaveLength(1)
    expect(placements[0].distance).toBe(0)
    expect(placements[0].x).toBe(0)
    expect(placements[0].y).toBe(0)
  })

  it('places the next files evenly on a ring one file diameter out', () => {
    const placements = gourceUpdateFilePositions(3)
    expect(placements.map((placement) => placement.distance)).toEqual([0, 8, 8])
    // With 2 files on the ring (capacity is capped by files_left), they sit at
    // (sin(2π*0.25), cos(2π*0.25)) and at (sin(2π*0.75), cos(2π*0.75)).
    expect(placements[1].x).toBeCloseTo(8, 6)
    expect(placements[1].y).toBeCloseTo(0, 6)
    expect(placements[2].x).toBeCloseTo(-8, 6)
    expect(placements[2].y).toBeCloseTo(0, 6)

    const single = gourceCalcFileDest(1, 0)
    expect(single.x).toBeCloseTo(0, 10)
    expect(single.y).toBeCloseTo(-1, 10)
  })

  it('steps ring radii by 8 and caps capacity at floor(diameter * pi)', () => {
    // 7 files: centre + 6 on the 8-unit ring (floor(2*pi) = 6).
    const seven = gourceUpdateFilePositions(7)
    expect(seven).toHaveLength(7)
    expect(seven.slice(1).every((placement) => placement.distance === 8)).toBe(true)
    // The half-slot offset starts at 30 degrees for 6 files.
    expect(seven[1].x).toBeCloseTo(8 * Math.sin(Math.PI / 6), 6)
    expect(seven[1].y).toBeCloseTo(8 * Math.cos(Math.PI / 6), 6)

    // 8 files: the next ring (16 units) starts.
    const eight = gourceUpdateFilePositions(8)
    expect(eight[7].distance).toBe(16)

    const sixty = gourceUpdateFilePositions(60)
    const rings = new Set(sixty.map((placement) => placement.distance))
    expect([...rings].sort((a, b) => a - b)).toEqual([0, 8, 16, 24, 32, 40])
  })

  it('spreads files around each ring without collisions at the 8-unit cell size', () => {
    for (const count of [1, 2, 6, 7, 8, 24, 60]) {
      const placements = gourceUpdateFilePositions(count)
      for (let a = 0; a < placements.length; a += 1) {
        for (let b = a + 1; b < placements.length; b += 1) {
          const distance = distanceBetween(placements[a], placements[b])
          expect(distance).toBeGreaterThanOrEqual(GOURCE.fileDiameter - 1e-4)
        }
      }
    }
  })

  it('is deterministic and handles an empty directory', () => {
    expect(gourceUpdateFilePositions(0)).toEqual([])
    expect(gourceUpdateFilePositions(12)).toEqual(gourceUpdateFilePositions(12))
  })
})

describe('Gource directory forces (RDirNode::applyForces)', () => {
  it('pulls a directory to the ideal clearance from its parent', () => {
    // Keep the parent's subtree radius small so the parent-child circles do
    // not overlap at the ideal clearance (root.ownRadius = 1, child.dirRadius
    // = 10, ideal distance = 11).
    const root = dirNode({ id: 0, parent: -1, x: 0, y: 0, dirRadius: 1, ownRadius: 1 })
    const child = dirNode({ id: 1, parent: 0, x: 20, y: 0, dirRadius: 10 })
    root.children = [child.id]
    gourceApplyForces([root, child])
    // parent_dist = 20 - 11 = 9 -> gravity pulls towards the parent (-x).
    expect(child.accelX).toBeCloseTo(-GOURCE.gravity * 9, 8)
    expect(child.accelY).toBeCloseTo(0, 10)

    const atIdeal = dirNode({ id: 2, parent: 0, x: 11, y: 0, dirRadius: 10 })
    root.children = [atIdeal.id]
    gourceApplyForces([root, atIdeal])
    expect(atIdeal.accelX).toBeCloseTo(0, 8)
    expect(atIdeal.accelY).toBeCloseTo(0, 8)
  })

  it('pushes overlapping unrelated directories apart along their normal', () => {
    // No root in the node list: the parent lookup fails so gravity is skipped,
    // isolating applyForceDir's overlap repulsion between the two siblings.
    const a = dirNode({ id: 1, parent: 0, x: 0, y: 0, dirRadius: 10 })
    const b = dirNode({ id: 2, parent: 0, x: 5, y: 0, dirRadius: 10 })
    gourceApplyForces([a, b])
    // Overlap distance = 5 - 10 - 10 = -15; a is pushed left, b right.
    expect(a.accelX).toBeCloseTo(-15, 2)
    expect(b.accelX).toBeCloseTo(15, 2)
  })

  it('applies the parent force once, not as an unrelated pair force', () => {
    const root = dirNode({ id: 0, parent: -1, x: 0, y: 0, dirRadius: 1, ownRadius: 1 })
    const child = dirNode({ id: 1, parent: 0, x: 5, y: 0, dirRadius: 10 })
    root.children = [child.id]
    gourceApplyForces([root, child])
    // Parent interaction is always applyForceDir(parent) plus gravity:
    // overlap distance = 5 - (10 + 1) = -6 -> +6 outwards;
    // gravity parent_dist = 5 - (10 + 1) = -6 -> +60 outwards.
    expect(child.accelX).toBeCloseTo(66, 8)
  })

  it('pushes along the parent_parent -> parent normal and repels siblings', () => {
    const root = dirNode({ id: 0, parent: -1, x: 0, y: 0, dirRadius: 1, ownRadius: 1 })
    const parent = dirNode({ id: 1, parent: 0, x: 100, y: 0, dirRadius: 20 })
    const child = dirNode({ id: 2, parent: 1, x: 100, y: 0, dirRadius: 5 })
    const sibling = dirNode({ id: 3, parent: 1, x: 100, y: -100, dirRadius: 5 })
    root.children = [parent.id]
    parent.children = [child.id, sibling.id]
    gourceApplyForces([root, parent, child, sibling])
    // The parent edge push targets (parent + (20+5) * +x) = x 125, so the
    // child at x 100 accelerates outwards strongly; sibling repulsion pushes
    // it away from the sibling at -y (upwards, +y).
    expect(child.accelX).toBeGreaterThan(0)
    expect(child.accelY).toBeGreaterThan(0)
  })

  it('integrates pos += accel * dt and clears acceleration (RDirNode::move)', () => {
    const node = dirNode({ id: 1, parent: 0, x: 10, y: 20 })
    node.accelX = 60
    node.accelY = -120
    gourceMoveDir(node, 1 / 60)
    expect(node.x).toBeCloseTo(11, 10)
    expect(node.y).toBeCloseTo(18, 10)
    expect(node.accelX).toBe(0)
    expect(node.accelY).toBe(0)
  })

  it('applies the optional elasticity blend exactly as Gource does', () => {
    const node = dirNode({ id: 1, parent: 0, x: 0, y: 0 })
    node.accelX = 60
    node.prevAccelX = 0
    gourceMoveDir(node, 1 / 60, 1)
    // pos += accel*dt = 1; accel3 = 0*(1-m) + (60-0)*m = 1; pos += 1.
    expect(node.x).toBeCloseTo(2, 10)
  })
})

describe('Gource initial positions and file easing', () => {
  it('starts a root child at parent + vec2Hash(abspath)', () => {
    const hash = gourceVec2Hash('src/')
    const pos = gourceInitialPosition('src/', { x: 0, y: 0 }, null)
    expect(pos.x).toBeCloseTo(hash.x, 10)
    expect(pos.y).toBeCloseTo(hash.y, 10)
    expect(Math.hypot(pos.x, pos.y)).toBeCloseTo(1, 10)
  })

  it('adds the parent direction from the grandparent for deeper folders', () => {
    const parent = { x: 10, y: 0 }
    const grandparent = { x: 0, y: 0 }
    const hash = gourceVec2Hash('src/core/')
    const expected = normalise(2 + hash.x, hash.y)
    const pos = gourceInitialPosition('src/core/', parent, grandparent)
    expect(pos.x).toBeCloseTo(parent.x + expected.x, 10)
    expect(pos.y).toBeCloseTo(parent.y + expected.y, 10)
  })

  it('eases a file towards its destination at speed 5/s without momentum', () => {
    const dest = { x: 8, y: 0 }
    const oneFrame = gourceStepFile({ x: 0, y: 0 }, dest, 1 / 60)
    expect(oneFrame.x).toBeCloseTo(8 * (5 / 60), 10)
    expect(oneFrame.y).toBeCloseTo(0, 10)
    // Large dt clamps to the full distance instead of overshooting.
    const longFrame = gourceStepFile({ x: 0, y: 0 }, dest, 1)
    expect(longFrame.x).toBeCloseTo(8, 10)
    expect(longFrame.y).toBeCloseTo(0, 10)
  })
})

describe('Gource physics in the simulation', () => {
  it('groups a folder\'s files on the Gource rings around it', () => {
    const commits = Array.from({ length: 7 }, (_, index) => addFile(`src/f${index}.ts`, index))
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(6)
    settle(sim)

    const dir = sim.find('src')!
    const files = sim.nodes.filter((node) => node.kind === 'file')
    expect(files).toHaveLength(7)
    const placements = gourceUpdateFilePositions(7)

    expect(dir.subtreeArea).toBeCloseTo(7 * GOURCE.fileArea, 6)
    expect(dir.clusterRadius).toBeCloseTo(gourceDirRadius(7 * GOURCE.fileArea), 6)
    expect(dir.ownDiscRadius).toBeCloseTo(gourceParentRadius(7 * GOURCE.fileArea), 6)

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]
      const localX = file.position.x - dir.position.x
      const localY = file.position.y - dir.position.y
      expect(localX).toBeCloseTo(placements[index].x, 3)
      expect(localY).toBeCloseTo(placements[index].y, 3)
      expect(file.targetPosition.x - dir.position.x).toBeCloseTo(placements[index].x, 6)
      expect(file.targetPosition.y - dir.position.y).toBeCloseTo(placements[index].y, 6)
    }
    // First file at the folder centre, the rest on the 8-unit ring.
    expect(Math.hypot(files[0].position.x - dir.position.x, files[0].position.y - dir.position.y)).toBeLessThan(
      0.01,
    )
    for (let index = 1; index < files.length; index += 1) {
      expect(
        Math.hypot(files[index].position.x - dir.position.x, files[index].position.y - dir.position.y),
      ).toBeCloseTo(8, 3)
    }
  })

  it('moves a top-level folder to the ideal clearance from the root', () => {
    const commits = [addFile('src/a.ts', 0), addFile('src/b.ts', 1)]
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(1)
    const dir = sim.find('src')!
    // At creation the folder starts one unit from the root (vec2Hash).
    expect(Math.hypot(dir.position.x, dir.position.y)).toBeCloseTo(1, 5)
    settle(sim, 4)
    // Gravity pulls to dir_radius + root.parent_radius, while the always-on
    // parent overlap force (both dir_radius circles) pushes out until they
    // balance: 10 * (d - D - 1) = 2D - d  =>  d = (12D + 10) / 11.
    const D = dir.clusterRadius
    const expected = (12 * D + 10) / 11
    expect(Math.hypot(dir.position.x, dir.position.y)).toBeCloseTo(expected, 1)
  })

  it('counts child folders in the subtree radius but not the own-file radius', () => {
    const commits = [
      addFile('src/own.ts', 0),
      addFile('src/core/one.ts', 1),
      addFile('src/core/two.ts', 2),
      addFile('src/ui/three.ts', 3),
    ]
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(3)
    const src = sim.find('src')!
    const core = sim.find('src/core')!
    const ui = sim.find('src/ui')!
    // src has 1 own file + 3 files in children.
    expect(src.ownDiscRadius).toBeCloseTo(gourceParentRadius(GOURCE.fileArea), 6)
    expect(src.subtreeArea).toBeCloseTo(4 * GOURCE.fileArea, 6)
    expect(src.clusterRadius).toBeCloseTo(gourceDirRadius(4 * GOURCE.fileArea), 6)
    // core has 2 own files, no child folders.
    expect(core.ownDiscRadius).toBeCloseTo(gourceParentRadius(2 * GOURCE.fileArea), 6)
    expect(core.clusterRadius).toBeCloseTo(gourceDirRadius(2 * GOURCE.fileArea), 6)
    expect(ui.clusterRadius).toBeCloseTo(gourceDirRadius(GOURCE.fileArea), 6)
  })

  it('reflows the ring slots when a file is added without teleporting existing files', () => {
    const commits = [
      addFile('src/a.ts', 0),
      addFile('src/b.ts', 1),
      addFile('src/c.ts', 2),
      addFile('src/d.ts', 3),
    ]
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(2)
    settle(sim)
    // File b is on the 2-file ring at (8,0); with 4 files the ring capacity is
    // 3 and it moves to 60 degrees.
    const b = sim.find('src/b.ts')!
    const beforeTarget = { ...b.targetPosition }
    const beforePos = { ...b.position }

    sim.applyUpTo(3) // adds src/d.ts
    // The existing file's ring destination changes because the ring capacity did.
    expect(distanceBetween(b.targetPosition, beforeTarget)).toBeGreaterThan(0.05)
    // It eases there at Gource's file speed rather than jumping.
    sim.update(1 / 60, sim.currentTime + 1 / 60)
    const totalMove = distanceBetween(b.targetPosition, beforePos)
    const moved = distanceBetween(b.position, beforePos)
    expect(moved).toBeGreaterThan(0)
    expect(moved).toBeLessThan(totalMove * 0.2)
    expect(sim.drainMovedNodes()).toContain(b.id)
    settle(sim)
    expect(b.position.x).toBeCloseTo(b.targetPosition.x, 3)
    expect(b.position.y).toBeCloseTo(b.targetPosition.y, 3)
  })

  it('recomputes radii and rings when a file is deleted', () => {
    const commits = [
      addFile('src/a.ts', 0),
      addFile('src/b.ts', 1),
      raw({
        sha: 'delete-b',
        timestamp: 5000,
        files: [{ path: 'src/b.ts', kind: 'delete', additions: 0, deletions: 10 }],
      }),
    ]
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(1)
    settle(sim)
    sim.applyUpTo(2)
    expect(sim.find('src/b.ts')!.visible).toBe(false)
    const dir = sim.find('src')!
    expect(dir.subtreeArea).toBeCloseTo(GOURCE.fileArea, 6)
    expect(dir.clusterRadius).toBeCloseTo(gourceDirRadius(GOURCE.fileArea), 6)
    settle(sim)
    const a = sim.find('src/a.ts')!
    // With one visible file left it returns to the folder centre.
    expect(distanceBetween(a.position, dir.position)).toBeLessThan(0.05)
  })

  it('spreads sibling folders through the sibling force and keeps them apart', () => {
    const commits: RawCommit[] = []
    for (let folder = 0; folder < 5; folder += 1) {
      for (let file = 0; file < 3; file += 1) {
        commits.push(addFile(`area-${folder}/f${file}.ts`, folder * 3 + file))
      }
    }
    const { sim } = makeSimulation(commits)
    sim.applyUpTo(commits.length - 1)
    settle(sim, 6)
    const root = sim.root
    const folders = sim.nodes.filter((node) => node.kind === 'dir' && node.parent === root.id)
    expect(folders).toHaveLength(5)
    for (let a = 0; a < folders.length; a += 1) {
      // Each folder sits outside the root's own radius and near its ideal clearance.
      const distance = Math.hypot(folders[a].position.x, folders[a].position.y)
      expect(distance).toBeGreaterThan(folders[a].clusterRadius + root.ownDiscRadius - 1)
      for (let b = a + 1; b < folders.length; b += 1) {
        expect(distanceBetween(folders[a].position, folders[b].position)).toBeGreaterThan(1)
      }
    }
  })

  it('produces the same settled layout whether played or sought', () => {
    const commits = Array.from({ length: 8 }, (_, index) => addFile(`src/mod/file-${index}.ts`, index))
    const played = makeSimulation(commits)
    played.sim.applyUpTo(7)
    settle(played.sim, 3)
    const playedPositions = played.sim.nodes
      .filter((node) => node.kind !== 'root')
      .map((node) => `${node.path}:${node.position.x.toFixed(4)},${node.position.y.toFixed(4)}`)

    const sought = makeSimulation(commits)
    sought.sim.seek(7)
    const soughtPositions = sought.sim.nodes
      .filter((node) => node.kind !== 'root')
      .map((node) => `${node.path}:${node.position.x.toFixed(4)},${node.position.y.toFixed(4)}`)
    expect(soughtPositions).toEqual(playedPositions)
  })

  it('can be switched off for the static path-derived layout', () => {
    const commits = [addFile('src/a.ts', 0), addFile('src/b.ts', 1)]
    const { sim } = makeSimulation(commits)
    sim.dynamicLayout = false
    sim.applyUpTo(1)
    const a = sim.find('src/a.ts')!
    const b = sim.find('src/b.ts')!
    const dir = sim.find('src')!
    expect(a.position.x).toBeCloseTo(a.targetPosition.x, 6)
    expect(b.position.x).toBeCloseTo(b.targetPosition.x, 6)
    expect(Math.hypot(a.position.x - dir.position.x, a.position.y - dir.position.y)).toBeGreaterThan(1)
    expect(sim.drainMovedNodes()).toHaveLength(0)
  })

  it('produces deterministic positions from the same history', () => {
    const commits = Array.from({ length: 10 }, (_, index) => addFile(`src/f${index}.ts`, index))
    const first = makeSimulation(commits)
    first.sim.applyUpTo(9)
    settle(first.sim)
    const second = makeSimulation(commits)
    second.sim.applyUpTo(9)
    settle(second.sim)
    for (let index = 0; index < first.sim.nodes.length; index += 1) {
      expect(first.sim.nodes[index].position.x).toBeCloseTo(second.sim.nodes[index].position.x, 10)
      expect(first.sim.nodes[index].position.y).toBeCloseTo(second.sim.nodes[index].position.y, 10)
    }
  })
})
