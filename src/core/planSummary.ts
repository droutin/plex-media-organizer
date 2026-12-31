import { itemKeyResolver, type PlanItem } from './planItems.ts'
import type { PlanRow, PlanStatus } from './types.ts'
import { VIDEO_EXTENSIONS } from './videoFiles.ts'

/** Row count per status, sorted by status name; works for plan rows and undo rows alike. */
export function summarizeStatuses<S extends string = PlanStatus>(rows: ReadonlyArray<{ status: S }>): Array<[S, number]> {
  const counts = new Map<S, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
}

/** Counts per status as one line for a log, e.g. `Moved: 3, Written: 11`, sorted by status name. */
export function statusCountsText(rows: ReadonlyArray<{ status: string }>): string {
  return summarizeStatuses(rows)
    .map(([status, count]) => `${status}: ${count}`)
    .join(', ')
}

/** Marks the rows of the plan items the user excluded as Skipped, leaving the others as they are. */
export function skipExcludedItems(rows: PlanRow[], excludedKeys: ReadonlySet<string>): PlanRow[] {
  const itemKeyOf = itemKeyResolver(rows)
  return rows.map((row): PlanRow =>
    excludedKeys.has(itemKeyOf(row)) ? { ...row, status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' } : row,
  )
}

/** An item with no planned step runs nothing, so there is nothing to leave out. */
export function canExclude(item: PlanItem): boolean {
  return item.steps.length > 0
}

/** Whether the item counts as a video; folders and shared files do not. */
export function isVideoItem(item: PlanItem): boolean {
  if (item.kind === 'video' || item.steps.some((step) => step.action === 'MoveUnmatched')) return true
  const extension = item.from.slice(item.from.lastIndexOf('.')).toLowerCase()
  return item.kind === 'other' && item.status === 'NeedsReview' && VIDEO_EXTENSIONS.has(extension)
}

/** The videos of a plan: all, those a run takes, those unticked and those that wait for a look. */
export function countVideos(
  items: readonly PlanItem[],
  selected: ReadonlySet<string>,
): { videos: number; taken: number; leftOut: number; review: number } {
  const videos = items.filter(isVideoItem)
  const movable = videos.filter(canExclude)
  const taken = movable.filter((item) => selected.has(item.key)).length
  const review = videos.filter((item) => !canExclude(item) && (item.status === 'NeedsReview' || item.status === 'Conflict')).length
  return { videos: videos.length, taken, leftOut: movable.length - taken, review }
}
