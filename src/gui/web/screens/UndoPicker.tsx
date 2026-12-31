import { useEffect, useState } from 'react'
import type { RunLogEntry, UndoPreview } from '../../protocol.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import { getUndoLogs, previewUndo } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { ConfirmModal } from './ConfirmModal.tsx'
import { RunProgress } from './RunProgress.tsx'

export interface UndoPickerProps {
  /** True shows the undo that already runs instead of the list of runs. */
  isJoining: boolean
  onFinished: () => void
  onExit: () => void
  /** Called when the undo did not start or failed as a whole. */
  onRunFailed: (error: unknown) => void
  onError: (error: unknown) => void
}

type Stage =
  | { kind: 'loading' }
  | { kind: 'no-logs' }
  | { kind: 'select-log'; logs: RunLogEntry[] }
  | { kind: 'loading-preview'; logs: RunLogEntry[] }
  | { kind: 'preview'; logs: RunLogEntry[]; preview: UndoPreview; confirming: boolean }
  | { kind: 'running'; start: { kind: 'start' } | { kind: 'join' } }

const PREVIEW_ROW_COUNT = 15

export function UndoPicker({ isJoining, onFinished, onExit, onRunFailed, onError }: UndoPickerProps) {
  const [stage, setStage] = useState<Stage>(isJoining ? { kind: 'running', start: { kind: 'join' } } : { kind: 'loading' })

  useEffect(() => {
    if (isJoining) return
    let cancelled = false
    getUndoLogs().then(
      (logs) => {
        if (!cancelled) setStage(logs.length === 0 ? { kind: 'no-logs' } : { kind: 'select-log', logs })
      },
      (error: unknown) => {
        if (!cancelled) onError(error)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  async function selectLog(logs: RunLogEntry[], logPath: string) {
    setStage({ kind: 'loading-preview', logs })
    try {
      setStage({ kind: 'preview', logs, preview: await previewUndo(logPath), confirming: false })
    } catch (error) {
      setStage({ kind: 'select-log', logs })
      onError(error)
    }
  }

  switch (stage.kind) {
    case 'loading':
      return (
        <section className="card">
          <h2>Ktorý beh vrátiť?</h2>
          <BusyBar label="Načítavam logy…" />
        </section>
      )
    case 'loading-preview':
      return (
        <section className="card">
          <h2>Vrátiť beh</h2>
          <BusyBar label="Načítavam log…" />
        </section>
      )
    case 'no-logs':
      return (
        <section className="card">
          <p>Zatiaľ nie je čo vrátiť. Beh sa dá vrátiť po tom, čo niečo usporiadaš alebo doplníš metadáta.</p>
          <div className="actions">
            <button type="button" onClick={onExit}>
              Späť
            </button>
          </div>
        </section>
      )
    case 'select-log': {
      const { logs } = stage
      return (
        <section className="card">
          <h2>Ktorý beh vrátiť?</h2>
          <ul className="menu">
            {logs.map((log) => (
              <li key={log.path}>
                <button type="button" className="menu-item" onClick={() => void selectLog(logs, log.path)}>
                  <span className="menu-label">{log.label}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="actions">
            <button type="button" onClick={onExit}>
              Späť
            </button>
          </div>
        </section>
      )
    }
    case 'preview': {
      const { logs, preview, confirming } = stage
      return (
        <section className="card">
          <h2>Vrátiť beh</h2>
          <p>
            Log: <span className="path">{preview.logPath}</span>
          </p>
          <p>
            Na vrátenie: {preview.moves} presunov, {preview.deletes} vytvorených súborov na zmazanie, {preview.restores} súborov na obnovenie zo zálohy.
          </p>
          {preview.retainedTagWrites > 0 && (
            <p className="notice">Tagy zapísané do súborov ostanú (súbory: {preview.retainedTagWrites}).</p>
          )}
          <ul className="recent">
            {preview.rows.slice(0, PREVIEW_ROW_COUNT).map((row) => (
              <li key={`${row.kind}:${undoRowPath(row)}`} className="path">
                {undoRowText(row, '→')}
              </li>
            ))}
          </ul>
          {preview.rows.length > PREVIEW_ROW_COUNT && (
            <p className="muted">a ďalších {preview.rows.length - PREVIEW_ROW_COUNT}</p>
          )}
          {preview.rows.length === 0 && <p className="muted">Niet čo vrátiť.</p>}
          <div className="actions">
            <button type="button" onClick={() => setStage({ kind: 'select-log', logs })}>
              Späť
            </button>
            {preview.rows.length > 0 && (
              <button
                type="button"
                className="primary"
                onClick={() => setStage({ kind: 'preview', logs, preview, confirming: true })}
              >
                Vrátiť beh…
              </button>
            )}
          </div>
          {confirming && (
            <ConfirmModal
              title="Vrátiť beh?"
              confirmLabel="Vrátiť beh"
              onConfirm={() => setStage({ kind: 'running', start: { kind: 'start' } })}
              onCancel={() => setStage({ kind: 'preview', logs, preview, confirming: false })}
            >
              <p>Vráti sa {preview.moves} presunov, zmaže {preview.deletes} vytvorených súborov a obnoví {preview.restores} súborov zo zálohy.</p>
            </ConfirmModal>
          )}
        </section>
      )
    }
    case 'running':
      return <RunProgress run={{ kind: 'undo', start: stage.start }} onFinished={onFinished} onExit={onExit} onError={onRunFailed} />
  }
}
