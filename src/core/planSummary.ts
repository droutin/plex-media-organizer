import type { PlanRow, PlanStatus } from './types.ts'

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

/** Marks rows whose source the user excluded as Skipped, leaving the others as they are. */
export function skipExcludedSources(rows: PlanRow[], excluded: ReadonlySet<string>): PlanRow[] {
  return rows.map((row): PlanRow =>
    excluded.has(row.source) ? { ...row, status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' } : row,
  )
}
