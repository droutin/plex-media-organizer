import { Text } from 'ink'
import type { PlanStatus } from '../../core/types.ts'

const STATUS_COLORS: Record<PlanStatus, string> = {
  Planned: 'cyan',
  Skipped: 'gray',
  NeedsReview: 'yellow',
  AlreadyCorrect: 'green',
  Conflict: 'red',
  Moved: 'green',
  Failed: 'red',
  Removed: 'green',
  Written: 'green',
  Restored: 'green',
}

export function StatusBadge({ status }: { status: PlanStatus }) {
  return <Text color={STATUS_COLORS[status]}>{status}</Text>
}
