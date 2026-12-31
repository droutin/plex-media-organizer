import { useState } from 'react'
import { cancelRun } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import type { PlanProgress } from '../planState.ts'
import { planningProgress } from '../runText.ts'
import { BusyBar } from './BusyBar.tsx'

export interface PlanningProgressProps {
  title: string
  progress: PlanProgress
  onError: (error: unknown) => void
}

export function PlanningProgress({ title, progress, onError }: PlanningProgressProps) {
  const [isCancelling, setIsCancelling] = useState(false)
  const { label, announcement, bar } = planningProgress(progress)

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

  return (
    <section className="card">
      <h2>{title}</h2>
      {isCancelling || bar === null ? (
        <BusyBar label={isCancelling ? 'Ruším prípravu plánu…' : label} />
      ) : (
        <div className="busy">
          <progress value={bar.value} max={Math.max(bar.max, 1)} aria-label={announcement} />
          <p className="muted">{label}</p>
          <p role="status" className="visually-hidden">
            {announcement}
          </p>
        </div>
      )}
      <div className="actions">
        <button type="button" disabled={isCancelling} onClick={() => void cancel()}>
          Zrušiť
        </button>
      </div>
    </section>
  )
}
