import { Check, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { useEffect } from 'react'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import { Button } from '../components/Button.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { controlText, runPhase, runResult, type RunPhase } from '../runText.ts'
import { useRuns } from '../RunsProvider.tsx'

export interface RunProgressProps {
  onExit: () => void
}

/** The page of an undo run; an apply run is shown by `PlanRunView`. */
export function RunProgress({ onExit }: RunProgressProps) {
  const { state, lostMessage, retry, controlError, isEnding, hasEndedUnseen, pause, resume, cancel } = useRuns().undo

  useEffect(() => {
    if (hasEndedUnseen) onExit()
  }, [hasEndedUnseen])

  const { recentUndoRows, outcome } = state
  const finished = outcome !== null
  const waitText = controlText(state)
  const isPaused = state.control === 'paused'
  const result = outcome === null ? null : runResult(outcome, null)
  return (
    <>
      <PageHeader title={`Vrátiť beh: ${PHASE_LABELS[runPhase(state)]}`} />
      <div className="page-body">
      {lostMessage === null ? (
        <RunSteps state={state} />
      ) : (
        <p role="alert" className="error-text">
          {lostMessage}
        </p>
      )}
      <p role="status" className="run-control">
        {waitText}
      </p>
      {controlError !== null && (
        <p role="alert" className="error-text">
          {controlError}
        </p>
      )}
      {!finished && recentUndoRows.length > 0 && (
        <ul className="recent">
          {recentUndoRows.map((row) => (
            <li key={`${row.kind}:${undoRowPath(row)}`}>
              <StatusBadge status={row.status} />{' '}
              <span className="path">{undoRowText(row, '→')}</span>
            </li>
          ))}
        </ul>
      )}
      {lostMessage !== null && (
        <div className="actions">
          <Button kind="primary" icon={RefreshCw} onClick={retry}>
            Skúsiť znova
          </Button>
        </div>
      )}
      {!finished && lostMessage === null && (
        <div className="actions">
          <Button icon={Square} disabled={isEnding} onClick={cancel}>
            Zrušiť
          </Button>
          <Button
            kind={isPaused ? 'primary' : 'normal'}
            icon={isPaused ? Play : Pause}
            disabled={isEnding}
            onClick={isPaused ? resume : pause}
          >
            {isPaused ? 'Pokračovať' : 'Pozastaviť'}
          </Button>
        </div>
      )}
      {result !== null && (
        <div className="done">
          <p className={result.hasProblem ? 'error-text' : 'success'}>{result.text}</p>
          <div className="actions">
            <Button kind="primary" icon={Check} autoFocus onClick={onExit}>
              Hotovo
            </Button>
          </div>
        </div>
      )}
      </div>
    </>
  )
}

const PHASE_LABELS: Record<RunPhase, string> = { running: 'prebieha…', paused: 'pozastavené', done: 'dokončené', cancelled: 'zrušené' }
