import { Activity, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { RunLogEntry, UndoPreview } from '../../protocol.ts'
import { undoRowPath, undoRowText } from '../../../core/undoRowText.ts'
import { getUndoLogs, previewUndo } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { delay } from '../followRun.ts'
import { ConfirmModal } from './ConfirmModal.tsx'

export interface UndoPickerProps {
  /** Starts the undo of the previewed run. */
  onStart: (logPath: string) => void
  onExit: () => void
  onError: (error: unknown) => void
  /** The run to preview at once, without choosing it. */
  initialLogPath?: string
}

type Stage =
  | { kind: 'loading' }
  | { kind: 'no-logs' }
  | { kind: 'select-log'; logs: RunLogEntry[] }
  | { kind: 'loading-preview'; logs: RunLogEntry[]; isBlocked: boolean }
  | { kind: 'preview'; logs: RunLogEntry[]; preview: UndoPreview; confirming: boolean }

const PREVIEW_ROW_COUNT = 15
// a starting guess, not measured
const BUSY_RETRY_MS = 500

export function UndoPicker({ onStart, onExit, onError, initialLogPath }: UndoPickerProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })
  // a newer preview, Späť or leaving the screen ends the wait for an older one
  const newestPreview = useRef(0)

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
      newestPreview.current += 1
    }
  }, [])

  async function selectLog(logs: RunLogEntry[], logPath: string) {
    const id = ++newestPreview.current
    setStage({ kind: 'loading-preview', logs, isBlocked: false })
    // no attempt limit: a plan takes as long as its lookups
    while (id === newestPreview.current) {
      try {
        const preview = await previewUndo(logPath)
        if (id === newestPreview.current) setStage({ kind: 'preview', logs, preview, confirming: false })
        return
      } catch (error) {
        if (id !== newestPreview.current) return
        if (!hasApiCode(error, 'busy')) {
          setStage({ kind: 'select-log', logs })
          onError(error)
          return
        }
        setStage({ kind: 'loading-preview', logs, isBlocked: true })
        await delay(BUSY_RETRY_MS)
      }
    }
  }

  function backToLogs(logs: RunLogEntry[]) {
    newestPreview.current += 1
    setStage({ kind: 'select-log', logs })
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
    case 'loading-preview': {
      const { logs, isBlocked } = stage
      return (
        <>
          <PageHeader title="Procesy" subtitle="Vrátiť beh" actions={isBlocked ? <Button onClick={() => backToLogs(logs)}>Späť</Button> : undefined} />
          <div className="page-body">
            <BusyBar label={isBlocked ? 'Náhľad sa načíta, keď skončí príprava plánu.' : 'Načítavam log…'} />
          </div>
        </>
      )
    }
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
                    {log.label}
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
                <Button onClick={() => backToLogs(logs)}>Späť</Button>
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
              Na vrátenie: {preview.counts.moves} presunov, {preview.counts.deletes} vytvorených súborov na zmazanie, {preview.counts.restores} súborov na obnovenie zo zálohy.
            </p>
            {preview.counts.retainedTagWrites > 0 && <Notice tone="warning">Tagy zapísané do súborov ostanú (súbory: {preview.counts.retainedTagWrites}).</Notice>}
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
              onConfirm={() => onStart(preview.logPath)}
              onCancel={() => setStage({ kind: 'preview', logs, preview, confirming: false })}
            >
              <p>Vráti sa {preview.counts.moves} presunov, zmaže {preview.counts.deletes} vytvorených súborov a obnoví {preview.counts.restores} súborov zo zálohy.</p>
            </ConfirmModal>
          )}
        </>
      )
    }
  }
}
