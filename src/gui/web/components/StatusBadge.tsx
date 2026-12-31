import { Ban, CircleAlert, CircleCheck, Clock, Hourglass, Minus, TriangleAlert, type LucideIcon } from 'lucide-react'
import { STATUS_LABELS, type BadgeStatus } from '../labels.ts'

type Look = { icon: LucideIcon; tone: 'accent' | 'muted' | 'success' | 'warning' | 'danger' }

const DONE: Look = { icon: CircleCheck, tone: 'success' }

const LOOKS: Record<BadgeStatus, Look> = {
  Planned: { icon: Clock, tone: 'accent' },
  Skipped: { icon: Ban, tone: 'muted' },
  NeedsReview: { icon: TriangleAlert, tone: 'warning' },
  AlreadyCorrect: { icon: Minus, tone: 'muted' },
  Conflict: { icon: CircleAlert, tone: 'danger' },
  Moved: DONE,
  Failed: { icon: CircleAlert, tone: 'danger' },
  Removed: DONE,
  Written: DONE,
  Deleted: DONE,
  Restored: DONE,
  Pending: { icon: Hourglass, tone: 'muted' },
}

export function StatusBadge({ status }: { status: BadgeStatus }) {
  const { icon: Icon, tone } = LOOKS[status]
  return (
    <span className={`status status-${tone}`}>
      <Icon size={16} />
      {STATUS_LABELS[status]}
    </span>
  )
}
