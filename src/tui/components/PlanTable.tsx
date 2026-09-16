import { useState } from 'react'
import { Box, Text, useInput } from 'ink'
import type { PlanRow, PlanStatus } from '../../core/types.ts'
import { StatusBadge } from './StatusBadge.tsx'

export interface PlanTableProps {
  rows: PlanRow[]
  excludedSources?: Set<string>
  onToggleExclude?: (source: string) => void
  visibleRowCount?: number
}

const FILTER_OPTIONS: Array<PlanStatus | 'All'> = [
  'All', 'Planned', 'Conflict', 'NeedsReview', 'Skipped', 'AlreadyCorrect',
]

export function PlanTable({ rows, excludedSources, onToggleExclude, visibleRowCount = 15 }: PlanTableProps) {
  const [cursor, setCursor] = useState(0)
  const [filterIndex, setFilterIndex] = useState(0)
  const filter = FILTER_OPTIONS[filterIndex]!
  const filteredRows = filter === 'All' ? rows : rows.filter((row) => row.status === filter)
  const maxScroll = Math.max(0, filteredRows.length - visibleRowCount)
  const scrollOffset = Math.max(0, Math.min(cursor, maxScroll))
  const visibleRows = filteredRows.slice(scrollOffset, scrollOffset + visibleRowCount)

  useInput((input, key) => {
    if (key.downArrow) setCursor((c) => Math.min(c + 1, Math.max(0, filteredRows.length - 1)))
    if (key.upArrow) setCursor((c) => Math.max(c - 1, 0))
    if (input === 'f') {
      setFilterIndex((i) => (i + 1) % FILTER_OPTIONS.length)
      setCursor(0)
    }
    if (input === ' ' && onToggleExclude) {
      const row = filteredRows[cursor]
      if (row) onToggleExclude(row.source)
    }
  })

  return (
    <Box flexDirection="column">
      <Text dimColor>
        Filter: {filter} (f = zmeniť, ↑↓ = pohyb{onToggleExclude ? ', medzerník = vylúčiť riadok' : ''})
      </Text>
      {visibleRows.map((row, index) => {
        const absoluteIndex = scrollOffset + index
        const isSelected = absoluteIndex === cursor
        const isExcluded = excludedSources?.has(row.source) ?? false
        return (
          <Text key={`${row.action}|${row.source}|${row.destination}`} inverse={isSelected}>
            {isExcluded ? '☐ ' : '  '}
            <StatusBadge status={row.status} /> {row.mediaType.padEnd(10)} {row.source}
            {row.destination ? ` -> ${row.destination}` : ''}
          </Text>
        )
      })}
      <Text dimColor>
        {filteredRows.length} riadkov (zobrazené {filteredRows.length === 0 ? 0 : scrollOffset + 1}-
        {Math.min(scrollOffset + visibleRowCount, filteredRows.length)})
      </Text>
    </Box>
  )
}
