import { describe, expect, test } from 'bun:test'
import { skipExcludedSources } from './planSummary.ts'
import type { PlanRow } from './types.ts'
import { groupRowsByVideo } from './videoOrder.ts'

const FIRST = 'C:\\Inbox\\Show.S01E01.mkv'
const SECOND = 'C:\\Inbox\\Show.S01E02.mkv'

function row(name: string, overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'TV',
    source: '', destination: name, status: 'Planned', confidence: 'High', reason: '',
    ...overrides,
  }
}

const move = (name: string, source: string) => row(name, { source })
const unmatched = (name: string) => row(name, { action: 'MoveUnmatched', mediaType: 'Unknown', source: `C:\\Inbox\\${name}` })

// the order computePlan makes: all videos, all sidecars, then the metadata of every video by kind
const plan: PlanRow[] = [
  move('move 1', FIRST),
  unmatched('unmatched'),
  move('move 2', SECOND),
  row('subtitle 1', { action: 'MoveSidecar', mediaType: 'Sidecar', source: 'C:\\Inbox\\Show.S01E01.srt', videoSources: [FIRST] }),
  row('image 1', { action: 'SaveArtwork', source: 'C:\\TV\\Show', videoSources: [FIRST] }),
  row('tags 1', { action: 'WriteTags', source: FIRST, videoSources: [FIRST] }),
  row('tags 2', { action: 'WriteTags', source: SECOND, videoSources: [SECOND.toUpperCase()] }),
  row('show nfo', { action: 'WriteNfo', source: 'C:\\TV\\Show', videoSources: [FIRST, SECOND] }),
  row('unreadable', { action: 'Review', mediaType: 'Unknown', source: 'C:\\Inbox\\locked', status: 'NeedsReview' }),
]

const names = (rows: PlanRow[]) => groupRowsByVideo(rows).map((group) => group.map(({ destination }) => destination))

describe('groupRowsByVideo', () => {
  test('keeps every step of a video together and in the order the run needs', () => {
    expect(names(plan)).toEqual([
      ['move 1', 'subtitle 1', 'tags 1', 'show nfo', 'image 1'],
      ['unmatched'],
      ['move 2', 'tags 2'],
      ['unreadable'],
    ])
  })

  test('gives a shared step to the first video that is not excluded', () => {
    expect(names(skipExcludedSources(plan, new Set([FIRST])))[2]).toEqual(['move 2', 'tags 2', 'show nfo'])
  })

  test('keeps a shared step when all its videos are excluded', () => {
    expect(names(skipExcludedSources(plan, new Set([FIRST, SECOND]))).flat().toSorted()).toEqual(
      plan.map(({ destination }) => destination).toSorted(),
    )
  })
})
