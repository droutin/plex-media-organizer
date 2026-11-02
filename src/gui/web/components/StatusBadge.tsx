import type { PlanStatus } from '../../../core/types.ts'

const STATUS_COLORS: Record<PlanStatus, string> = {
  Planned: 'cyan',
  Skipped: 'gray',
  NeedsReview: 'amber',
  AlreadyCorrect: 'green',
  Conflict: 'red',
  Moved: 'green',
  Failed: 'red',
  Removed: 'green',
  Written: 'green',
}

export function StatusBadge({ status }: { status: PlanStatus }) {
  return <span className={`badge badge-${STATUS_COLORS[status]}`}>{status}</span>
}

/** Row count per status, one badge each. */
export function StatusSummary({ summary }: { summary: readonly (readonly [PlanStatus, number])[] }) {
  return (
    <ul className="summary">
      {summary.map(([status, count]) => (
        <li key={status}>
          <StatusBadge status={status} /> <span className="count">{count}</span>
        </li>
      ))}
    </ul>
  )
}
