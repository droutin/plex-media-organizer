import { useMemo, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import { PlanTable } from '../components/PlanTable.tsx'
import { ConfirmGate } from '../components/ConfirmGate.tsx'
import type { PlanRow, RunMode } from '../../core/types.ts'

export interface PlanReviewProps {
  rows: PlanRow[]
  mode: RunMode
  onApply?: (rowsToApply: PlanRow[]) => void
  onExit: () => void
}

function summarize(rows: PlanRow[]): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
}

export function PlanReview({ rows, mode, onApply, onExit }: PlanReviewProps) {
  const [excludedSources, setExcludedSources] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const summary = useMemo(() => summarize(rows), [rows])

  useInput((input, key) => {
    if (confirming) return
    if (input === 'q' || key.escape) onExit()
    if (mode === 'Apply' && input === 'a' && onApply) setConfirming(true)
  })

  function toggleExclude(source: string) {
    setExcludedSources((current) => {
      const next = new Set(current)
      if (next.has(source)) next.delete(source)
      else next.add(source)
      return next
    })
  }

  return (
    <Box flexDirection="column">
      <Text bold>{mode === 'Apply' ? 'Apply — kontrola plánu' : 'Preview — kontrola plánu'}</Text>
      <PlanTable
        rows={rows}
        excludedSources={excludedSources}
        onToggleExclude={mode === 'Apply' ? toggleExclude : undefined}
      />
      <Box marginTop={1} flexDirection="column">
        <Text bold>Súhrn:</Text>
        {summary.map(([status, count]) => (
          <Text key={status}>
            {'  '}
            {status.padEnd(16)} {count}
          </Text>
        ))}
      </Box>
      {mode === 'Apply' && !confirming && <Text dimColor>a = spustiť apply, q = koniec</Text>}
      {mode === 'Preview' && <Text dimColor>q = koniec</Text>}
      {confirming && (
        <ConfirmGate
          word="APPLY"
          onConfirm={() =>
            onApply?.(
              rows.map((row) =>
                excludedSources.has(row.source)
                  ? { ...row, status: 'Skipped' as const, reason: 'Vylúčené používateľom v náhľade.' }
                  : row,
              ),
            )
          }
          onCancel={() => setConfirming(false)}
        />
      )}
    </Box>
  )
}
