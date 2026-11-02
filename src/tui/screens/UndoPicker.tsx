import { useEffect, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import SelectInput from 'ink-select-input'
import { listRunLogs, readRunLog } from '../../core/csvLog.ts'
import { buildUndoPlan, countRetainedTagWrites, type UndoRow } from '../../core/undoPlan.ts'
import { countUndoKinds, isUndoableLog, summarizeUndo, undoRows } from '../../core/undoRun.ts'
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
      const applyLogs = logs.filter(isUndoableLog)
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

  async function runUndo(rowsToUndo: UndoRow[]) {
    setStage({ kind: 'applying', undoRows: rowsToUndo, index: 0 })
    const progress = [...rowsToUndo]
    const results = await undoRows(rowsToUndo, {
      onRow: (row, index) => {
        progress[index] = row
        setStage({ kind: 'applying', undoRows: [...progress], index: index + 1 })
      },
      shouldStop: () => false,
    })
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
    const { moves, deletes } = countUndoKinds(stage.undoRows)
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

  const { moved, deleted, skipped, conflicts } = summarizeUndo(stage.undoRows)
  return (
    <Box flexDirection="column">
      <Text color="green">
        Hotovo. Vrátených: {moved}, zmazaných: {deleted}, preskočených: {skipped}, konfliktov: {conflicts}.
      </Text>
      <Text dimColor>Stlač akúkoľvek klávesu pre návrat.</Text>
    </Box>
  )
}
