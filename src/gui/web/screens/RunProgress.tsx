import { Check, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { useEffect, useMemo } from 'react'
import type { RunMode } from '../../../core/types.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import type { PlanSlot } from '../../protocol.ts'
import { Button } from '../components/Button.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { MODE_LABELS } from '../labels.ts'
import { controlText, fileName, runPhase, runResult, stepText, type RunPhase } from '../runText.ts'
import { useRun } from '../useRun.ts'

/** How a run gets on the screen: started by this page, or joined because it already runs. */
export type ApplyStart = { kind: 'start'; excludedKeys: string[] } | { kind: 'join' }

export type UndoStart = { kind: 'start'; logPath: string } | { kind: 'join' }

export type RunSpec =
  | { kind: 'apply'; slot: PlanSlot; mode: RunMode; start: ApplyStart }
  | { kind: 'undo'; start: UndoStart }

export interface RunProgressProps {
  run: RunSpec
  /** Called when the run has ended, before the user closes the result. */
  onFinished: () => void
  onExit: () => void
  /** Called when the connection broke for good; the run may have ended or still go on. */
  onLost: () => void
  /** Called when the run did not start or failed as a whole. */
  onError: (error: unknown) => void
}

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

  const { recentRows, failed, recentUndoRows, outcome } = state
  const finished = outcome !== null
  const waitText = controlText(state)
  const isPaused = state.control === 'paused'
  const result = outcome === null ? null : runResult(outcome, run.kind === 'apply' ? run.slot : null)
  return (
    <>
      <PageHeader title={runTitle(run, runPhase(state))} />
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
      {!finished && recentRows.length > 0 && (
        <ul className="recent">
          {recentRows.map((row, position) => (
            <li key={`${state.index}-${position}`}>
              <StatusBadge status={row.status} /> {stepText(row)}
            </li>
          ))}
        </ul>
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
      {outcome !== null && result !== null && (
        <div className="done">
          <p className={result.hasProblem ? 'error-text' : 'success'}>{result.text}</p>
          {outcome.kind === 'apply' && (
            <p className="muted small">
              Log: <span className="path" title={outcome.logPath}>{fileName(outcome.logPath)}</span>
            </p>
          )}
          {failed.length > 0 && (
            <>
              <h3>Zlyhané kroky</h3>
              <ul className="recent">
                {failed.map((row) => (
                  <li key={`${row.action}|${row.source}|${row.destination}`}>
                    <strong>{stepText(row)}</strong>
                    <div className="muted small">{row.reason}</div>
                  </li>
                ))}
              </ul>
            </>
          )}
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

function runTitle(run: RunSpec, phase: RunPhase): string {
  return `${run.kind === 'apply' ? MODE_LABELS[run.mode] : 'Vrátiť beh'}: ${PHASE_LABELS[phase]}`
}
