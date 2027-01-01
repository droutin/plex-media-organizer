import { Pause, Play, Search, X } from 'lucide-react'
import type { ControlState } from '../../../core/runControl.ts'
import { planControls } from '../planControls.ts'
import type { PlanProgress } from '../planState.ts'
import { planningProgress } from '../runText.ts'
import { Button } from './Button.tsx'
import { EmptyState } from './EmptyState.tsx'
import { PageHeader } from './PageHeader.tsx'

export interface PlanningProgressProps {
  title: string
  subtitle?: string
  /** Null until the plan can be paused and cancelled. */
  runId: string | null
  progress: PlanProgress
  control: ControlState
  onError: (error: unknown) => void
}

export function PlanningProgress({ title, subtitle, runId, progress, control, onError }: PlanningProgressProps) {
  const { label, detail, announcement, bar } = planningProgress(progress, control)
  const { pause, resume, cancel } = planControls(runId, onError)
  const isPaused = control === 'paused'
  const isEnding = control === 'cancelling'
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
            <Button icon={X} disabled={isEnding || runId === null} onClick={cancel}>
              Zrušiť
            </Button>
            <Button
              kind={isPaused ? 'primary' : 'normal'}
              icon={isPaused ? Play : Pause}
              disabled={isEnding || runId === null}
              onClick={isPaused ? resume : pause}
            >
              {isPaused ? 'Pokračovať' : 'Pozastaviť'}
            </Button>
          </div>
        }
      />
    </>
  )
}
