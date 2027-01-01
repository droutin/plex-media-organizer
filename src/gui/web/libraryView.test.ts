import { describe, expect, test } from 'bun:test'
import type { ImageState, MovieNode, NfoState, ShowNode } from '../../core/library/libraryTypes.ts'
import { keepSelection, libraryFilters, libraryTable, moviesView, showsView, type LibraryTableInput } from './libraryView.ts'
import { seasonId } from './tree.ts'

const own: NfoState = { kind: 'read', own: true, title: 'T', year: 2022, plot: 'Plot', ids: {} }
const missing: NfoState = { kind: 'missing' }
const image = (fileName: string, present = true): ImageState => ({ fileName, path: `C:\\lib\\${fileName}`, present })

const episode = (number: number, label: string, nfo: NfoState = own, hasThumb = true) => ({
  kind: 'episode' as const,
  id: `e${number}`,
  videoPath: `C:\\lib\\S01E0${number}.mkv`,
  season: 1,
  episode: number,
  episodeEnd: null,
  label,
  nfo,
  nfoPath: `C:\\lib\\S01E0${number}.nfo`,
  thumb: image(`S01E0${number}.jpg`, hasThumb),
})

const show = (id: string, name: string, episodes: ReturnType<typeof episode>[], nfo: NfoState = own): ShowNode => ({
  kind: 'show',
  id,
  directory: `C:\\lib\\${name}`,
  name,
  year: 2022,
  nfo,
  nfoPath: `C:\\lib\\${name}\\tvshow.nfo`,
  images: [image('poster.jpg')],
  seasons: [{ kind: 'season', id: `${id}-1`, season: 1, poster: image('season01-poster.jpg'), plexPoster: null, episodes }],
})

const SHOWS = [
  show('bear', 'The Bear', [episode(1, 'System'), episode(2, 'Hands', missing, false)]),
  show('dark', 'Dark', [episode(3, 'Secrets')], missing),
  show('fargo', 'Fargo', [episode(4, 'Crocodile')]),
]
const VIEW = showsView(SHOWS)
const path = (number: number) => `C:\\lib\\S01E0${number}.mkv`

const table = (input: Partial<LibraryTableInput> = {}) =>
  libraryTable(VIEW, { query: '', filter: 'all', expanded: new Set(), ...input })

describe('libraryTable', () => {
  test.each([
    ['an episode title', { query: 'hands' }, ['bear', seasonId('bear', 1), path(2)], '1 z 2 videí'],
    ['a file name', { query: 's01e04' }, ['fargo', seasonId('fargo', 1), path(4)], '1 video'],
    ['something missing', { filter: 'missing' as const }, ['bear', seasonId('bear', 1), path(2), 'dark'], '1 z 2 videí'],
  ])('%s keeps only the branches it finds, open', (_case, input, ids, videosText) => {
    const rows = table(input)
    expect(rows.map((row) => row.id)).toEqual(ids)
    expect(rows.map((row) => row.isExpandable)).not.toContain(true)
    expect(rows[0]?.videosText).toBe(videosText)
  })

  test('a show kept for its own missing nfo still selects its videos', () => {
    expect(table({ filter: 'missing' }).find((row) => row.id === 'dark')?.leafKeys).toEqual([path(3)])
  })

  test('counts the titles each filter keeps', () => {
    expect(libraryFilters(VIEW).map((filter) => `${filter.label} ${filter.count}`)).toEqual(['Všetky 3', 'Niečo chýba 2'])
  })

  test('a movie with two videos opens into them', () => {
    const movie: MovieNode = {
      kind: 'movie',
      id: 'Alien',
      directory: 'C:\\m',
      name: 'Alien',
      year: 1979,
      videos: ['a', 'b'].map((name) => ({ path: `C:\\m\\${name}.mkv`, nfo: missing, nfoPath: `C:\\m\\${name}.nfo` })),
      extras: [],
      images: [image('poster.jpg')],
    }
    const view = moviesView([movie])
    expect(view.infos.get('C:\\m\\b.mkv')).toMatchObject({ title: 'Alien', subtitle: 'b.mkv' })
    expect(view.infos.get('Alien')?.missing.map((entry) => entry.fileName)).toEqual(['a.nfo', 'b.nfo'])
    const rows = libraryTable(view, { query: '', filter: 'all', expanded: new Set(['Alien']) })
    expect(rows.map((row) => [row.label, row.videosText, row.imagesText])).toEqual([
      ['Alien (1979)', '2 videá', '1/1'],
      ['a.mkv', '', ''],
      ['b.mkv', '', ''],
    ])
  })
})

describe('what is missing', () => {
  const movie: MovieNode = {
    kind: 'movie',
    id: 'Annihilation',
    directory: 'C:\\m',
    name: 'Annihilation',
    year: 2018,
    videos: [{ path: 'C:\\m\\a.mkv', nfo: missing, nfoPath: 'C:\\m\\a.nfo' }],
    extras: [],
    images: [image('poster.jpg'), image('fanart.jpg', false)],
  }

  const avi: MovieNode = { ...movie, videos: [{ path: 'C:\\m\\a.avi', nfo: missing, nfoPath: 'C:\\m\\a.nfo' }] }
  const extrasOnly: MovieNode = { ...movie, videos: [], extras: ['C:\\m\\sample.mkv'] }

  test.each([
    ['a movie with no main video', moviesView([extrasOnly]), 'Annihilation', [], false],
    ['a movie whose format takes no tags', moviesView([avi]), 'C:\\m\\a.avi', ['a.nfo', 'fanart.jpg'], false],
    ['a movie', moviesView([movie]), 'C:\\m\\a.mkv', ['a.nfo', 'fanart.jpg'], true],
    ['a show, with its episodes', VIEW, 'bear', ['S01E02.nfo', 'S01E02.jpg'], true],
    ['a show without only its own nfo', VIEW, 'dark', ['tvshow.nfo'], false],
    ['an episode', VIEW, path(2), ['S01E02.nfo', 'S01E02.jpg'], true],
  ])('lists the files of %s', (_case, view, id, files, writesTags) => {
    const info = view.infos.get(id)!
    expect(info.missing.map((entry) => entry.fileName)).toEqual(files)
    expect(info.writesTags).toBe(writesTags)
  })
})

describe('row facts', () => {
  test.each([
    ['its own nfo', own, 'nfoOwn', 'Vytvoril ho plexmo.'],
    ['a foreign nfo', { ...own, own: false }, 'nfoForeign', 'NFO nevytvoril tento program, Pregenerovať ho prepíše so zálohou.'],
    ['no nfo', missing, 'nfoMissing', null],
    ['an unreadable nfo', { kind: 'unreadable' as const, reason: 'binárny súbor' }, 'nfoUnreadable', 'binárny súbor'],
  ])('names the state of %s', (_case, nfo, status, note) => {
    expect(showsView([show('s', 'S', [], nfo)]).infos.get('s')?.nfo).toMatchObject({ status, note })
  })

  test('a show takes its poster only from an existing file', () => {
    const none = { ...SHOWS[0]!, images: [image('poster.jpg', false)] }
    expect([VIEW.infos.get('bear')?.posterPath, showsView([none]).infos.get('bear')?.posterPath]).toEqual(['C:\\lib\\poster.jpg', null])
  })

  test('a season counts its Plex poster beside the Kodi one', () => {
    const [bear] = SHOWS
    const plex = { ...bear!, seasons: bear!.seasons.map((season) => ({ ...season, plexPoster: image('Season01.jpg', false) })) }
    const info = showsView([plex]).infos.get(seasonId('bear', 1))
    expect([info?.imagesPresent, info?.imagesExpected]).toEqual([1, 2])
  })
})

describe('keepSelection', () => {
  test('keeps the videos a new scan still has and drops the gone ones', () => {
    const rescanned = showsView(SHOWS.slice(0, 1))
    expect(keepSelection(rescanned, new Set([path(1), path(4)]))).toEqual(new Set([path(1)]))
  })
})
