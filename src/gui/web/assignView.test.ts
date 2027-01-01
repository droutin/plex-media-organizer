import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanStatus } from '../../core/types.ts'
import type { AssignPreview, PlanRowView } from '../protocol.ts'
import {
  assignNotice,
  assignReducer,
  assignResult,
  assignRunView,
  initialAssign,
  keptFilesText,
  mediaOf,
  moveDecision,
  nextStepHint,
  numberFields,
  previewNote,
  titleRows,
  unmatchedReasonText,
  type AssignAction,
  type AssignResult,
  type AssignState,
} from './assignView.ts'
import { end, send } from './planFixtures.ts'
import { initialRunState } from './runState.ts'

const PULP_FICTION = { id: 680, title: 'Pulp Fiction', originalTitle: null, year: 1994 }
const SHERLOCK = { id: 19885, title: 'Sherlock', originalTitle: 'Sherlock', year: 2010 }
const SOURCE = 'D:\\Unmatched\\pulp_fiction_cz_final.mkv'
const DESTINATION = 'D:\\Filmy\\Pulp Fiction (1994)\\Pulp Fiction (1994).mkv'

const READY: Extract<AssignPreview, { kind: 'ready' }> = {
  kind: 'ready',
  previewId: 'p1',
  source: SOURCE,
  destination: DESTINATION,
  conflicts: [],
  companions: 0,
  episodeCount: null,
  episodeName: null,
}

function reduce(state: AssignState, ...actions: AssignAction[]): AssignState {
  return actions.reduce(assignReducer, state)
}

function answered(state: AssignState, preview: AssignPreview): AssignState {
  return reduce(state, { type: 'previewed', round: state.previewRound, preview })
}

function chosenMovie(): AssignState {
  const state = initialAssign('pulp fiction')
  return reduce(state, { type: 'titlesFound', round: state.searchRound, titles: [PULP_FICTION] }, { type: 'titleChosen', title: PULP_FICTION })
}

function chosenShow(): AssignState {
  const state = reduce(initialAssign('sherlock'), { type: 'kindChanged', kind: 'episode' })
  return reduce(state, { type: 'titlesFound', round: state.searchRound, titles: [SHERLOCK] }, { type: 'titleChosen', title: SHERLOCK })
}

function chosenEpisode(): AssignState {
  return reduce(chosenShow(), { type: 'episodeChanged', text: '3' })
}

describe('assignReducer', () => {
  test('searches a movie by the title guessed from the file name, and waits for a query without one', () => {
    expect(initialAssign('pulp fiction')).toMatchObject({ kind: 'movie', query: 'pulp fiction', season: '1', episode: '', search: { kind: 'searching' } })
    expect(initialAssign('').search.kind).toBe('idle')
  })

  test.each<[string, AssignState, AssignAction, AssignState['preview']['kind'], AssignState['search']['kind']]>([
    ['kind', chosenEpisode(), { type: 'kindChanged', kind: 'movie' }, 'none', 'searching'],
    ['query', chosenEpisode(), { type: 'queryChanged', query: 'sherlock h' }, 'none', 'searching'],
    ['query to an empty one', chosenEpisode(), { type: 'queryChanged', query: '  ' }, 'none', 'idle'],
    ['title', chosenEpisode(), { type: 'titleChosen', title: { ...SHERLOCK, id: 1 } }, 'loading', 'found'],
    ['season', chosenEpisode(), { type: 'seasonChanged', text: '2' }, 'loading', 'found'],
    ['season to an empty one', chosenEpisode(), { type: 'seasonChanged', text: '' }, 'none', 'found'],
    ['episode', chosenEpisode(), { type: 'episodeChanged', text: '4' }, 'loading', 'found'],
  ])('a change of the %s drops the preview', (_what, state, action, preview, search) => {
    const ready = answered(state, READY)
    expect(ready.preview.kind).toBe('answered')
    const changed = reduce(ready, action)
    expect([changed.preview.kind, changed.search.kind]).toEqual([preview, search])
    // the answer to the request made before the change
    expect(reduce(changed, { type: 'previewed', round: ready.previewRound, preview: READY })).toEqual(changed)
  })

  test('keeps the query when the kind changes', () => {
    expect(reduce(chosenMovie(), { type: 'kindChanged', kind: 'episode' })).toMatchObject({ query: 'pulp fiction', chosen: null })
  })

  test('drops the late answer and the late failure of an older search', () => {
    const first = initialAssign('pulp')
    const second = reduce(first, { type: 'queryChanged', query: 'pulp fiction' })
    expect(reduce(second, { type: 'titlesFound', round: first.searchRound, titles: [SHERLOCK] })).toEqual(second)
    expect(reduce(second, { type: 'searchFailed', round: first.searchRound, failure: { kind: 'failed', message: 'x' } })).toEqual(second)
  })

  test('does not choose a movie TMDb has no year for', () => {
    const state = initialAssign('pulp fiction')
    expect(reduce(state, { type: 'titleChosen', title: { ...PULP_FICTION, year: null } })).toEqual(state)
  })

  test('asks for the preview again after another run has ended', () => {
    const ready = answered(chosenMovie(), READY)
    const refreshed = reduce(ready, { type: 'refreshed' })
    expect(refreshed.preview.kind).toBe('loading')
    expect(refreshed.previewRound).toBeGreaterThan(ready.previewRound)
  })

  test.each(['off', 'failed', 'other'] as const)('searches again on a refresh only when the last search ended as %s', (kind) => {
    const state = initialAssign('pulp fiction')
    const failed = reduce(state, { type: 'searchFailed', round: state.searchRound, failure: { kind, message: 'Hľadanie zlyhalo' } })
    const refreshed = reduce(failed, { type: 'refreshed' })
    expect(refreshed.search.kind).toBe('searching')
    expect(refreshed.searchRound).toBeGreaterThan(failed.searchRound)
    expect(reduce(chosenMovie(), { type: 'refreshed' }).search.kind).toBe('found')
  })
})

describe('mediaOf', () => {
  test.each([
    ['1', '3', { season: 1, episode: 3 }],
    ['1', '', null],
    ['1', '0', null],
    ['0', '1', { season: 0, episode: 1 }],
    ['1', '1.5', null],
  ])('reads season %p and episode %p', (season, episode, numbers) => {
    const state = reduce(chosenShow(), { type: 'seasonChanged', text: season }, { type: 'episodeChanged', text: episode })
    expect(mediaOf(state)).toEqual(numbers === null ? null : { kind: 'episode', tmdbId: SHERLOCK.id, query: 'sherlock', ...numbers })
  })
})

describe('moveDecision', () => {
  const ready = answered(chosenMovie(), READY)
  test.each<[string, AssignState, ReturnType<typeof moveDecision>]>([
    ['a ready preview', ready, { kind: 'allowed', previewId: 'p1' }],
    ['no preview', chosenMovie(), { kind: 'blocked', reason: null }],
    ['a refused preview', answered(chosenMovie(), { kind: 'noYear' }), { kind: 'blocked', reason: null }],
    [
      'a taken target of the video',
      answered(chosenMovie(), { ...READY, conflicts: [DESTINATION] }),
      { kind: 'blocked', reason: 'Cieľový súbor už existuje. Nič sa neprepíše, preto sa video nedá presunúť.' },
    ],
    [
      'a taken target of subtitles',
      answered(chosenMovie(), { ...READY, conflicts: ['D:\\Filmy\\Pulp Fiction (1994)\\Pulp Fiction (1994).srt'] }),
      { kind: 'allowed', previewId: 'p1' },
    ],
  ])('%s', (_case, state, decision) => {
    expect(moveDecision(state)).toEqual(decision)
  })
})

describe('texts of the assign panel', () => {
  test.each<[AssignState, string | null]>([
    [initialAssign(''), 'Napíš názov filmu.'],
    [initialAssign('pulp fiction'), 'Hľadám na TMDb…'],
    [reduce(chosenMovie(), { type: 'queryChanged', query: 'x' }, { type: 'titlesFound', round: 2, titles: [] }), null],
    [reduce(initialAssign('x'), { type: 'titlesFound', round: 1, titles: [PULP_FICTION] }), 'Vyber správny film. Potom uvidíš, kam sa súbor presunie.'],
    [chosenShow(), 'Zadaj sériu a epizódu. Potom uvidíš, kam sa súbor presunie.'],
    [chosenEpisode(), 'Pripravujem náhľad…'],
    [answered(chosenMovie(), READY), null],
  ])('says what to do next', (state, hint) => {
    expect(nextStepHint(state)).toBe(hint)
  })

  test('offers a movie without a year only as a disabled row and names a show by its original title too', () => {
    const movies = reduce(initialAssign('x'), { type: 'titlesFound', round: 1, titles: [PULP_FICTION, { ...PULP_FICTION, id: 2, year: null }] })
    expect(titleRows(movies).map(({ text, isDisabled }) => [text, isDisabled])).toEqual([
      ['Film, 1994', false],
      ['Film, TMDb nemá rok', true],
    ])
    const shows = reduce(initialAssign('x'), { type: 'kindChanged', kind: 'episode' })
    const found = reduce(shows, {
      type: 'titlesFound',
      round: shows.searchRound,
      titles: [SHERLOCK, { id: 3, title: 'The Traitors', originalTitle: 'Zrádci', year: null }],
    })
    expect(titleRows(found).map(({ text, isDisabled }) => [text, isDisabled])).toEqual([
      ['Seriál, 2010', false],
      ['Seriál, pôvodný názov Zrádci', false],
    ])
  })

  test.each<[string, AssignState, ReturnType<typeof numberFields>]>([
    [
      'the episodes of the season and the name of the episode',
      answered(chosenEpisode(), { ...READY, episodeCount: 3, episodeName: 'The Great Game' }),
      { season: { text: '3 epizódy', isError: false }, episode: { text: 'The Great Game', isError: false } },
    ],
    ['a missing season', answered(chosenEpisode(), { kind: 'noSeason' }), { season: { text: 'Túto sériu TMDb nemá.', isError: true }, episode: null }],
    [
      'a missing episode',
      answered(chosenEpisode(), { kind: 'noEpisode', episodeCount: 13 }),
      { season: null, episode: { text: 'Táto epizóda v sérii nie je. Počet epizód podľa TMDb: 13.', isError: true } },
    ],
    [
      'a text that is no number',
      reduce(chosenShow(), { type: 'seasonChanged', text: 'x' }, { type: 'episodeChanged', text: '0' }),
      { season: { text: 'Zadaj celé číslo od 0.', isError: true }, episode: { text: 'Zadaj celé číslo od 1.', isError: true } },
    ],
    ['nothing before the user types', chosenShow(), { season: null, episode: null }],
  ])('the number fields say %s', (_what, state, fields) => {
    expect(numberFields(state)).toEqual(fields)
  })

  test('names the subtitles that stay because their target is taken', () => {
    expect(keptFilesText(READY)).toBeNull()
    expect(keptFilesText({ ...READY, conflicts: [DESTINATION, 'D:\\Filmy\\Pulp Fiction (1994)\\Pulp Fiction (1994).srt'] })).toBe(
      'V cieli už je Pulp Fiction (1994).srt. Súbor pri videu preto ostane na mieste.',
    )
  })

  test.each([
    [{ writeFileTags: true, writeNfo: true, downloadArtwork: true }, 0, 'Tagy, NFO a obrázky sa doplnia hneď. Presun sa dá vrátiť v Procesoch.'],
    [{ writeFileTags: false, writeNfo: true, downloadArtwork: false }, 1, 'S videom sa presunie aj 1 súbor. NFO sa doplní hneď. Presun sa dá vrátiť v Procesoch.'],
    [{ writeFileTags: false, writeNfo: false, downloadArtwork: false }, 2, 'S videom sa presunú aj 2 súbory. Presun sa dá vrátiť v Procesoch.'],
    [null, 0, 'Presun sa dá vrátiť v Procesoch.'],
  ])('promises only the metadata the settings write', (config, companions, note) => {
    expect(previewNote(config, companions)).toBe(note)
  })
})

describe('unmatchedReasonText', () => {
  const folders = { sourcePath: 'D:\\Not Sorted', contentType: 'Movies' as const }
  test.each<[Parameters<typeof unmatchedReasonText>[0], Parameters<typeof unmatchedReasonText>[1], string]>([
    ['noPattern', folders, 'V názve nie je rok ani číslo epizódy, preto sa video nedá bezpečne zaradiť.'],
    ['otherType', folders, 'Názov vyzerá ako epizóda, ale v nastaveniach je Typ obsahu Iba filmy.'],
    ['otherType', { ...folders, contentType: 'TV' }, 'Názov vyzerá ako film, ale v nastaveniach je Typ obsahu Iba seriály.'],
    ['otherType', null, 'Typ obsahu v nastaveniach takéto videá vynecháva.'],
    ['recognized', folders, 'Názov už rok alebo číslo epizódy má. Presuň súbor späť do D:\\Not Sorted a zaradí sa sám.'],
    ['recognized', null, 'Názov už rok alebo číslo epizódy má. Presuň súbor späť do zdrojového priečinka a zaradí sa sám.'],
  ])('%s', (reason, config, text) => {
    expect(unmatchedReasonText(reason, config)).toBe(text)
  })
})

describe('assignResult', () => {
  const item: PlanItem = {
    key: SOURCE,
    kind: 'video',
    name: 'Pulp Fiction (1994).mkv',
    title: 'Pulp Fiction (1994)',
    posterUrl: null,
    from: 'pulp_fiction_cz_final.mkv',
    folder: 'Pulp Fiction (1994)',
    status: 'Planned',
    reason: '',
    notes: [],
    steps: [{ action: 'Move', count: 1 }, { action: 'WriteTags', count: 1 }],
    episode: null,
  }
  const started = send(initialRunState('apply'), { type: 'started', startedAt: '2026-12-31T13:00:00.000Z', items: [item], excludedKeys: [] })
  const rowEvent = (action: PlanRowView['action'], status: PlanStatus, reason: string, isLeftOut = false) => ({
    type: 'row' as const,
    index: 0,
    total: 2,
    itemKey: SOURCE,
    isLeftOut,
    row: { action, mediaType: 'Movie' as const, source: SOURCE, destination: DESTINATION, status, confidence: 'High' as const, reason },
  })
  const seen = (state: typeof started) => ({ state, hasEndedUnseen: false })

  test('is not there while the run goes on', () => {
    expect(assignResult(seen(started))).toBeNull()
  })

  test('is filed only once the video has moved, with the steps that failed after it', () => {
    const run = end(send(started, rowEvent('Move', 'Moved', ''), rowEvent('WriteTags', 'Failed', 'Súbor používa iný program.')))
    expect(assignResult(seen(run))).toEqual({
      kind: 'moved',
      name: 'Pulp Fiction (1994)',
      source: SOURCE,
      destination: DESTINATION,
      problems: ['Tagy: Súbor používa iný program.'],
    })
  })

  test.each<[string, ReturnType<typeof rowEvent>, string]>([
    ['a failed move', rowEvent('Move', 'Failed', 'Disk je plný.'), 'Disk je plný.'],
    ['a target taken meanwhile', rowEvent('Move', 'Conflict', 'Cieľ už existuje.'), 'Cieľ už existuje.'],
    ['a run stopped before the move', rowEvent('Move', 'Skipped', '', true), 'Beh sa zastavil skôr, ako sa video presunulo.'],
  ])('says why the video stayed after %s', (_case, event, reason) => {
    expect(assignResult(seen(end(send(started, event), true)))).toEqual({ kind: 'stayed', name: 'Pulp Fiction (1994)', source: SOURCE, reason })
  })

  test('does not guess the result of a run that ended before it was joined', () => {
    expect(assignResult({ state: initialRunState('apply'), hasEndedUnseen: true })).toEqual({ kind: 'unseen' })
  })
})

describe('the run of one video while another is open', () => {
  const OTHER = 'D:\\Unmatched\\other.mkv'
  const moved: AssignResult = { kind: 'moved', name: 'Pulp Fiction (1994)', source: SOURCE, destination: DESTINATION, problems: [] }

  test.each<[string, string | null, AssignResult | null, ReturnType<typeof assignRunView>]>([
    ['leaves the panel alone while it goes on', OTHER, null, 'hidden'],
    ['tells its result in a notice', OTHER, moved, 'notice'],
    ['shows the result once its video is opened', SOURCE, moved, 'panel'],
    ['shows the result once no video is open', null, moved, 'panel'],
  ])('%s', (_case, openedId, result, view) => {
    expect(assignRunView(SOURCE, openedId, result)).toBe(view)
  })

  test.each<[string, AssignResult, ReturnType<typeof assignNotice>]>([
    ['moved', moved, { tone: 'success', text: 'Pulp Fiction (1994) je vo Filmoch.' }],
    ['moved with a failed step', { ...moved, problems: ['Tagy: x'] }, { tone: 'warning', text: 'Pulp Fiction (1994) je vo Filmoch. Niektoré kroky sa nepodarili.' }],
    ['stayed', { kind: 'stayed', name: 'Pulp Fiction (1994)', source: SOURCE, reason: 'x' }, { tone: 'danger', text: 'Video sa nepresunulo: Pulp Fiction (1994).' }],
    ['unseen', { kind: 'unseen' }, { tone: 'info', text: 'Beh medzitým skončil: pulp_fiction_cz_final.mkv.' }],
  ])('the notice names the video and how it ended: %s', (_case, result, notice) => {
    expect(assignNotice(result, 'movies', SOURCE)).toEqual(notice)
  })
})
