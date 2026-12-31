import { Activity, Undo2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { RunLogEntry, UndoPreview } from '../../protocol.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import { getUndoLogs, previewUndo } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ConfirmModal } from './ConfirmModal.tsx'

export interface UndoPickerProps {
  /** Starts the undo of the previewed run. */
  onStart: () => void
  onExit: () => void
  onError: (error: unknown) => void
  /** The run to preview at once, without choosing it. */
  initialLogPath?: string
}

type Stage =
  | { kind: 'loading' }
  | { kind: 'no-logs' }
  | { kind: 'select-log'; logs: RunLogEntry[] }
  | { kind: 'loading-preview'; logs: RunLogEntry[] }
  | { kind: 'preview'; logs: RunLogEntry[]; preview: UndoPreview; confirming: boolean }

const PREVIEW_ROW_COUNT = 15

export function UndoPicker({ onStart, onExit, onError, initialLogPath }: UndoPickerProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })

  useEffect(() => {
    let cancelled = false
    getUndoLogs().then(
      (logs) => {
        if (cancelled) return
        if (logs.length === 0) setStage({ kind: 'no-logs' })
        else if (initialLogPath === undefined) setStage({ kind: 'select-log', logs })
        else void selectLog(logs, initialLogPath)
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
        <>
          <PageHeader title="Procesy" subtitle="Ktorý beh vrátiť?" />
          <div className="page-body">
            <BusyBar label="Načítavam logy…" />
          </div>
        </>
      )
    case 'loading-preview':
      return (
        <>
          <PageHeader title="Procesy" subtitle="Vrátiť beh" />
          <div className="page-body">
            <BusyBar label="Načítavam log…" />
          </div>
        </>
      )
    case 'no-logs':
      return (
        <>
          <PageHeader title="Procesy" />
          <EmptyState
            icon={Activity}
            title="Zatiaľ nie je čo vrátiť"
            text="Beh sa dá vrátiť po tom, čo niečo usporiadaš alebo doplníš metadáta."
            action={<Button onClick={onExit}>Späť</Button>}
          />
        </>
      )
    case 'select-log': {
      const { logs } = stage
      return (
        <>
          <PageHeader title="Procesy" subtitle="Ktorý beh vrátiť?" actions={<Button onClick={onExit}>Späť</Button>} />
          <div className="page-body">
            <ul className="menu">
              {logs.map((log) => (
                <li key={log.path}>
                  <button type="button" className="menu-item" onClick={() => void selectLog(logs, log.path)}>
                    <span className="menu-label">{log.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </>
      )
    }
    case 'preview': {
      const { logs, preview, confirming } = stage
      return (
        <>
          <PageHeader
            title="Procesy"
            subtitle="Vrátiť beh"
            actions={
              <>
                <Button onClick={() => setStage({ kind: 'select-log', logs })}>Späť</Button>
                {preview.rows.length > 0 && (
                  <Button kind="primary" icon={Undo2} onClick={() => setStage({ kind: 'preview', logs, preview, confirming: true })}>
                    Vrátiť beh…
                  </Button>
                )}
              </>
            }
          />
          <div className="page-body">
            <p>
              Log: <span className="path">{preview.logPath}</span>
            </p>
            <p>
              Na vrátenie: {preview.moves} presunov, {preview.deletes} vytvorených súborov na zmazanie, {preview.restores} súborov na obnovenie zo zálohy.
            </p>
            {preview.retainedTagWrites > 0 && <Notice tone="warning">Tagy zapísané do súborov ostanú (súbory: {preview.retainedTagWrites}).</Notice>}
            <ul className="recent">
              {preview.rows.slice(0, PREVIEW_ROW_COUNT).map((row) => (
                <li key={`${row.kind}:${undoRowPath(row)}`} className="path">
                  {undoRowText(row, '→')}
                </li>
              ))}
            </ul>
            {preview.rows.length > PREVIEW_ROW_COUNT && <p className="muted">a ďalších {preview.rows.length - PREVIEW_ROW_COUNT}</p>}
            {preview.rows.length === 0 && <p className="muted">Niet čo vrátiť.</p>}
          </div>
          {confirming && (
            <ConfirmModal
              title="Vrátiť beh?"
              confirmLabel="Vrátiť beh"
              onConfirm={onStart}
              onCancel={() => setStage({ kind: 'preview', logs, preview, confirming: false })}
            >
              <p>Vráti sa {preview.moves} presunov, zmaže {preview.deletes} vytvorených súborov a obnoví {preview.restores} súborov zo zálohy.</p>
            </ConfirmModal>
          )}
        </>
      )
    }
  }
}
