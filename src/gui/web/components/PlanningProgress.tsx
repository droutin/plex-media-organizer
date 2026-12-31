import { Search, X } from 'lucide-react'
import { useState } from 'react'
import { cancelRun } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import type { PlanProgress } from '../planState.ts'
import { planningProgress } from '../runText.ts'
import { Button } from './Button.tsx'
import { EmptyState } from './EmptyState.tsx'
import { PageHeader } from './PageHeader.tsx'

export interface PlanningProgressProps {
  title: string
  subtitle?: string
  progress: PlanProgress
  onError: (error: unknown) => void
}

export function PlanningProgress({ title, subtitle, progress, onError }: PlanningProgressProps) {
  const [isCancelling, setIsCancelling] = useState(false)
  const { label, detail, announcement, bar } = planningProgress(progress)

  async function cancel() {
    setIsCancelling(true)
    try {
      await cancelRun()
    } catch (error) {
      setIsCancelling(false)
      // a plan that has just finished has nothing left to cancel
      if (!hasApiCode(error, 'wrong-state')) onError(error)
    }
  }

  const isUnknownLength = isCancelling || bar === null
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <EmptyState
        icon={Search}
        title={isCancelling ? 'Ruším prípravu plánu…' : label}
        text={detail}
        progress={
          <>
            {isUnknownLength ? <progress aria-label={label} /> : <progress value={bar.value} max={Math.max(bar.max, 1)} aria-label={announcement} />}
            <p role="status" className="visually-hidden">
              {isCancelling ? 'Ruším prípravu plánu…' : isUnknownLength ? label : announcement}
            </p>
          </>
        }
        action={
          <Button icon={X} disabled={isCancelling} onClick={() => void cancel()}>
            Zrušiť
          </Button>
        }
      />
    </>
  )
}
