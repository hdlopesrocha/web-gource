import { describe, expect, it } from 'vitest'
import { Simulation, type SimNode } from '../src/sim/simulation'
import { GOURCE, gourceDirRadius, gourceParentRadius, gourceUpdateFilePositions } from '../src/sim/layout'
import { buildTimeline } from '../src/timeline/builder'
import { buildSchedule } from '../src/timeline/schedule'
import type { RawCommit, RepoInfo } from '../src/git/types'

/**
 * The layout contract for the faithful Gource model:
 *
 *  - every directory's subtree area, dir_radius and parent_radius match
 *    RDirNode::calcRadius exactly for the currently visible tree,
 *  - every directory's visible files occupy the exact Gource ring destinations
 *    (fixed 8-unit file cell, half-slot offset, rings floor(diameter * π)),
 *  - file circle centres on a ring never sit closer than one file diameter,
 *  - the physics never produces non-finite positions while playing.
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

function syntheticHistory(commits: number, filesPerCommit = 6, areas = 12): RawCommit[] {
  const list: RawCommit[] = []
  const dayMs = 86_400_000
  const modules = ['core', 'ui', 'net', 'storage', 'docs']
  for (let index = 0; index < commits; index += 1) {
    const files = []
    for (let fileIndex = 0; fileIndex < filesPerCommit; fileIndex += 1) {
      const area = (index + fileIndex) % areas
      const module = modules[(index + fileIndex) % modules.length]
      const nested = (index + fileIndex) % 3 === 0 ? `src/${module}/` : 'src/'
      const path = `${nested}area-${area}/module-${(index * filesPerCommit + fileIndex) % 220}.ts`
      const roll = (index + fileIndex) % 13
      files.push({
        path,
        kind: roll === 0 ? ('add' as const) : roll === 1 ? ('delete' as const) : ('modify' as const),
        additions: roll === 1 ? 0 : 3 + (index % 20),
        deletions: roll === 0 ? 0 : index % 7,
      })
    }
    list.push({
      sha: `sha-${index.toString(16).padStart(8, '0')}`,
      parents: index === 0 ? [] : [`sha-${(index - 1).toString(16).padStart(8, '0')}`],
      timestamp: Date.UTC(2016, 0, 1) + index * dayMs * 0.5,
      message: `commit ${index}`,
      author: { name: `Author ${index % 9}`, email: `author${index % 9}@example.com`, login: `author${index % 9}` },
      files,
    })
  }
  return list
}

function makeSimulation(commits: RawCommit[], sizes?: Map<string, number>) {
  const timeline = buildTimeline(repo, commits, { fileSizes: sizes })
  const schedule = buildSchedule(timeline.commits)
  const sim = new Simulation(timeline.commits, timeline.authorById)
  sim.scheduleTime = (index) => schedule.times[index] ?? 0
  if (sizes) sim.setFileSizes(timeline.fileSizes)
  return sim
}

interface Violations {
  radiusErrors: { path: string; field: string; actual: number; expected: number }[]
  ringErrors: { path: string; expected: string; actual: string }[]
  ringCollisions: { pair: [string, string]; distance: number }[]
  nonFinite: string[]
}

function inspect(sim: Simulation): Violations {
  const nodes = sim.nodes
  const visible = nodes.filter((node) => node.visible)
  const dirs = visible.filter((node) => node.kind !== 'file')
  const result: Violations = { radiusErrors: [], ringErrors: [], ringCollisions: [], nonFinite: [] }

  // Bottom-up expected area/radii (children created after parents in this sim).
  const area = new Map<number, number>()
  const active = new Map<number, boolean>()
  for (const node of nodes) if (node.kind === 'file') active.set(node.id, node.visible)

  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const node = nodes[index]
    if (node.kind === 'file') continue
    let ownArea = 0
    let childArea = 0
    let isActive = false
    for (const childId of node.children) {
      const child = nodes[childId]
      if (!child || !child.visible) continue
      if (child.kind === 'file') {
        ownArea += GOURCE.fileArea
        isActive = true
      } else if (child.kind === 'dir') {
        childArea += area.get(child.id) ?? 0
        if (active.get(child.id)) isActive = true
      }
    }
    area.set(node.id, ownArea + childArea)
    active.set(node.id, isActive)

    const expectedOwn = gourceParentRadius(ownArea)
    const expectedCluster = gourceDirRadius(ownArea + childArea)
    if (Math.abs(node.ownDiscRadius - expectedOwn) > 1e-4) {
      result.radiusErrors.push({ path: node.path || '/', field: 'own', actual: node.ownDiscRadius, expected: expectedOwn })
    }
    if (Math.abs(node.clusterRadius - expectedCluster) > 1e-4) {
      result.radiusErrors.push({
        path: node.path || '/',
        field: 'cluster',
        actual: node.clusterRadius,
        expected: expectedCluster,
      })
    }
  }

  for (const dir of dirs) {
    if (dir.kind === 'file') continue
    const files: SimNode[] = []
    for (const childId of dir.children) {
      const child = nodes[childId]
      if (child && child.visible && child.kind === 'file') files.push(child)
    }
    const placements = gourceUpdateFilePositions(files.length)
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]
      const placement = placements[index]
      const tx = file.targetPosition.x - dir.position.x
      const ty = file.targetPosition.y - dir.position.y
      if (Math.abs(tx - placement.x) > 1e-3 || Math.abs(ty - placement.y) > 1e-3) {
        result.ringErrors.push({
          path: file.path,
          expected: `${placement.x.toFixed(3)},${placement.y.toFixed(3)}`,
          actual: `${tx.toFixed(3)},${ty.toFixed(3)}`,
        })
      }
      for (let other = index + 1; other < files.length; other += 1) {
        const otherPlacement = placements[other]
        const distance = Math.hypot(placement.x - otherPlacement.x, placement.y - otherPlacement.y)
        if (distance < GOURCE.fileDiameter - 1e-4) {
          result.ringCollisions.push({ pair: [file.path, files[other].path], distance })
        }
      }
    }
  }

  for (const node of nodes) {
    if (!Number.isFinite(node.position.x) || !Number.isFinite(node.position.y)) result.nonFinite.push(node.path)
    if (!Number.isFinite(node.targetPosition.x) || !Number.isFinite(node.targetPosition.y)) result.nonFinite.push(node.path)
  }

  return result
}

describe('Gource layout invariants', () => {
  it('keeps exact Gource radii and ring destinations while the history plays', () => {
    const sim = makeSimulation(syntheticHistory(300))
    sim.applyUpTo(299)
    const violations = inspect(sim)
    expect(violations.radiusErrors.slice(0, 5)).toEqual([])
    expect(violations.ringErrors.slice(0, 5)).toEqual([])
    expect(violations.ringCollisions.slice(0, 5)).toEqual([])
    expect(violations.nonFinite.slice(0, 5)).toEqual([])
  })

  it('keeps a freshly created deep folder and its file together', () => {
    const commits: RawCommit[] = [
      {
        sha: 'deep',
        parents: [],
        timestamp: Date.UTC(2020, 0, 1),
        message: 'deep',
        author: { name: 'Dev', email: 'dev@example.com', login: 'dev' },
        files: [{ path: 'a/b/c/d/e/deep.ts', kind: 'add', additions: 40, deletions: 0 }],
      },
    ]
    const sim = makeSimulation(commits)
    sim.applyUpTo(0)
    const file = sim.find('a/b/c/d/e/deep.ts')!
    const folder = sim.find('a/b/c/d/e')!
    // A new file starts at its directory (local position 0) and eases to its
    // Gource ring slot; the only files get ring distance 0.
    expect(file.targetPosition.x).toBeCloseTo(folder.position.x, 6)
    expect(file.targetPosition.y).toBeCloseTo(folder.position.y, 6)
    for (let step = 0; step < 120; step += 1) sim.update(1 / 60, sim.currentTime + step / 60)
    expect(folder.positionInitialized).toBe(true)
    expect(Math.hypot(file.position.x - folder.position.x, file.position.y - folder.position.y)).toBeLessThan(0.05)
    // Every folder in the chain has a valid Gource radius.
    for (const path of ['a', 'a/b', 'a/b/c', 'a/b/c/d', 'a/b/c/d/e']) {
      const dir = sim.find(path)!
      expect(dir.clusterRadius).toBeCloseTo(gourceDirRadius(GOURCE.fileArea), 6)
      expect(dir.ownDiscRadius).toBeCloseTo(gourceParentRadius(path === 'a/b/c/d/e' ? GOURCE.fileArea : 0), 6)
    }
  })

  it('holds after host sizes arrive, after frames and after a seek', () => {
    const commits = syntheticHistory(200)
    const sim = makeSimulation(commits)
    sim.applyUpTo(199)
    const sizes = new Map<string, number>()
    for (const node of sim.nodes) {
      if (node.kind === 'file') sizes.set(node.path, 500 + (node.id % 97) * 40_000)
    }
    const before = sim.nodes.filter((node) => node.kind === 'file').map((node) => node.targetPosition.x)
    sim.setFileSizes(sizes)
    // Visual sphere sizes do not alter Gource's fixed-diameter ring slots.
    const after = sim.nodes.filter((node) => node.kind === 'file').map((node) => node.targetPosition.x)
    expect(after).toEqual(before)
    for (let step = 0; step < 30; step += 1) sim.update(1 / 60, sim.currentTime + step / 60)
    sim.seek(199)
    const violations = inspect(sim)
    expect(violations.radiusErrors.slice(0, 5)).toEqual([])
    expect(violations.ringErrors.slice(0, 5)).toEqual([])
    expect(violations.ringCollisions.slice(0, 5)).toEqual([])
    expect(violations.nonFinite.slice(0, 5)).toEqual([])
  })
})
