import { useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { applyPlanRow } from '../../core/applyPlan.ts'
import type { MetadataWriter } from '../../core/metadata/metadataWriter.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import type { PlanRow } from '../../core/types.ts'

export interface ApplyProgressProps {
  rows: PlanRow[]
  writer: MetadataWriter
  onFinished: (finishedRows: PlanRow[]) => void
}

export function ApplyProgress({ rows, writer, onFinished }: ApplyProgressProps) {
  const [results, setResults] = useState<PlanRow[]>(rows)
  const [currentIndex, setCurrentIndex] = useState(0)

  useEffect(() => {
    let cancelled = false

    async function run() {
      const next = [...rows]
      for (let i = 0; i < next.length; i += 1) {
        if (cancelled) return
        const row = next[i]!
        next[i] = await applyPlanRow(row, writer)
        setResults([...next])
        setCurrentIndex(i + 1)
      }
      if (!cancelled) onFinished(next)
    }

    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const plannedCount = rows.filter((row) => row.status === 'Planned').length
  const doneCount = results.filter((row) => row.status === 'Moved' || row.status === 'Failed' || row.status === 'Conflict').length

  return (
    <Box flexDirection="column">
      <Text bold>Prebieha presun...</Text>
      <Text>
        {Math.min(currentIndex, rows.length)} / {rows.length} spracovaných ({plannedCount} plánovaných presunov)
      </Text>
      {results.slice(Math.max(0, currentIndex - 8), currentIndex).map((row) => (
        <Text key={`${row.source}->${row.destination}`}>
          <StatusBadge status={row.status} /> {row.source}
        </Text>
      ))}
      {doneCount === rows.length && <Text color="green">Hotovo.</Text>}
    </Box>
  )
}
