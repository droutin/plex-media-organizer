import { STATUS_LABELS, type BadgeStatus } from '../labels.ts'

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
  Restored: 'green',
  Pending: 'gray',
}

export function StatusBadge({ status }: { status: BadgeStatus }) {
  return <span className={`badge badge-${STATUS_COLORS[status]}`}>{STATUS_LABELS[status]}</span>
}
