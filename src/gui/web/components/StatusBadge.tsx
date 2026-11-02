import type { PlanStatus } from '../../../core/types.ts'
import type { UndoRow } from '../../../core/undoPlan.ts'

type BadgeStatus = PlanStatus | UndoRow['status']

const STATUS_COLORS: Record<BadgeStatus, string> = {
  Planned: 'cyan',
  Skipped: 'gray',
  NeedsReview: 'amber',
  AlreadyCorrect: 'green',
  Conflict: 'red',
  Moved: 'green',
  Failed: 'red',
  Removed: 'green',
  Written: 'green',
  Deleted: 'green',
  Pending: 'gray',
}

export function StatusBadge({ status }: { status: BadgeStatus }) {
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
