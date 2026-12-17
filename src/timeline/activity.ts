/**
 * Activity aggregations for the heatmap panel.
 *
 * All charts bucket commits by *UTC* day and hour — the same convention the rest
 * of the app uses for dates — so a given history produces the same charts on
 * every machine. Everything here is a pure function of the commit list, which is
 * what makes the panel cheap to redraw while playback slides the calendar.
 */

import type { TimelineCommit } from './types'

export const DAY_MS = 86_400_000
/** Rows are Sunday-first, like GitHub's contribution calendar. */
export const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const WEEKDAY_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
export const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** Columns in the contribution calendar: 53 weeks covers a year plus a day. */
export const CALENDAR_WEEKS = 53
/** Days in the hour × day density and size heatmap: one whole year, pixel by pixel. */
export const HOUR_DAY_DAYS = 365
/** Hours shown vertically in the hour × day heatmap. */
export const HOUR_DAY_HOURS = 24

/** Days since the Unix epoch (UTC), the key both charts bucket on. */
export function dayNumber(ms: number): number {
  return Math.floor(ms / DAY_MS)
}

/** Midnight UTC of a day number. */
export function dayStartMs(day: number): number {
  return day * DAY_MS
}

/** Weekday of a day number, Sunday = 0. */
export function weekdayOfDay(day: number): number {
  // 1970-01-01 was a Thursday (4).
  return (((day % 7) + 7 + 4) % 7)
}

export interface WeekdayHourGrid {
  /** `counts[weekday][hour]`, weekday 0 = Sunday, hours 0–23 in UTC. */
  counts: number[][]
  /** Largest cell (0 when there are no commits). */
  max: number
  total: number
  /** Busiest cell, or null when there are no commits. */
  busiest: { weekday: number; hour: number; count: number } | null
}

export interface ActivityWindow {
  /**
   * Only count commits at or before this real-world timestamp (epoch ms).
   * Used to keep the charts in step with the playback position: nothing from
   * the future may be shown.
   */
  until?: number
}

/** Commits per weekday and hour of day (UTC), up to `until`. */
export function weekdayHourGrid(commits: readonly TimelineCommit[], window: ActivityWindow = {}): WeekdayHourGrid {
  const counts: number[][] = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
  const until = Number.isFinite(window.until) ? (window.until as number) : Number.POSITIVE_INFINITY
  let total = 0
  let max = 0
  let busiest: WeekdayHourGrid['busiest'] = null
  for (const commit of commits) {
    if (!Number.isFinite(commit.timestamp) || commit.timestamp <= 0) continue
    if (commit.timestamp > until) continue
    const date = new Date(commit.timestamp)
    const weekday = date.getUTCDay()
    const hour = date.getUTCHours()
    const next = (counts[weekday][hour] ?? 0) + 1
    counts[weekday][hour] = next
    total += 1
    if (next > max) {
      max = next
      busiest = { weekday, hour, count: next }
    }
  }
  return { counts, max, total, busiest }
}

export interface HourDaySlot {
  /** UTC day number. */
  day: number
  /** Hour 0–23 UTC. */
  hour: number
  count: number
  additions: number
  deletions: number
  /** Commit size: additions + deletions (line churn). */
  size: number
}

export interface HourDayGrid {
  /**
   * `counts[hour][column]`: hours 0–23 run vertically (top to bottom) and the
   * columns are consecutive UTC days, oldest first and the current day last.
   */
  counts: number[][]
  /** Commit size (additions + deletions) per cell, indexed like `counts`. */
  sizes: number[][]
  additions: number[][]
  deletions: number[][]
  /** UTC day numbers for the columns, oldest first. */
  days: number[]
  /** Largest commit count in a cell (0 when the window is empty). */
  max: number
  /** Largest cell size in lines changed (0 when there are no changes). */
  maxSize: number
  total: number
  /** Total lines changed inside the visible window. */
  totalSize: number
  totalAdditions: number
  totalDeletions: number
  /** Busiest cell by commit count, or null when there are no commits. */
  busiest: HourDaySlot | null
  /** Cell with the largest commit size, or null when there are no changes. */
  largest: HourDaySlot | null
  /** First and last UTC day numbers of the window. */
  start: number
  end: number
  /** Commits at or before the playback position that fall before the window. */
  before: number
  /** Commits at or before the playback position that fall after the window. */
  after: number
}

/** Positive finite line count, so malformed commits never poison the totals. */
function positiveLineCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

function finalizeHourDayGrid(
  days: number[],
  counts: number[][],
  additions: number[][],
  deletions: number[][],
  sizes: number[][],
  before: number,
  after: number,
): HourDayGrid {
  let max = 0
  let maxSize = 0
  let total = 0
  let totalSize = 0
  let totalAdditions = 0
  let totalDeletions = 0
  let busiest: HourDaySlot | null = null
  let largest: HourDaySlot | null = null
  const columns = days.length
  for (let hour = 0; hour < HOUR_DAY_HOURS; hour += 1) {
    const countRow = counts[hour]
    const addRow = additions[hour]
    const delRow = deletions[hour]
    const sizeRow = sizes[hour]
    for (let column = 0; column < columns; column += 1) {
      const count = countRow?.[column] ?? 0
      const added = addRow?.[column] ?? 0
      const deleted = delRow?.[column] ?? 0
      const size = added + deleted
      if (sizeRow) sizeRow[column] = size
      total += count
      totalAdditions += added
      totalDeletions += deleted
      totalSize += size
      const day = days[column] ?? 0
      if (count > max) {
        max = count
        busiest = { day, hour, count, additions: added, deletions: deleted, size }
      }
      if (size > maxSize) {
        maxSize = size
        largest = { day, hour, count, additions: added, deletions: deleted, size }
      }
    }
  }
  return {
    counts,
    sizes,
    additions,
    deletions,
    days,
    max,
    maxSize,
    total,
    totalSize,
    totalAdditions,
    totalDeletions,
    busiest,
    largest,
    start: days[0] ?? 0,
    end: days[columns - 1] ?? 0,
    before,
    after,
  }
}

function emptyHourDayRows(columns: number): number[][] {
  return Array.from({ length: HOUR_DAY_HOURS }, () => Array.from({ length: columns }, () => 0))
}

/**
 * Commit density (count) and size (lines changed) per UTC hour and day.
 *
 * The grid shows the most recent `days` days (a whole year by default, one
 * column per day) ending with the day of `currentMs`; the rightmost column is
 * always the current day. Only commits at or before `currentMs` are counted, so
 * scrubbing backwards removes the future and playing forwards slides the window.
 */
export function hourDayGrid(
  commits: readonly TimelineCommit[],
  currentMs: number,
  days = HOUR_DAY_DAYS,
): HourDayGrid {
  const columns = Math.max(1, Math.floor(Number.isFinite(days) ? days : HOUR_DAY_DAYS))
  const until = Number.isFinite(currentMs) ? currentMs : 0
  const currentDay = dayNumber(until)
  const start = currentDay - columns + 1
  const end = currentDay
  const dayNumbers = Array.from({ length: columns }, (_, index) => start + index)
  const counts = emptyHourDayRows(columns)
  const additions = emptyHourDayRows(columns)
  const deletions = emptyHourDayRows(columns)
  const sizes = emptyHourDayRows(columns)
  let before = 0
  let after = 0

  for (const commit of commits) {
    if (!Number.isFinite(commit.timestamp) || commit.timestamp <= 0) continue
    if (commit.timestamp > until) continue
    const day = dayNumber(commit.timestamp)
    if (day < start) {
      before += 1
      continue
    }
    if (day > end) {
      after += 1
      continue
    }
    const hour = new Date(commit.timestamp).getUTCHours()
    const column = day - start
    const countRow = counts[hour]
    if (!countRow) continue
    countRow[column] = (countRow[column] ?? 0) + 1
    const addRow = additions[hour]
    const delRow = deletions[hour]
    if (addRow) addRow[column] = (addRow[column] ?? 0) + positiveLineCount(commit.additions)
    if (delRow) delRow[column] = (delRow[column] ?? 0) + positiveLineCount(commit.deletions)
  }

  return finalizeHourDayGrid(dayNumbers, counts, additions, deletions, sizes, before, after)
}

export interface DailyActivity {
  /** Commit counts per UTC day number. */
  counts: Map<number, number>
  max: number
  total: number
  /** Day numbers of the first and last commit, or 0/0 when there are none. */
  firstDay: number
  lastDay: number
}

/** Commits per UTC day, keyed by day number, up to `until`. */
export function dailyActivity(commits: readonly TimelineCommit[], window: ActivityWindow = {}): DailyActivity {
  const counts = new Map<number, number>()
  const until = Number.isFinite(window.until) ? (window.until as number) : Number.POSITIVE_INFINITY
  let total = 0
  let max = 0
  let firstDay = 0
  let lastDay = 0
  for (const commit of commits) {
    if (!Number.isFinite(commit.timestamp) || commit.timestamp <= 0) continue
    if (commit.timestamp > until) continue
    const day = dayNumber(commit.timestamp)
    const next = (counts.get(day) ?? 0) + 1
    counts.set(day, next)
    total += 1
    if (next > max) max = next
    if (firstDay === 0 || day < firstDay) firstDay = day
    if (day > lastDay) lastDay = day
  }
  return { counts, max, total, firstDay, lastDay }
}

export interface CalendarCell {
  /** Day number (UTC). */
  day: number
  count: number
  /** True for days after the current one: drawn empty, like GitHub's future. */
  future: boolean
}

export interface ContributionCalendar {
  /** `weeks[column][row]`: column 0 is the oldest week, the last column the current one. */
  weeks: CalendarCell[][]
  max: number
  /** Commits inside the visible window. */
  total: number
  /** Columns that begin a month, for the axis labels. */
  months: { column: number; label: string }[]
  /** First and last day of the window. */
  start: number
  end: number
  /** Number of commits before the window (the part of the history that scrolled out). */
  before: number
}

/**
 * The last `weeks` weeks ending with the week that contains `currentMs`.
 *
 * The rightmost column is always the week of the current playback position, so
 * the calendar slides as the animation advances and days that have not happened
 * yet stay empty.
 */
export function contributionCalendar(
  daily: DailyActivity,
  currentMs: number,
  weeks = CALENDAR_WEEKS,
): ContributionCalendar {
  const currentDay = dayNumber(Number.isFinite(currentMs) ? currentMs : 0)
  const lastColumnStart = currentDay - weekdayOfDay(currentDay)
  const columns = Math.max(1, Math.floor(weeks))
  const start = lastColumnStart - (columns - 1) * 7
  const end = lastColumnStart + 6

  const grid: CalendarCell[][] = []
  let max = 0
  let total = 0
  for (let column = 0; column < columns; column += 1) {
    const rowStart = start + column * 7
    const row: CalendarCell[] = []
    for (let offset = 0; offset < 7; offset += 1) {
      const day = rowStart + offset
      const future = day > currentDay
      const count = future ? 0 : (daily.counts.get(day) ?? 0)
      if (count > max) max = count
      total += count
      row.push({ day, count, future })
    }
    grid.push(row)
  }

  // Month labels: a column is labelled when it contains the 1st of a month.
  const months: { column: number; label: string }[] = []
  let lastLabel = ''
  for (let column = 0; column < columns; column += 1) {
    const rowStart = start + column * 7
    for (let offset = 0; offset < 7; offset += 1) {
      const date = new Date(dayStartMs(rowStart + offset))
      if (date.getUTCDate() !== 1) continue
      const label = MONTH_LABELS[date.getUTCMonth()]
      if (label !== lastLabel) {
        months.push({ column, label })
        lastLabel = label
      }
      break
    }
  }

  let before = 0
  for (const [day, count] of daily.counts) if (day < start) before += count

  return { weeks: grid, max, total, months, start, end, before }
}

/**
 * Incremental aggregation for the export overlay.
 *
 * The export walks the timeline forwards, so the charts can be built up commit
 * by commit instead of re-counting the whole history per frame. Seeking
 * backwards (or a rebuilt timeline) rebuilds from scratch.
 */
export class ActivityCursor {
  private commits: readonly TimelineCommit[]
  private cursor = 0
  private until = Number.NEGATIVE_INFINITY
  private gridCounts: number[][] = emptyGrid()
  private dayCounts = new Map<number, number>()
  private hourDayCells = new Map<number, { count: number; additions: number; deletions: number }>()
  private gridTotal = 0
  private gridMax = 0
  private gridBusiest: WeekdayHourGrid['busiest'] = null
  private dayTotal = 0
  private dayMax = 0
  private firstDay = 0
  private lastDay = 0

  constructor(commits: readonly TimelineCommit[]) {
    this.commits = commits
  }

  /** Point the aggregates at a new timeline (rebuilds on the next advance). */
  setCommits(commits: readonly TimelineCommit[]): void {
    this.commits = commits
    this.cursor = 0
    this.until = Number.NEGATIVE_INFINITY
    this.gridCounts = emptyGrid()
    this.dayCounts = new Map()
    this.hourDayCells = new Map()
    this.gridTotal = 0
    this.gridMax = 0
    this.gridBusiest = null
    this.dayTotal = 0
    this.dayMax = 0
    this.firstDay = 0
    this.lastDay = 0
  }

  /** Include every commit at or before `until` (epoch ms). */
  advanceTo(until: number): void {
    const target = Number.isFinite(until) ? until : Number.POSITIVE_INFINITY
    if (target < this.until) {
      // Jumped backwards: rebuild rather than rewind the running totals.
      const commits = this.commits
      this.setCommits(commits)
    }
    while (this.cursor < this.commits.length) {
      const commit = this.commits[this.cursor]
      if (!commit || commit.timestamp > target) break
      this.cursor += 1
      if (!Number.isFinite(commit.timestamp) || commit.timestamp <= 0) continue
      const date = new Date(commit.timestamp)
      const weekday = date.getUTCDay()
      const hour = date.getUTCHours()
      const row = this.gridCounts[weekday]
      if (row) {
        const next = (row[hour] ?? 0) + 1
        row[hour] = next
        this.gridTotal += 1
        if (next > this.gridMax) {
          this.gridMax = next
          this.gridBusiest = { weekday, hour, count: next }
        }
      }
      const day = dayNumber(commit.timestamp)
      const dayNext = (this.dayCounts.get(day) ?? 0) + 1
      this.dayCounts.set(day, dayNext)
      this.dayTotal += 1
      if (dayNext > this.dayMax) this.dayMax = dayNext
      if (this.firstDay === 0 || day < this.firstDay) this.firstDay = day
      if (day > this.lastDay) this.lastDay = day

      const key = day * HOUR_DAY_HOURS + hour
      const cell = this.hourDayCells.get(key)
      const additions = positiveLineCount(commit.additions)
      const deletions = positiveLineCount(commit.deletions)
      if (cell) {
        cell.count += 1
        cell.additions += additions
        cell.deletions += deletions
      } else {
        this.hourDayCells.set(key, { count: 1, additions, deletions })
      }
    }
    this.until = target
  }

  get grid(): WeekdayHourGrid {
    return { counts: this.gridCounts, max: this.gridMax, total: this.gridTotal, busiest: this.gridBusiest }
  }

  get daily(): DailyActivity {
    return {
      counts: this.dayCounts,
      max: this.dayMax,
      total: this.dayTotal,
      firstDay: this.firstDay,
      lastDay: this.lastDay,
    }
  }

  /**
   * The hour × day density and size grid ending at the cursor's current
   * playback position. Call {@link advanceTo} first so the buckets match it.
   */
  hourDayGrid(days = HOUR_DAY_DAYS): HourDayGrid {
    const columns = Math.max(1, Math.floor(Number.isFinite(days) ? days : HOUR_DAY_DAYS))
    const until = Number.isFinite(this.until) ? this.until : 0
    const currentDay = dayNumber(until)
    const start = currentDay - columns + 1
    const dayNumbers = Array.from({ length: columns }, (_, index) => start + index)
    const counts = emptyHourDayRows(columns)
    const additions = emptyHourDayRows(columns)
    const deletions = emptyHourDayRows(columns)
    const sizes = emptyHourDayRows(columns)
    for (let hour = 0; hour < HOUR_DAY_HOURS; hour += 1) {
      const countRow = counts[hour]
      const addRow = additions[hour]
      const delRow = deletions[hour]
      if (!countRow || !addRow || !delRow) continue
      for (let column = 0; column < columns; column += 1) {
        const day = dayNumbers[column] ?? 0
        const cell = this.hourDayCells.get(day * HOUR_DAY_HOURS + hour)
        if (!cell) continue
        countRow[column] = cell.count
        addRow[column] = cell.additions
        delRow[column] = cell.deletions
      }
    }
    const grid = finalizeHourDayGrid(dayNumbers, counts, additions, deletions, sizes, 0, 0)
    grid.before = Math.max(0, this.gridTotal - grid.total - grid.after)
    return grid
  }

  /** Default rolling hour × day grid for the current playback position. */
  get hourDay(): HourDayGrid {
    return this.hourDayGrid(HOUR_DAY_DAYS)
  }
}

function emptyGrid(): number[][] {
  return Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0))
}

/** Five-step shade index (0 = empty) for a count, GitHub style. */
export function shadeLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0
  if (max <= 1) return 4
  const ratio = count / max
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}
