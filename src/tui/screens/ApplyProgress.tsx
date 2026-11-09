import { useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { applyRows } from '../../core/applyRun.ts'
import type { RunJournal } from '../../core/csvLog.ts'
import type { MetadataWriter } from '../../core/metadata/metadataWriter.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import type { PlanRow } from '../../core/types.ts'

export interface ApplyProgressProps {
  rows: PlanRow[]
  writer: MetadataWriter
  journal: RunJournal
  onStep: (done: number) => void
  onFinished: (finishedRows: PlanRow[]) => void
}

export function ApplyProgress({ rows, writer, journal, onStep, onFinished }: ApplyProgressProps) {
  const [results, setResults] = useState<PlanRow[]>(rows)
  const [currentIndex, setCurrentIndex] = useState(0)

  useEffect(() => {
    let cancelled = false

    async function run() {
      const next = [...rows]
      const finished = await applyRows(rows, writer, {
        onRow: (row, index) => {
          next[index] = row
          setResults([...next])
          setCurrentIndex(index + 1)
          onStep(index + 1)
        },
        shouldStop: () => cancelled,
        journal,
      })
      if (!cancelled) onFinished(finished)
    }

    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const plannedCount = rows.filter((row) => row.status === 'Planned').length
  const finished = currentIndex >= rows.length

  return (
    <Box flexDirection="column">
      <Text bold>Prebieha zápis...</Text>
      <Text>
        {Math.min(currentIndex, rows.length)} / {rows.length} spracovaných ({plannedCount} plánovaných operácií)
      </Text>
      {results.slice(Math.max(0, currentIndex - 8), currentIndex).map((row) => (
        <Text key={`${row.action}|${row.source}|${row.destination}`}>
          <StatusBadge status={row.status} /> {row.source}
        </Text>
      ))}
      {finished && <Text color="green">Hotovo.</Text>}
    </Box>
  )
}
