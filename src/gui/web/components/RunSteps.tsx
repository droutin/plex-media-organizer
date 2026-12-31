import type { RunState } from '../runState.ts'
import { currentStepView } from '../runText.ts'

/** How many steps of a run are finished, and the bar of the step it is in. */
export function RunSteps({ state }: { state: RunState }) {
  const { index, total } = state
  const step = currentStepView(state)
  return (
    <>
      {total === 0 ? <progress aria-label="Priebeh behu" /> : <progress value={index} max={total} aria-label="Priebeh behu" />}
      <p className="muted">
        Hotové kroky: {index} z {total}
      </p>
      {step !== null && (
        <div className="current-step">
          <p className="path">{step.fileName}</p>
          {step.percent === null ? (
            <progress aria-label="Priebeh kroku" />
          ) : (
            <progress value={step.percent} max={100} aria-label="Priebeh kroku" />
          )}
          <p className="muted">{step.label}</p>
        </div>
      )}
      <p role="status" className="visually-hidden">
        {step?.announcement}
      </p>
    </>
  )
}
