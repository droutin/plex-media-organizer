import { Check, Pause, Play, RefreshCw, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../../core/errors.ts'
import type { RunMode } from '../../../core/types.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import type { PlanSlot } from '../../protocol.ts'
import { cancelRun, pauseRun, resumeRun, startApply, startUndo } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { Button } from '../components/Button.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { followRunState, joinConnection, type RunConnection } from '../followRunState.ts'
import { MODE_LABELS } from '../labels.ts'
import { initialRunState } from '../runState.ts'
import { controlText, fileName, runPhase, runResult, stepText, type RunPhase } from '../runText.ts'

/** How a run gets on the screen: started by this page, or joined because it already runs. */
export type ApplyStart = { kind: 'start'; excludedSources: string[] } | { kind: 'join' }

export type UndoStart = { kind: 'start' } | { kind: 'join' }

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
  const latest = useRef({ onFinished, onExit, onLost, onError })
  latest.current = { onFinished, onExit, onLost, onError }
  const [state, setState] = useState(() => initialRunState(run.kind))
  const [attempt, setAttempt] = useState(0)
  const [lostMessage, setLostMessage] = useState<string | null>(null)
  const [isCancelRequested, setIsCancelRequested] = useState(false)
  const [controlError, setControlError] = useState<string | null>(null)

  useEffect(() => {
    let ignore = false
    const isJoin = attempt > 0 || run.start.kind === 'join'
    // The session is idle again only when the stream has ended, so the caller's next request waits for that.
    followRunState(isJoin ? joinConnection(run.kind) : startConnection(run), (change) => {
      if (!ignore) setState(change)
    }).then(
      (end) => {
        switch (end.kind) {
          case 'finished':
            latest.current.onFinished()
            break
          case 'failed':
            if (!ignore) latest.current.onError(end.error)
            break
          case 'lost':
            if (ignore) return
            setLostMessage(end.error.message)
            latest.current.onLost()
            break
        }
      },
      (error: unknown) => {
        if (ignore) return
        if (isJoin && hasApiCode(error, 'wrong-state')) {
          // the run ended before it could be joined
          latest.current.onFinished()
          latest.current.onExit()
        } else latest.current.onError(error)
      },
    )
    return () => {
      ignore = true
    }
  }, [attempt])

  async function control(request: () => Promise<void>) {
    setControlError(null)
    try {
      await request()
    } catch (error) {
      setIsCancelRequested(false)
      // the run has just ended or is already being cancelled, and its events say so
      if (!hasApiCode(error, 'wrong-state')) setControlError(errorMessage(error))
    }
  }

  const { recentRows, failed, recentUndoRows, outcome } = state
  const finished = outcome !== null
  const waitText = controlText(state)
  const isPaused = state.control === 'paused'
  const isEnding = isCancelRequested || state.control === 'cancelling' || state.isFinishing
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
          <Button
            kind="primary"
            icon={RefreshCw}
            onClick={() => {
              setLostMessage(null)
              setAttempt(attempt + 1)
            }}
          >
            Skúsiť znova
          </Button>
        </div>
      )}
      {!finished && lostMessage === null && (
        <div className="actions">
          <Button
            icon={Square}
            disabled={isEnding}
            onClick={() => {
              setIsCancelRequested(true)
              void control(cancelRun)
            }}
          >
            Zrušiť
          </Button>
          <Button
            kind={isPaused ? 'primary' : 'normal'}
            icon={isPaused ? Play : Pause}
            disabled={isEnding}
            onClick={() => void control(isPaused ? resumeRun : pauseRun)}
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

function startConnection(run: RunSpec): RunConnection {
  if (run.kind === 'undo') return { kind: 'undo', connect: startUndo }
  const { slot, start } = run
  if (start.kind === 'join') return joinConnection('apply')
  return { kind: 'apply', connect: (onEvent) => startApply(slot, start.excludedSources, onEvent) }
}

const PHASE_LABELS: Record<RunPhase, string> = { running: 'prebieha…', paused: 'pozastavené', done: 'dokončené', cancelled: 'zrušené' }

function runTitle(run: RunSpec, phase: RunPhase): string {
  return `${run.kind === 'apply' ? MODE_LABELS[run.mode] : 'Vrátiť beh'}: ${PHASE_LABELS[phase]}`
}
