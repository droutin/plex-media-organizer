import { describe, expect, test } from 'bun:test'
import { filterByStatus, skipExcludedSources, STATUS_FILTERS, summarizeStatuses } from './planSummary.ts'
import type { PlanRow } from './types.ts'

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: '', destination: '', status: 'Planned', confidence: 'High', reason: '',
    ...overrides,
  }
}

const rows = [
  row({ source: 'a', status: 'Planned' }),
  row({ source: 'b', status: 'Conflict' }),
  row({ source: 'c', status: 'Planned' }),
  row({ source: 'd', status: 'AlreadyCorrect' }),
]

describe('summarizeStatuses', () => {
  test('counts per status sorted by status name', () => {
    expect(summarizeStatuses(rows)).toEqual([['AlreadyCorrect', 1], ['Conflict', 1], ['Planned', 2]])
  })

  test('is empty for no rows', () => {
    expect(summarizeStatuses([])).toEqual([])
  })
})

describe('filterByStatus', () => {
  test('All returns every row', () => {
    expect(filterByStatus(rows, 'All')).toEqual(rows)
  })

  test('a status keeps only matching rows', () => {
    expect(filterByStatus(rows, 'Planned').map((planned) => planned.source)).toEqual(['a', 'c'])
    expect(filterByStatus(rows, 'Skipped')).toEqual([])
  })

  test('STATUS_FILTERS starts with All', () => {
    expect(STATUS_FILTERS[0]).toBe('All')
  })
})

describe('skipExcludedSources', () => {
  test('marks excluded sources Skipped with a reason and leaves others identical', () => {
    const result = skipExcludedSources(rows, new Set(['b']))

    expect(result[1]).toEqual({ ...rows[1]!, status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' })
    expect(result[0]).toBe(rows[0]!)
    expect(result[2]).toBe(rows[2]!)
    expect(result[3]).toBe(rows[3]!)
  })
})
