import { Check, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import type { PlanSlot } from '../../protocol.ts'
import { Button } from '../components/Button.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { controlText, runPhase, runResult, type RunPhase } from '../runText.ts'
import { useRun } from '../useRun.ts'

/** How a run gets on the screen: started by this page, or joined because it already runs. */
export type ApplyStart = { kind: 'start'; excludedKeys: string[] } | { kind: 'join' }

export type UndoStart = { kind: 'start'; logPath: string } | { kind: 'join' }

export type RunSpec =
  | { kind: 'apply'; slot: PlanSlot; start: ApplyStart }
  | { kind: 'undo'; start: UndoStart }

export interface RunProgressProps {
  run: Extract<RunSpec, { kind: 'undo' }>
  /** Called when the run has ended, before the user closes the result. */
  onFinished: () => void
  onExit: () => void
  /** Called when the connection broke for good; the run may have ended or still go on. */
  onLost: () => void
  /** Called when the run did not start or failed as a whole. */
  onError: (error: unknown) => void
}

/** The page of an undo run; an apply run is shown by `PlanRunView`. */
export function RunProgress({ run, onFinished, onExit, onLost, onError }: RunProgressProps) {
  // the callers build `run` anew on every render, and `useRun` follows each new object as a new run
  const spec = useMemo(() => run, [run.start])
  const { state, lostMessage, retry, controlError, isEnding, hasEndedUnseen, pause, resume, cancel } = useRun(spec, {
    onFinished,
    onLost,
    onError,
  })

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
