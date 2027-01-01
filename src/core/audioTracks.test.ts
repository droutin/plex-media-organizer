import { describe, expect, test } from 'bun:test'
import { audioEditProblem, canonicalLanguage, languageName, mainTrackOf, trackKey, trackLabel, type AudioEditProblem, type AudioTrack } from './audioTracks.ts'

function track(id: number, overrides: Partial<AudioTrack> = {}): AudioTrack {
  return {
    id, number: id + 1, language: 'en', codec: 'AC-3', channels: 6, name: '',
    isDefault: false, isEnabled: true, isCommentary: false, isDescribed: false,
    ...overrides,
  }
}

test('the main track is the first default one, else the first', () => {
  expect(mainTrackOf([track(1), track(2, { isDefault: true }), track(3, { isDefault: true })])?.id).toBe(2)
  expect(mainTrackOf([track(1), track(2)])?.id).toBe(1)
  expect(mainTrackOf([])).toBeNull()
})

test('a disabled track is the main one only when every track is disabled', () => {
  const off = { isEnabled: false }
  expect(mainTrackOf([track(1, { ...off, isDefault: true }), track(2), track(3, { isDefault: true })])?.id).toBe(3)
  expect(mainTrackOf([track(1, { ...off, isDefault: true }), track(2)])?.id).toBe(2)
  expect(mainTrackOf([track(1, off), track(2, { ...off, isDefault: true })])?.id).toBe(1)
})

describe('audioEditProblem', () => {
  const tracks = [track(1, { isDefault: true }), track(2)]

  test.each<[string, number | null, number[], AudioEditProblem | null]>([
    ['a new main track', 2, [], null],
    ['removing another track', null, [2], null],
    ['removing the old main track with a new one chosen', 2, [1], null],
    ['removing the main track', null, [1], 'removesMainTrack'],
    ['removing the new main track', 2, [2], 'removesMainTrack'],
    ['removing every track', 2, [1, 2], 'removesMainTrack'],
    ['a track that is not there', null, [9], 'unknownTrack'],
    ['the same track twice', null, [2, 2], 'unknownTrack'],
    ['the main track there already is', 1, [], 'nothingToDo'],
  ])('answers for %s', (_case, mainId, removedIds, problem) => {
    expect(audioEditProblem({ tracks, mainId, removedIds })).toBe(problem)
  })
})

test.each([
  ['cs', 'Čeština'],
  ['ger', 'Nemčina'],
  ['und', 'Neznámy jazyk'],
  ['', 'Neznámy jazyk'],
  ['not a code', 'not a code'],
])('names the language %p', (code, name) => {
  expect(languageName(code)).toBe(name)
})

test.each([
  ['cze', 'cs'], ['ces', 'cs'], ['cs', 'cs'], ['ger', 'de'], ['slo', 'sk'], ['fre', 'fr'], ['dut', 'nl'], ['rum', 'ro'],
  ['eng', 'en'], ['pt-br', 'pt-BR'], ['constructor', 'constructor'], ['', ''],
])('writes the language %p as %p', (code, canonical) => {
  expect(canonicalLanguage(code)).toBe(canonical)
})

test('one key stands for every spelling of a language, but not for a disabled track', () => {
  expect(trackKey(track(1, { language: 'cze' }))).toBe(trackKey(track(1, { language: 'cs' })))
  expect(trackKey(track(1, { isEnabled: false }))).not.toBe(trackKey(track(1)))
})

test('a label tells a commentary from the dub', () => {
  expect(trackLabel(track(1, { language: 'de', codec: 'DTS', name: 'Kino' }))).toBe('Nemčina, DTS 5.1, Kino')
  expect(trackLabel(track(1, { channels: 2, isCommentary: true }))).toBe('Angličtina, AC-3 2.0, komentár')
  expect(trackLabel(track(1, { isEnabled: false }))).toBe('Angličtina, AC-3 5.1, vypnutá')
})
