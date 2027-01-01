import type { WaitingRun } from '../../protocol.ts'
import { isPending } from '../flow.ts'
import { waitingText } from '../runText.ts'
import { Button } from './Button.tsx'
import { Notice } from './Notice.tsx'

/** What a place that starts runs knows about the queue. */
export interface PlaceQueue {
  /** The runs of the place, oldest first. */
  entries: readonly WaitingRun[]
  /** Its start was asked for and no status has told about the run yet. */
  isStarting: boolean
  /** A run started now has to wait for its turn. */
  isBusy: boolean
  onRemove: (id: string) => void
}

/** One notice for each run of the place that waits or could not begin. */
export function QueueNotices({ entries, onRemove }: Pick<PlaceQueue, 'entries' | 'onRemove'>) {
  return entries.map((entry) => (
    <Notice
      key={entry.id}
      tone={isPending(entry) ? 'info' : 'danger'}
      role={isPending(entry) ? 'status' : 'alert'}
      action={<Button onClick={() => onRemove(entry.id)}>{isPending(entry) ? 'Zrušiť čakanie' : 'Zavrieť'}</Button>}
    >
      {waitingText(entry.state)}
    </Notice>
  ))
}
