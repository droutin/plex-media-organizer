import { Ban, CircleAlert, CircleCheck, Clock, Hourglass, LoaderCircle, Minus, TriangleAlert, type LucideIcon } from 'lucide-react'
import { STATUS_LABELS, type BadgeStatus } from '../labels.ts'
import type { ItemState } from '../planView.ts'

type Look = { icon: LucideIcon; tone: 'accent' | 'muted' | 'success' | 'warning' | 'danger'; spins?: boolean }

const DONE: Look = { icon: CircleCheck, tone: 'success' }

/** What a library video's nfo is: ours, someone else's, not there or broken. */
export type NfoStatus = 'nfoOwn' | 'nfoForeign' | 'nfoMissing' | 'nfoUnreadable'

const LOOKS: Record<BadgeStatus | ItemState | NfoStatus, Look> = {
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
  planned: { icon: Clock, tone: 'accent' },
  unchanged: { icon: Minus, tone: 'muted' },
  leftOut: { icon: Ban, tone: 'muted' },
  waiting: { icon: Hourglass, tone: 'muted' },
  running: { icon: LoaderCircle, tone: 'accent', spins: true },
  done: DONE,
  review: { icon: TriangleAlert, tone: 'warning' },
  failed: { icon: CircleAlert, tone: 'danger' },
  nfoOwn: DONE,
  nfoForeign: { icon: TriangleAlert, tone: 'warning' },
  nfoMissing: { icon: Minus, tone: 'muted' },
  nfoUnreadable: { icon: CircleAlert, tone: 'danger' },
}

const LABELS: Record<BadgeStatus | ItemState | NfoStatus, string> = {
  ...STATUS_LABELS,
  planned: 'Naplánované',
  unchanged: 'Bez zmeny',
  leftOut: 'Vynechané',
  waiting: 'Čaká',
  running: 'Prebieha',
  done: 'Hotové',
  review: 'Na kontrolu',
  failed: 'Zlyhalo',
  nfoOwn: 'Vlastné',
  nfoForeign: 'Cudzie',
  nfoMissing: 'Chýba',
  nfoUnreadable: 'Nečitateľné',
}

/** A status of a plan or undo row, the state of a plan item or of an nfo; `reason` shows on hover. */
export function StatusBadge({ status, reason }: { status: BadgeStatus | ItemState | NfoStatus; reason?: string }) {
  const { icon: Icon, tone, spins } = LOOKS[status]
  return (
    <span className={`status status-${tone}`} title={reason || undefined}>
      <Icon size={16} className={spins ? 'spin' : undefined} />
      {LABELS[status]}
    </span>
  )
}
