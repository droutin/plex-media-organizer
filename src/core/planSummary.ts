import type { PlanRow, PlanStatus } from './types.ts'

/** Status filters a plan view offers, 'All' first. */
export const STATUS_FILTERS: readonly (PlanStatus | 'All')[] = [
  'All', 'Planned', 'Conflict', 'NeedsReview', 'Skipped', 'AlreadyCorrect',
]

export function filterByStatus<T extends Pick<PlanRow, 'status'>>(rows: T[], filter: PlanStatus | 'All'): T[] {
  return filter === 'All' ? rows : rows.filter((row) => row.status === filter)
}

/** Row count per status, sorted by status name. */
export function summarizeStatuses(rows: PlanRow[]): Array<[PlanStatus, number]> {
  const counts = new Map<PlanStatus, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
}

/** Counts per status as one line for a log, e.g. `Moved: 3, Written: 11`, sorted by status name. */
export function statusCountsText(rows: ReadonlyArray<{ status: string }>): string {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([status, count]) => `${status}: ${count}`)
    .join(', ')
}

/** Marks rows whose source the user excluded as Skipped, leaving the others as they are. */
export function skipExcludedSources(rows: PlanRow[], excluded: ReadonlySet<string>): PlanRow[] {
  return rows.map((row): PlanRow =>
    excluded.has(row.source) ? { ...row, status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' } : row,
  )
}
