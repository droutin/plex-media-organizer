import { useEffect, useState } from 'react'
import type { RunMode } from '../../../core/types.ts'
import type { UndoRow } from '../../../core/undoPlan.ts'
import type { ApplyEvent, PlanRowView, UndoEvent } from '../../protocol.ts'
import { startApply, startUndo, streamError } from '../api.ts'
import { StatusBadge, StatusSummary } from '../components/StatusBadge.tsx'

export type RunSpec = { kind: 'apply'; mode: RunMode; excludedSources: string[] } | { kind: 'undo' }

export interface RunProgressProps {
  run: RunSpec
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
  recentUndoRows: UndoRow[]
  outcome: Outcome | null
}

const RECENT_ROW_COUNT = 8

export function RunProgress({ run, onExit, onError }: RunProgressProps) {
  const [progress, setProgress] = useState<Progress>({ index: 0, total: 0, recentRows: [], recentUndoRows: [], outcome: null })

  useEffect(() => {
    let cancelled = false
    function update(change: (current: Progress) => Progress) {
      if (!cancelled) setProgress(change)
    }

    const finished =
      run.kind === 'apply'
        ? startApply(run.excludedSources, (event) => {
            switch (event.type) {
              case 'row':
                update((current) => ({
                  ...current,
                  index: event.index + 1,
                  total: event.total,
                  recentRows: [...current.recentRows, event.row].slice(-RECENT_ROW_COUNT),
                }))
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
              case 'done':
                update((current) => ({ ...current, outcome: { kind: 'undo', summary: event.summary } }))
                break
              case 'error':
                throw streamError(event)
            }
          })
    finished.catch((error: unknown) => {
      if (!cancelled) onError(error)
    })

    return () => {
      cancelled = true
    }
  }, [])

  const { index, total, recentRows, recentUndoRows, outcome } = progress
  return (
    <section className="card">
      <h2>{runTitle(run.kind, outcome !== null)}</h2>
      {run.kind === 'apply' && <p className="muted">Režim: {run.mode}</p>}
      <progress value={index} max={Math.max(total, 1)} aria-label="Priebeh" />
      <p>
        {index} / {total}
      </p>
      {recentRows.length > 0 && (
        <ul className="recent">
          {recentRows.map((row, position) => (
            <li key={`${index}-${position}`}>
              <StatusBadge status={row.status} /> <span className="path">{row.source}</span>
            </li>
          ))}
        </ul>
      )}
      {recentUndoRows.length > 0 && (
        <ul className="recent">
          {recentUndoRows.map((row) => (
            <li key={`${row.kind}:${row.source}`}>
              <span className={`badge badge-${undoStatusColor(row.status)}`}>{row.status}</span>{' '}
              <span className="path">{row.kind === 'delete' ? `zmazať ${row.source}` : row.source}</span>
            </li>
          ))}
        </ul>
      )}
      {outcome !== null && (
        <div className="done">
          <p className="success">Hotovo.</p>
          <OutcomeDetails outcome={outcome} />
          <div className="actions">
            <button type="button" className="primary" onClick={onExit}>
              Späť do menu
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
          <StatusSummary summary={outcome.summary} />
          <p>
            Log: <span className="path">{outcome.logPath}</span>
          </p>
        </>
      )
    case 'undo': {
      const { moved, deleted, skipped, conflicts } = outcome.summary
      return (
        <p>
          Vrátených: {moved}, zmazaných: {deleted}, preskočených: {skipped}, konfliktov: {conflicts}.
        </p>
      )
    }
  }
}

function undoStatusColor(status: UndoRow['status']): 'green' | 'red' | 'gray' {
  switch (status) {
    case 'Moved':
    case 'Deleted':
      return 'green'
    case 'Conflict':
    case 'Failed':
      return 'red'
    case 'Skipped':
    case 'Pending':
      return 'gray'
  }
}

function runTitle(kind: RunSpec['kind'], finished: boolean): string {
  if (kind === 'apply') return finished ? 'Zápis skončil' : 'Prebieha zápis…'
  return finished ? 'Vrátenie skončilo' : 'Prebieha vrátenie…'
}
