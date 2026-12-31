import { Pause, Play, Search, X } from 'lucide-react'
import { useState } from 'react'
import type { ControlState } from '../../../core/runControl.ts'
import { cancelRun, pauseRun, resumeRun } from '../api.ts'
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
  control: ControlState
  onError: (error: unknown) => void
}

export function PlanningProgress({ title, subtitle, progress, control, onError }: PlanningProgressProps) {
  const [isCancelling, setIsCancelling] = useState(false)
  const { label, detail, announcement, bar } = planningProgress(progress, control)

  async function send(request: () => Promise<void>) {
    try {
      await request()
    } catch (error) {
      // a plan that has just finished takes no more control
      if (!hasApiCode(error, 'wrong-state')) onError(error)
    }
  }

  async function cancel() {
    setIsCancelling(true)
    await send(async () => {
      try {
        await cancelRun()
      } catch (error) {
        setIsCancelling(false)
        throw error
      }
    })
  }

  const isPaused = control === 'paused'
  const isEnding = isCancelling || control === 'cancelling'
  const isUnknownLength = isEnding || bar === null
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <EmptyState
        icon={Search}
        title={isEnding ? 'Ruším prípravu plánu…' : label}
        text={detail}
        progress={
          <>
            {isUnknownLength ? <progress aria-label={label} /> : <progress value={bar.value} max={Math.max(bar.max, 1)} aria-label={announcement} />}
            <p role="status" className="visually-hidden">
              {isEnding ? 'Ruším prípravu plánu…' : isUnknownLength ? label : announcement}
            </p>
          </>
        }
        action={
          <div className="actions">
            <Button icon={X} disabled={isEnding} onClick={() => void cancel()}>
              Zrušiť
            </Button>
            <Button
              kind={isPaused ? 'primary' : 'normal'}
              icon={isPaused ? Play : Pause}
              disabled={isEnding}
              onClick={() => void send(isPaused ? resumeRun : pauseRun)}
            >
              {isPaused ? 'Pokračovať' : 'Pozastaviť'}
            </Button>
          </div>
        }
      />
    </>
  )
}
