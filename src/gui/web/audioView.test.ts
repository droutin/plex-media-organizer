import { describe, expect, test } from 'bun:test'
import type { AudioEdit, AudioTrack } from '../../core/audioTracks.ts'
import {
  audioCards,
  audioEdits,
  audioNotice,
  audioReadings,
  audioSuccess,
  chooseMain,
  readingsNotice,
  EMPTY_DRAFT,
  removalConfirm,
  toggleRemoved,
  undoMain,
  type AudioDraft,
  type ReadyAudio,
  type VideoAudio,
} from './audioView.ts'
import type { TagReading } from './tagQueue.ts'

const track = (language: string, values: Partial<AudioTrack> = {}): AudioTrack => ({
  id: 1,
  number: 1,
  language,
  codec: 'AAC',
  channels: 2,
  name: '',
  isDefault: false,
  isCommentary: false,
  isDescribed: false,
  isEnabled: true,
  ...values,
})

/** Tracks get ids from 1 in their order, so the first one is the main one unless a track says otherwise. */
const video = (name: string, tracks: AudioTrack[], isEditable = true): VideoAudio[number] => ({
  video: name,
  isEditable,
  tracks: tracks.map((entry, index) => ({ ...entry, id: index + 1, number: index + 1 })),
})

const times = (count: number, name: string, tracks: AudioTrack[], isEditable = true): VideoAudio =>
  Array.from({ length: count }, (_, index) => video(`${name}${index}`, tracks, isEditable))

const ready = (videos: VideoAudio, unreadable = 0): ReadyAudio => ({ kind: 'ready', videos, unreadable })

const card = (videos: VideoAudio, draft: AudioDraft, name: string) => {
  const found = audioCards(videos, draft).find((entry) => entry.name === name)
  if (found === undefined) throw new Error(`no card ${name}`)
  return found
}

const choose = (videos: VideoAudio, draft: AudioDraft, name: string) => chooseMain(videos, draft, card(videos, draft, name).key)
const remove = (videos: VideoAudio, draft: AudioDraft, name: string) => toggleRemoved(videos, draft, card(videos, draft, name).key)
const changes = (edits: AudioEdit[]) => edits.map(({ video: path, mainId, removedIds }) => ({ path, mainId, removedIds }))

const EN = track('eng')
const CS = track('cze')
const DE = track('ger', { codec: 'DTS', channels: 6 })
const MOVIE = [video('movie', [EN, CS, DE])]

const read = (container: 'MKV' | 'MP4', audio: AudioTrack[] | 'toolMissing' | null): TagReading => ({
  kind: 'ok',
  container,
  fields: [],
  other: [],
  hasCover: false,
  audio,
})

describe('audioReadings', () => {
  test.each<[string, TagReading[], ReturnType<typeof audioReadings>]>([
    ['reading', [read('MKV', [EN]), { kind: 'reading' }], { kind: 'reading', done: 1, total: 2 }],
    ['busy', [{ kind: 'reading' }, { kind: 'busy' }], { kind: 'busy' }],
    ['toolMissing', [read('MP4', null), { kind: 'toolMissing' }], { kind: 'toolMissing' }],
    ['toolMissing for an MP4', [read('MP4', 'toolMissing')], { kind: 'toolMissing' }],
  ])('waits or gives up as a whole: %s', (_name, readings, expected) => {
    expect(audioReadings(['a', 'b'], readings)).toEqual(expected)
  })

  test('tell how many videos were read', () => {
    expect(readingsNotice({ kind: 'reading', done: 1, total: 4 })?.text).toBe('Čítam stopy, 1 zo 4 videí.')
  })

  test('keeps the videos with known tracks and counts the others', () => {
    const readings: TagReading[] = [{ kind: 'failed', reason: 'x' }, read('MKV', [EN]), read('MP4', [CS]), read('MKV', null), { kind: 'unsupported' }]
    expect(audioReadings(['a', 'b', 'c', 'd', 'e'], readings)).toEqual({
      kind: 'ready',
      videos: [
        { video: 'b', isEditable: true, tracks: [EN] },
        { video: 'c', isEditable: false, tracks: [CS] },
      ],
      unreadable: 3,
    })
  })
})

describe('cards', () => {
  test('describe a track and the change that waits for it', () => {
    const videos = [video('movie', [EN, track('cze', { name: 'Kino', isCommentary: true }), DE])]
    const draft = remove(videos, choose(videos, EMPTY_DRAFT, 'Čeština'), 'Nemčina')
    expect(audioCards(videos, draft)).toMatchObject([
      { name: 'Angličtina', detail: 'AAC 2.0', role: 'none', pending: null, statusText: '', canBeMain: true, canBeRemoved: true },
      { name: 'Čeština', detail: 'AAC 2.0, Kino, komentár', pending: 'willBeMain', statusText: 'Bude hlavná', canBeMain: false, canBeRemoved: false },
      { name: 'Nemčina', detail: 'DTS 5.1', pending: 'willBeRemoved', statusText: 'Zmaže sa', canBeMain: false, canBeRemoved: false },
    ])
    expect(audioCards(videos, draft).map((entry) => entry.key)).toEqual(audioCards(videos, EMPTY_DRAFT).map((entry) => entry.key))
  })

  test('say in how many videos the track is and where it is the main one', () => {
    const videos = [...times(5, 'cs', [CS, EN]), ...times(1, 'en', [EN, DE])]
    expect(audioCards(videos, EMPTY_DRAFT)).toMatchObject([
      { name: 'Čeština', detail: 'AAC 2.0, v 5 zo 6 videí', role: 'main', statusText: 'Hlavná', canBeMain: false, canBeRemoved: false },
      { name: 'Angličtina', detail: 'AAC 2.0, v 6 zo 6 videí', role: 'partly', statusText: 'Hlavná v 1 zo 6 videí', canBeMain: true, canBeRemoved: false },
      { name: 'Nemčina', detail: 'DTS 5.1, v 1 zo 6 videí', role: 'none', statusText: '', canBeMain: true, canBeRemoved: true },
    ])
    expect(card(videos, remove(videos, EMPTY_DRAFT, 'Nemčina'), 'Nemčina').detail).toBe('DTS 5.1, z 1 videa')
  })

  test('tell equal tracks of a single video apart', () => {
    const videos = [video('movie', [CS, EN, EN])]
    const [, , second] = audioCards(videos, EMPTY_DRAFT)
    expect(second).toMatchObject({ detail: 'AAC 2.0, stopa 3', canBeRemoved: true })
    expect(changes(audioEdits(videos, toggleRemoved(videos, EMPTY_DRAFT, second?.key ?? '')))).toEqual([{ path: 'movie', mainId: null, removedIds: [3] }])
  })
})

describe('changes', () => {
  test('equal unnamed tracks in swapped order in two episodes are never removed together', () => {
    // only their order would tell the dub from the commentary nobody marked
    const videos = [video('e1', [CS, EN, EN]), video('e2', [CS, EN, EN])]
    const { key, ...english } = card(videos, EMPTY_DRAFT, 'Angličtina')
    expect(english).toMatchObject({ canBeMain: false, canBeRemoved: false, blockedReason: 'Vo videu sú dve rovnaké stopy, uprav ich pri jednom videu.' })
    expect(audioEdits(videos, { main: null, removed: new Set([key]) })).toEqual([])
    expect(audioEdits(videos, { main: key, removed: new Set() })).toEqual([])
  })

  test('a removal is dropped when its track becomes the main one', () => {
    const removed = remove(MOVIE, EMPTY_DRAFT, 'Čeština')
    expect(changes(audioEdits(MOVIE, choose(MOVIE, removed, 'Čeština')))).toEqual([{ path: 'movie', mainId: 2, removedIds: [] }])
  })

  test('taking the main track back drops the removal of the present one and keeps the others', () => {
    const chosen = choose(MOVIE, EMPTY_DRAFT, 'Čeština')
    const draft = remove(MOVIE, remove(MOVIE, chosen, 'Angličtina'), 'Nemčina')
    expect(changes(audioEdits(MOVIE, draft))).toEqual([{ path: 'movie', mainId: 2, removedIds: [1, 3] }])
    expect(changes(audioEdits(MOVIE, undoMain(MOVIE, draft)))).toEqual([{ path: 'movie', mainId: null, removedIds: [3] }])
  })

  test('choosing the present main track again leaves nothing to save', () => {
    expect(choose(MOVIE, choose(MOVIE, EMPTY_DRAFT, 'Čeština'), 'Angličtina')).toEqual(EMPTY_DRAFT)
  })

  test('episodes without the track get no edit and keep their main track', () => {
    const videos = [video('e1', [EN, CS]), video('e2', [EN]), video('e3', [CS, EN])]
    const draft = choose(videos, EMPTY_DRAFT, 'Čeština')
    expect(changes(audioEdits(videos, draft))).toEqual([{ path: 'e1', mainId: 2, removedIds: [] }])
    expect(card(videos, draft, 'Angličtina')).toMatchObject({ role: 'partly', statusText: 'Hlavná v 1 z 3 videí', canBeRemoved: false })
  })

  test('nothing can be changed when all videos are MP4', () => {
    const videos = [video('movie', [EN, CS], false)]
    const cards = audioCards(videos, EMPTY_DRAFT)
    expect(cards).toMatchObject([
      { statusText: 'Hlavná', canBeMain: false, canBeRemoved: false, blockedReason: null },
      { statusText: '', canBeMain: false, canBeRemoved: false, blockedReason: null },
    ])
    expect(choose(videos, EMPTY_DRAFT, 'Čeština')).toEqual(EMPTY_DRAFT)
    expect(audioNotice(ready(videos), EMPTY_DRAFT)).toEqual({ tone: 'info', text: 'Stopy v MP4 sa dajú iba pozrieť. Meniť sa dajú v MKV.' })
  })

  test('an MP4 whose main track it is does not keep a track in the other videos', () => {
    const videos = [video('a.mkv', [EN, DE]), video('b.mp4', [DE, EN], false)]
    expect(changes(audioEdits(videos, remove(videos, EMPTY_DRAFT, 'Nemčina')))).toEqual([{ path: 'a.mkv', mainId: null, removedIds: [2] }])
  })

  test('an MP4 among other videos is left out of the edits', () => {
    const videos = [video('a.mkv', [EN, CS, DE]), video('b.mp4', [EN, CS, DE], false)]
    const draft = remove(videos, choose(videos, EMPTY_DRAFT, 'Čeština'), 'Nemčina')
    expect(changes(audioEdits(videos, draft))).toEqual([{ path: 'a.mkv', mainId: 2, removedIds: [3] }])
    expect(card(videos, draft, 'Nemčina').detail).toBe('DTS 5.1, z 1 videa')
  })
})

describe('texts', () => {
  test.each([
    [1, 'Zmazaná stopa sa nedá vrátiť. Prepíše sa 1 video. 1 video sa nedá meniť.'],
    [2, 'Zmazaná stopa sa nedá vrátiť. Prepíšu sa 2 videá. 2 videá sa nedajú meniť.'],
    [5, 'Zmazaná stopa sa nedá vrátiť. Prepíše sa 5 videí. 5 videí sa nedá meniť.'],
  ])('the notice counts rewritten and fixed videos: %p', (count, text) => {
    const videos = [...times(count, 'de', [EN, DE]), video('mp4', [EN], false)]
    expect(audioNotice(ready(videos, count - 1), remove(videos, EMPTY_DRAFT, 'Nemčina'))).toEqual({ tone: 'warning', text })
  })

  test.each<[string, ReadyAudio, (videos: VideoAudio) => AudioDraft, ReturnType<typeof audioNotice>]>([
    ['no change', ready(MOVIE), () => EMPTY_DRAFT, null],
    ['no change, a video not read', ready(MOVIE, 1), () => EMPTY_DRAFT, { tone: 'info', text: '1 video sa nedá meniť.' }],
    ['main track', ready(MOVIE), (videos) => choose(videos, EMPTY_DRAFT, 'Čeština'), { tone: 'info', text: 'Zmena je rýchla. Video sa neprepisuje.' }],
    ['main track of a show', ready(times(2, 'e', [EN, CS])), (videos) => choose(videos, EMPTY_DRAFT, 'Čeština'), { tone: 'info', text: 'Zmena je rýchla. Videá sa neprepisujú.' }],
    ['removal', ready(MOVIE), (videos) => remove(videos, EMPTY_DRAFT, 'Nemčina'), { tone: 'warning', text: 'Zmazaná stopa sa nedá vrátiť. Video sa prepíše celé.' }],
    ['no audio', ready([video('silent', [])]), () => EMPTY_DRAFT, { tone: 'info', text: 'Video nemá zvukovú stopu.' }],
    ['nothing read', ready([], 1), () => EMPTY_DRAFT, { tone: 'warning', text: 'Zvukové stopy sa nedajú prečítať.' }],
  ])('the notice says what saving costs: %s', (_name, audio, draft, expected) => {
    expect(audioNotice(audio, draft(audio.videos))).toEqual(expected)
  })

  const BLADE_RUNNER = [video('D:\\Filmy\\Blade Runner 2049 (2017) - 2160p.mkv', [EN, CS, DE])]

  test('the question names the file and the track of a single video', () => {
    expect(removalConfirm(ready(BLADE_RUNNER), remove(BLADE_RUNNER, EMPTY_DRAFT, 'Nemčina'), 'Blade Runner 2049')).toEqual({
      title: 'Zmazať stopu Nemčina?',
      text: 'Zo súboru Blade Runner 2049 (2017) - 2160p.mkv sa zmaže stopa Nemčina, DTS 5.1. Ostatné stopy, titulky a tagy ostanú.',
      note: 'Zmazanie sa nedá vrátiť.',
      confirmLabel: 'Zmazať stopu',
    })
    expect(removalConfirm(ready(MOVIE), choose(MOVIE, EMPTY_DRAFT, 'Čeština'), 'Blade Runner 2049')).toBeNull()
  })

  test.each([
    [1, 'z 1 videa', 'prepíše sa 1 video', 'V 1 videu táto stopa nie je, to sa neprepíše.'],
    [2, 'z 2 videí', 'prepíšu sa 2 videá', 'V 2 videách táto stopa nie je, tie sa neprepíšu.'],
    [4, 'zo 4 videí', 'prepíšu sa 4 videá', 'V 4 videách táto stopa nie je, tie sa neprepíšu.'],
    [5, 'z 5 videí', 'prepíše sa 5 videí', 'V 5 videách táto stopa nie je, tie sa neprepíšu.'],
  ])('the question counts the episodes with and without the track: %p', (count, from, rewritten, untouched) => {
    const videos = [...times(count, 'de', [EN, DE]), ...times(count, 'en', [EN])]
    expect(removalConfirm(ready(videos), remove(videos, EMPTY_DRAFT, 'Nemčina'), 'The Bear')).toEqual({
      title: `Zmazať stopu Nemčina ${from}?`,
      text: `The Bear: ${rewritten} bez stopy Nemčina, DTS 5.1. ${untouched}`,
      note: 'Zmazanie sa nedá vrátiť. Beh sa dá zastaviť v Procesoch, hotové videá ostanú bez stopy.',
      confirmLabel: `Zmazať ${from}`,
    })
  })

  test('the question names every one of more tracks', () => {
    const draft = remove(MOVIE, remove(MOVIE, EMPTY_DRAFT, 'Čeština'), 'Nemčina')
    expect(removalConfirm(ready(MOVIE), draft, 'Dune')).toMatchObject({
      title: 'Zmazať 2 stopy?',
      text: 'Zo súboru movie sa zmažú stopy: Čeština, AAC 2.0; Nemčina, DTS 5.1. Ostatné stopy, titulky a tagy ostanú.',
      confirmLabel: 'Zmazať 2 stopy',
    })
  })

  test.each<[string, VideoAudio, string]>([
    ['a movie', BLADE_RUNNER, 'sa zmaže stopa Nemčina, DTS 5.1. Hlavná bude čeština, AAC 2.0. Ostatné stopy, titulky a tagy ostanú.'],
    ['a show', times(2, 'e', [EN, CS, DE]), 'The Bear: prepíšu sa 2 videá bez stopy Nemčina, DTS 5.1. Hlavná bude čeština, AAC 2.0.'],
    ['a show where one episode has no Czech', [...times(2, 'e', [EN, CS, DE]), video('f.mkv', [EN, DE])], 'bez stopy Nemčina, DTS 5.1. Hlavná bude čeština, AAC 2.0, v 2 videách.'],
  ])('the question names the new main track of %s', (_case, videos, text) => {
    const draft = remove(videos, choose(videos, EMPTY_DRAFT, 'Čeština'), 'Nemčina')
    expect(removalConfirm(ready(videos), draft, 'The Bear')?.text).toEndWith(text)
  })

  const edit = (mainId: number | null, removedIds: number[]): AudioEdit => ({
    ...video('v', [EN, CS, DE, track('fre'), track('spa'), track('ita')]),
    mainId,
    removedIds,
  })
  test.each<[string, AudioEdit[]]>([
    ['Hlavná stopa je čeština.', [edit(2, [])]],
    ['Hlavná stopa je čeština v 2 videách.', [edit(2, []), edit(2, [])]],
    ['Stopa Nemčina, DTS 5.1 je zmazaná.', [edit(null, [3])]],
    ['Stopa Nemčina, DTS 5.1 je zmazaná zo 4 videí.', Array.from({ length: 4 }, () => edit(null, [3]))],
    ['2 stopy sú zmazané.', [edit(null, [3, 4])]],
    ['Hlavná stopa je čeština. 5 stôp je zmazaných.', [edit(2, [1, 3, 4, 5, 6])]],
    ['Hlavná stopa je čeština v 1 videu. Stopa Nemčina, DTS 5.1 je zmazaná z 2 videí.', [edit(2, [3]), edit(null, [3])]],
  ])('the success says: %s', (text, edits) => {
    expect(audioSuccess(edits)).toBe(text)
  })
})
