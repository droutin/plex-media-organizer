import { describe, expect, test } from 'bun:test'
import { skipExcludedItems, summarizeStatuses } from './planSummary.ts'
import { buildPlanItems } from './planItems.ts'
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

describe('skipExcludedItems', () => {
  test('leaving out one episode of a season keeps the pictures of the others and the season poster', () => {
    const season = 'C:\\TV\\Show\\Season 01'
    const videos = ['E01', 'E02', 'E03'].map((code) => `${season}\\${code}.mkv`)
    const image = (file: string, owners: string[]) => ({
      ...rows[0]!, action: 'SaveArtwork' as const, mediaType: 'TV' as const, source: season,
      destination: `${season}\\${file}`, status: 'Planned' as const, videoSources: owners,
    })
    const plan = [
      ...videos.map((source) => ({ ...rows[0]!, action: 'None' as const, mediaType: 'TV' as const, source, destination: source, status: 'AlreadyCorrect' as const })),
      image('E01.jpg', [videos[0]!]),
      image('E02.jpg', [videos[1]!]),
      image('E03.jpg', [videos[2]!]),
      image('Season01.jpg', videos),
    ]

    const skipped = skipExcludedItems(plan, new Set([videos[0]!])).filter((row) => row.status === 'Skipped')

    expect(skipped.map((row) => row.destination)).toEqual([videos[0]!, `${season}\\E01.jpg`])
    const keys = buildPlanItems(plan, []).map((item) => item.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test('marks the rows of excluded items Skipped with a reason and leaves others identical', () => {
    const result = skipExcludedItems(rows, new Set(['b']))

    expect(result[1]).toEqual({ ...rows[1]!, status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' })
    expect(result[0]).toBe(rows[0]!)
    expect(result[2]).toBe(rows[2]!)
    expect(result[3]).toBe(rows[3]!)
  })
})
