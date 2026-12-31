import { useEffect, useRef, useState } from 'react'
import type { RunMode } from '../../../core/types.ts'
import type { UndoRow } from '../../../core/undoPlan.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import type { ApplyEvent, PlanRowView, PlanSlot, UndoEvent } from '../../protocol.ts'
import { startApply, startUndo, streamError } from '../api.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { MODE_LABELS } from '../labels.ts'
import { failedRows, fileName, outcomeSentence, stepText } from '../runText.ts'

export type RunSpec = { kind: 'apply'; slot: PlanSlot; mode: RunMode; excludedSources: string[] } | { kind: 'undo' }

export interface RunProgressProps {
  run: RunSpec
  /** Called when the run's stream has ended, before the user closes the result. */
  onFinished: () => void
  onExit: () => void
  onError: (error: unknown) => void
}

type Outcome =
  | { kind: 'apply'; logPath: string; summary: Extract<ApplyEvent, { type: 'done' }>['summary'] }
  | { kind: 'undo'; summary: Extract<UndoEvent, { type: 'done' }>['summary'] }

interface Progress {
  index: number
  total: number
  recentRows: PlanRowView[]
  failed: PlanRowView[]
  recentUndoRows: UndoRow[]
  outcome: Outcome | null
}

const RECENT_ROW_COUNT = 8

export function RunProgress({ run, onFinished, onExit, onError }: RunProgressProps) {
  const latestFinished = useRef(onFinished)
  latestFinished.current = onFinished
  const [progress, setProgress] = useState<Progress>({
    index: 0,
    total: 0,
    recentRows: [],
    failed: [],
    recentUndoRows: [],
    outcome: null,
  })

  useEffect(() => {
    let cancelled = false
    function update(change: (current: Progress) => Progress) {
      if (!cancelled) setProgress(change)
    }

    const finished =
      run.kind === 'apply'
        ? startApply(run.slot, run.excludedSources, (event) => {
            switch (event.type) {
              case 'row':
                update((current) => ({
                  ...current,
                  index: event.index + 1,
                  total: event.total,
                  recentRows: [...current.recentRows, event.row].slice(-RECENT_ROW_COUNT),
                  failed: [...current.failed, ...failedRows([event.row])],
                }))
                break
              case 'step':
              case 'activity':
              case 'control':
              case 'finishing':
                break
              case 'done':
                update((current) => ({
                  ...current,
                  outcome: { kind: 'apply', logPath: event.logPath, summary: event.summary },
                }))
                break
              case 'error':
                throw streamError(event)
            }
          })
        : startUndo((event) => {
            switch (event.type) {
              case 'row':
                update((current) => ({
                  ...current,
                  index: event.index + 1,
                  total: event.total,
                  recentUndoRows: [...current.recentUndoRows, event.row].slice(-RECENT_ROW_COUNT),
                }))
                break
              case 'control':
                break
              case 'done':
                update((current) => ({ ...current, outcome: { kind: 'undo', summary: event.summary } }))
                break
              case 'error':
                throw streamError(event)
            }
          })
    // The session is idle again only when the stream has ended, so the caller's next request waits for that.
    finished.then(
      () => latestFinished.current(),
      (error: unknown) => {
        if (!cancelled) onError(error)
      },
    )

    return () => {
      cancelled = true
    }
  }, [])

  const { index, total, recentRows, failed, recentUndoRows, outcome } = progress
  const finished = outcome !== null
  return (
    <section className="card">
      <h2>{runTitle(run, finished)}</h2>
      <progress value={index} max={Math.max(total, 1)} aria-label="Priebeh" />
      <p className="muted">
        Krok {index} z {total}
      </p>
      {!finished && recentRows.length > 0 && (
        <ul className="recent">
          {recentRows.map((row, position) => (
            <li key={`${index}-${position}`}>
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
      {outcome !== null && (
        <div className="done">
          <OutcomeDetails outcome={outcome} />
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
            <button type="button" className="primary" autoFocus onClick={onExit}>
              Hotovo
            </button>
          </div>
        </div>
      )}
    </section>
  )
}

function OutcomeDetails({ outcome }: { outcome: Outcome }) {
  switch (outcome.kind) {
    case 'apply':
      return (
        <>
          <p className={outcome.summary.some(([status]) => status === 'Failed') ? 'error-text' : 'success'}>
            {outcomeSentence(outcome.summary)}
          </p>
          <p className="muted small">
            Log: <span className="path" title={outcome.logPath}>{fileName(outcome.logPath)}</span>
          </p>
        </>
      )
    case 'undo': {
      const { moved, deleted, restored, skipped, conflicts } = outcome.summary
      return (
        <p className={conflicts > 0 ? 'error-text' : 'success'}>
          Hotovo. Vrátené presuny: {moved}, zmazané súbory: {deleted}, obnovené zo zálohy: {restored}, preskočené: {skipped}, konflikty: {conflicts}.
        </p>
      )
    }
  }
}

function runTitle(run: RunSpec, finished: boolean): string {
  const name = run.kind === 'apply' ? MODE_LABELS[run.mode] : 'Vrátiť beh'
  return finished ? `${name}: dokončené` : `${name}: prebieha…`
}
