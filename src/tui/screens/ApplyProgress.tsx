import { basename } from 'node:path'
import { useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { applyRows } from '../../core/applyRun.ts'
import type { RunJournal } from '../../core/csvLog.ts'
import type { MetadataWriter } from '../../core/metadata/metadataWriter.ts'
import { groupRowsByVideo } from '../../core/videoOrder.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import type { PlanRow, StepActivity } from '../../core/types.ts'

export interface ApplyProgressProps {
  rows: PlanRow[]
  writer: MetadataWriter
  journal: RunJournal
  onStep: (done: number) => void
  onFinished: (finishedRows: PlanRow[]) => void
}

interface CurrentStep {
  fileName: string
  activity: StepActivity | null
}

export function ApplyProgress({ rows, writer, journal, onStep, onFinished }: ApplyProgressProps) {
  const [videos] = useState(() => groupRowsByVideo(rows))
  const [results, setResults] = useState<PlanRow[]>(() => videos.flat())
  const [currentIndex, setCurrentIndex] = useState(0)
  const [step, setStep] = useState<CurrentStep | null>(null)

  useEffect(() => {
    let cancelled = false

    async function run() {
      const next = videos.flat()
      const { rows: finished } = await applyRows(videos, writer, {
        onStart: (row) => setStep({ fileName: basename(row.destination || row.source), activity: null }),
        onActivity: (activity) => setStep((current) => current && { ...current, activity }),
        onRow: (row, index) => {
          next[index] = row
          setResults([...next])
          setCurrentIndex(index + 1)
          onStep(index + 1)
        },
        checkpoint: async () => (cancelled ? 'stop' : 'continue'),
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
      {!finished && step && (
        <Text>
          {step.fileName}: {activityText(step.activity)}
        </Text>
      )}
      {finished && <Text color="green">Hotovo.</Text>}
    </Box>
  )
}

function activityText(activity: StepActivity | null): string {
  if (activity === null) return 'Pracujem…'
  switch (activity.kind) {
    case 'rewriting':
      return `Prepisujem súbor: ${activity.percent} %`
    case 'waitingForFile':
      return 'Čakám, kým iný program uvoľní súbor…'
  }
}
