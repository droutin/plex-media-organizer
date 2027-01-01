import { describe, expect, test } from 'bun:test'
import { audioResult, audioRunSubtitle, editedVideos, removesTracks } from './audioRun.ts'
import { audioEdit, audioRun, endAudioStep, send, startAudioStep } from './planFixtures.ts'
import { initialRunState, type RunState } from './runState.ts'

const FIRST = audioEdit(1, { mainId: null, removedIds: [3] })
const SECOND = audioEdit(2, { mainId: 2, removedIds: [] })
const THIRD = audioEdit(3, { mainId: 2, removedIds: [] })

const finished = (state: RunState, finishedVideos: number, remainingVideos = 0) =>
  send(state, {
    type: 'done',
    endedAt: '2027-01-01T13:32:00.000Z',
    logPath: 'D:\\logs\\a-audio.csv',
    summary: [],
    cancelled: remainingVideos > 0,
    finishedVideos,
    remainingVideos,
  })

describe('audioResult', () => {
  test('says what was written beside the videos that failed or were changed meanwhile', () => {
    let run = endAudioStep(audioRun([FIRST, SECOND, THIRD]), FIRST, 'Written')
    run = endAudioStep(run, SECOND, 'Conflict', 'Stopy sa zmenili.')
    run = endAudioStep(run, THIRD, 'Failed', 'Disk je plný.')
    expect(audioResult({ state: finished(run, 3), hasEndedUnseen: false })).toEqual({
      success: 'Stopa Nemčina, AAC 2.0 je zmazaná.',
      problems: [
        { file: 'The Bear (2022) E02.mkv', reason: 'Stopy sa zmenili.' },
        { file: 'The Bear (2022) E03.mkv', reason: 'Disk je plný.' },
      ],
      note: null,
    })
  })

  test('says how many videos a stopped run left', () => {
    let run = endAudioStep(audioRun([FIRST, SECOND, THIRD]), FIRST, 'Written')
    run = endAudioStep(endAudioStep(run, SECOND, 'Skipped', '', true), THIRD, 'Skipped', '', true)
    expect(audioResult({ state: finished(run, 1, 2), hasEndedUnseen: false })).toEqual({
      success: 'Stopa Nemčina, AAC 2.0 je zmazaná.',
      problems: [],
      note: 'Hotové je 1 video. Zvyšné 2 videá ostali bez zmeny a dajú sa zmeniť neskôr.',
    })
  })

  test('waits for the end of the run', () => {
    expect(audioResult({ state: endAudioStep(audioRun([FIRST]), FIRST, 'Written'), hasEndedUnseen: false })).toBeNull()
  })
})

test('a joined run knows its videos from the first event, a started one at once', () => {
  const nothing = initialRunState('apply')
  expect(editedVideos({ kind: 'start', edits: [FIRST], tab: 'shows' }, nothing)).toEqual([FIRST.video])
  expect(editedVideos({ kind: 'join', tab: 'shows' }, nothing)).toEqual([])
  expect(editedVideos({ kind: 'join', tab: 'shows' }, audioRun([FIRST]))).toEqual([FIRST.video])
})

test.each([
  ['a removed track', FIRST, 'The Bear, Nemčina, AAC 2.0'],
  ['a new main track', SECOND, 'The Bear, Čeština, AAC 2.0'],
  ['more tracks', audioEdit(1, { mainId: 2, removedIds: [1, 3] }), 'The Bear, 3 stopy'],
])('the subtitle of a run names the title and %s', (_case, edit, subtitle) => {
  const started = startAudioStep(audioRun([edit]), edit)
  expect(audioRunSubtitle(audioRun([edit]))).toBeNull()
  expect(audioRunSubtitle(started)).toBe(subtitle)
  expect(audioRunSubtitle(endAudioStep(started, edit, 'Written'))).toBe(subtitle)
})

test('only a run that deletes a track promises to keep the original until the check', () => {
  expect(removesTracks(startAudioStep(audioRun([SECOND]), SECOND))).toBe(false)
  expect(removesTracks(startAudioStep(audioRun([FIRST]), FIRST))).toBe(true)
})
