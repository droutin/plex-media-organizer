import { useEffect, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import SelectInput from 'ink-select-input'
import { listRunLogs, readRunLog } from '../../core/csvLog.ts'
import { applyUndoRow, buildUndoPlan, countRetainedTagWrites, type UndoRow } from '../../core/undoPlan.ts'
import { ConfirmGate } from '../components/ConfirmGate.tsx'

export interface UndoPickerProps {
  logsPath: string
  onExit: () => void
}

interface LogOption {
  label: string
  value: string
}

function describeLogFile(fullPath: string): string {
  const fileName = fullPath.split(/[\\/]/).pop() ?? fullPath
  const match = /^plex-organizer-(\d{8}-\d{6})-(preview|apply|tag)\.csv$/i.exec(fileName)
  if (!match) return fileName
  return `${match[1]} (${match[2]})`
}

type Stage =
  | { kind: 'loading' }
  | { kind: 'no-logs' }
  | { kind: 'select-log'; options: LogOption[] }
  | { kind: 'preview'; logPath: string; undoRows: UndoRow[]; retainedTagWrites: number }
  | { kind: 'applying'; undoRows: UndoRow[]; index: number }
  | { kind: 'done'; undoRows: UndoRow[] }

export function UndoPicker({ logsPath, onExit }: UndoPickerProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })

  useEffect(() => {
    void listRunLogs(logsPath).then((logs) => {
      const applyLogs = logs.filter((path) => path.includes('-apply.csv') || path.includes('-tag.csv'))
      if (applyLogs.length === 0) {
        setStage({ kind: 'no-logs' })
        return
      }
      setStage({
        kind: 'select-log',
        options: applyLogs.map((path) => ({ label: describeLogFile(path), value: path })),
      })
    })
  }, [logsPath])

  useInput(() => {
    if (stage.kind === 'no-logs' || stage.kind === 'done') onExit()
    if (stage.kind === 'preview' && stage.undoRows.length === 0) onExit()
  })

  async function selectLog(logPath: string) {
    const rows = await readRunLog(logPath)
    setStage({ kind: 'preview', logPath, undoRows: buildUndoPlan(rows), retainedTagWrites: countRetainedTagWrites(rows) })
  }

  async function runUndo(undoRows: UndoRow[]) {
    setStage({ kind: 'applying', undoRows, index: 0 })
    const results = [...undoRows]
    for (let i = 0; i < results.length; i += 1) {
      results[i] = await applyUndoRow(results[i]!)
      setStage({ kind: 'applying', undoRows: [...results], index: i + 1 })
    }
    setStage({ kind: 'done', undoRows: results })
  }

  if (stage.kind === 'loading') return <Text>Načítavam logy...</Text>

  if (stage.kind === 'no-logs') {
    return (
      <Box flexDirection="column">
        <Text color="yellow">V priečinku logov sa nenašiel žiadny apply ani tag log.</Text>
        <Text dimColor>Stlač akúkoľvek klávesu pre návrat.</Text>
      </Box>
    )
  }

  if (stage.kind === 'select-log') {
    return (
      <Box flexDirection="column">
        <Text>Vyber log na vrátenie:</Text>
        <SelectInput items={stage.options} onSelect={(item) => void selectLog(item.value)} />
      </Box>
    )
  }

  if (stage.kind === 'preview') {
    const reversibleCount = stage.undoRows.length
    const moves = stage.undoRows.filter((row) => row.kind === 'move').length
    const deletes = stage.undoRows.length - moves
    return (
      <Box flexDirection="column">
        <Text bold>Log: {stage.logPath}</Text>
        <Text>
          Na vrátenie: {moves} presunov, {deletes} vytvorených súborov na zmazanie.
        </Text>
        {stage.retainedTagWrites > 0 && (
          <Text color="yellow">{stage.retainedTagWrites} súborov má nové tagy — undo ich nevracia.</Text>
        )}
        {stage.undoRows.slice(0, 15).map((row) => (
          <Text key={`${row.kind}:${row.source}`}>
            {row.kind === 'delete' ? `zmazať ${row.source}` : `${row.source} -> ${row.destination}`}
          </Text>
        ))}
        {reversibleCount === 0 ? (
          <Text dimColor>Niet čo vrátiť. Stlač akúkoľvek klávesu pre návrat.</Text>
        ) : (
          <ConfirmGate word="UNDO" onConfirm={() => void runUndo(stage.undoRows)} onCancel={onExit} />
        )}
      </Box>
    )
  }

  if (stage.kind === 'applying') {
    return (
      <Box flexDirection="column">
        <Text bold>Prebieha vrátenie...</Text>
        <Text>
          {stage.index} / {stage.undoRows.length}
        </Text>
      </Box>
    )
  }

  const moved = stage.undoRows.filter((row) => row.status === 'Moved').length
  const deleted = stage.undoRows.filter((row) => row.status === 'Deleted').length
  const skipped = stage.undoRows.filter((row) => row.status === 'Skipped').length
  const conflicts = stage.undoRows.filter((row) => row.status === 'Conflict').length
  return (
    <Box flexDirection="column">
      <Text color="green">
        Hotovo. Vrátených: {moved}, zmazaných: {deleted}, preskočených: {skipped}, konfliktov: {conflicts}.
      </Text>
      <Text dimColor>Stlač akúkoľvek klávesu pre návrat.</Text>
    </Box>
  )
}
