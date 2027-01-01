import { describe, expect, test } from 'bun:test'
import { buildAudioPlan } from './audioPlan.ts'
import type { AudioTrack } from './audioTracks.ts'
import { buildPlanItems } from './planItems.ts'

const track = (id: number, language: string): AudioTrack => ({
  id, number: id + 1, language, codec: 'DTS', channels: 6, name: '', isDefault: id === 1, isCommentary: false, isDescribed: false, isEnabled: true,
})
const VIDEO = 'C:\\TV\\Show (2020)\\Season 01\\Show (2020) - S01E02 - Pilot.mkv'
const TRACKS = [track(1, 'cze'), track(2, 'ger'), track(3, 'eng')]
const EPISODE = { show: 'Show (2020)', season: 1, episode: 2, episodeEnd: null }
const run = { runId: 'r1', timestamp: 't1' }

describe('buildAudioPlan', () => {
  test('plans one item per video with the change of its tracks as the only step', () => {
    const rows = buildAudioPlan([{ edit: { video: VIDEO, tracks: TRACKS, mainId: 2, removedIds: [] }, episode: EPISODE }], run)

    expect(buildPlanItems(rows, [])).toMatchObject([
      { key: VIDEO, kind: 'video', title: 'Pilot', status: 'Planned', episode: EPISODE, steps: [{ action: 'EditAudio', count: 1 }] },
    ])
  })

  test.each([
    ['a removal', null, [2, 3], 'Zmazať: Nemčina, DTS 5.1; Angličtina, DTS 5.1.'],
    ['a new main track', 2, [], 'Hlavná: Nemčina, DTS 5.1.'],
    ['both', 3, [1], 'Zmazať: Čeština, DTS 5.1. Hlavná: Angličtina, DTS 5.1.'],
  ])('names every changed track in the reason of %s', (_case, mainId, removedIds, reason) => {
    const rows = buildAudioPlan([{ edit: { video: VIDEO, tracks: TRACKS, mainId, removedIds }, episode: null }], run)

    expect(rows.map((row) => [row.action, row.mediaType, row.reason])).toEqual([['None', 'Movie', ''], ['EditAudio', 'Movie', reason]])
  })
})
