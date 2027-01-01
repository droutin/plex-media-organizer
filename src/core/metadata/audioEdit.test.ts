import { describe, expect, test } from 'bun:test'
import { copyProblem } from './audioEdit.ts'
import { audioTracksOf, type MediaInfo, type MediaTrack } from './mkvToolNix.ts'

const SECOND_NS = 1_000_000_000

function track(id: number, type: string, language: string): MediaTrack {
  return { id, number: id + 1, type, language, codec: 'x', channels: null, name: '', isDefault: id === 1, isCommentary: false, isDescribed: false, isEnabled: true }
}

const picture = track(0, 'video', 'und')
const czech = track(1, 'audio', 'cze')
const german = track(2, 'audio', 'ger')
const subtitles = track(3, 'subtitles', 'slo')

function media(overrides: Partial<MediaInfo>): MediaInfo {
  return {
    isRecognized: true,
    attachments: [{ id: 1, file_name: 'cover.jpg' }],
    tracks: [picture, czech, german, subtitles],
    legacyLanguages: [],
    chapterEntries: 2,
    durationNs: 60 * SECOND_NS,
    segmentUid: 'aa',
    previousSegmentUid: 'bb',
    nextSegmentUid: null,
    ...overrides,
  }
}

const COPY_TRACKS = [picture, czech, { ...subtitles, id: 2, number: 3 }]

describe('copyProblem', () => {
  const problemOf = (copy: Partial<MediaInfo>, source: Partial<MediaInfo> = {}) =>
    copyProblem(media(source), audioTracksOf(media({ tracks: [czech] })), media({ tracks: COPY_TRACKS, ...copy }))

  test('accepts a copy that lacks only the removed track and up to 5 s', () => {
    expect(problemOf({ durationNs: 55 * SECOND_NS })).toBeNull()
  })

  test('accepts a language written as a newer code of the same language', () => {
    expect(problemOf({ tracks: [picture, { ...czech, language: 'cs' }, { ...subtitles, language: 'sk' }] })).toBeNull()
  })

  test('accepts a new identifier for a video that had none', () => {
    expect(problemOf({ segmentUid: 'cc' }, { segmentUid: null })).toBeNull()
  })

  test.each<[string, Partial<MediaInfo>, Partial<MediaInfo>]>([
    ['still has the removed track', { tracks: [picture, czech, german, subtitles] }, {}],
    ['kept the wrong audio track', { tracks: [picture, { ...german, isDefault: true }, subtitles] }, {}],
    ['has another main track', { tracks: [picture, { ...czech, isDefault: false }, subtitles] }, {}],
    ['lost the subtitles', { tracks: [picture, czech] }, {}],
    ['has another language', { tracks: [picture, { ...czech, language: 'pl' }, subtitles] }, {}],
    ['has another identifier', { segmentUid: 'cc' }, {}],
    ['lost the link to the previous video', { previousSegmentUid: null }, {}],
    ['lost the link to the next video', {}, { nextSegmentUid: 'dd' }],
    ['lost an attachment', { attachments: [] }, {}],
    ['lost a chapter', { chapterEntries: 1 }, {}],
    ['is more than 5 s shorter', { durationNs: 55 * SECOND_NS - 1 }, {}],
    ['does not say how long it is', { durationNs: null }, {}],
    ['comes from a video that does not say how long it is', {}, { durationNs: null }],
  ])('rejects a copy that %s', (_case, copy, source) => {
    expect(problemOf(copy, source)).not.toBeNull()
  })
})
