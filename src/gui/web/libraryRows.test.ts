import { describe, expect, test } from 'bun:test'
import type { ImageState, MovieNode, NfoState, ShowNode } from '../../core/library/libraryTypes.ts'
import { imagesCountText, moviesView, nfoChip, showsView } from './libraryRows.ts'
import { seasonId } from './tree.ts'

const read = (own: boolean, plot: string | null = null): NfoState => ({ kind: 'read', own, title: 'T', year: 2020, plot, ids: {} })
const image = (fileName: string, present: boolean): ImageState => ({ fileName, path: `C:\\lib\\${fileName}`, present })

describe('nfoChip', () => {
  test('names each nfo state and carries the reason of an unreadable one', () => {
    expect(nfoChip(read(true))).toMatchObject({ text: 'vlastné', tone: 'green', reason: null })
    expect(nfoChip(read(false))).toMatchObject({ text: 'cudzie', tone: 'amber' })
    expect(nfoChip({ kind: 'missing' })).toEqual({ text: 'chýba', tone: 'gray', reason: null })
    expect(nfoChip({ kind: 'unreadable', reason: 'binárny súbor' })).toEqual({ text: 'nečitateľné', tone: 'red', reason: 'binárny súbor' })
  })
})

describe('imagesCountText', () => {
  test('counts the present images over the expected ones', () => {
    expect(imagesCountText([image('poster.jpg', true), image('fanart.jpg', false), image('folder.jpg', true)])).toBe('2/3')
    expect(imagesCountText([])).toBe('0/0')
  })
})

describe('showsView', () => {
  const show: ShowNode = {
    kind: 'show',
    id: 'sh',
    directory: 'C:\\lib',
    name: 'Show',
    year: 2020,
    nfo: read(true, 'Plot of the show'),
    nfoPath: 'C:\\lib\\tvshow.nfo',
    images: [image('poster.jpg', true), image('fanart.jpg', false)],
    seasons: [
      {
        kind: 'season',
        id: 's1',
        season: 1,
        poster: { fileName: 'season01-poster.jpg', path: 'C:\\lib\\season01-poster.jpg', present: false },
        plexPoster: image('Season01.jpg', true),
        episodes: [
          {
            kind: 'episode', id: 'e1', videoPath: 'C:\\lib\\e1.mkv', season: 1, episode: 1, episodeEnd: null, label: 'Pilot', nfo: read(false, 'Pilot plot'), nfoPath: 'C:\\lib\\e1.nfo',
            thumb: image('e1.jpg', true),
          },
        ],
      },
      {
        kind: 'season',
        id: 's0',
        season: 0,
        poster: image('season-specials-poster.jpg', false),
        plexPoster: null,
        episodes: [
          {
            kind: 'episode', id: 'e0', videoPath: 'C:\\lib\\e0.mkv', season: 0, episode: 1, episodeEnd: null, label: 'Special', nfo: { kind: 'missing' }, nfoPath: 'C:\\lib\\e0.nfo',
            thumb: image('e0.jpg', false),
          },
        ],
      },
    ],
  }
  const { infos } = showsView([show])

  test('a show row has its nfo, image count, poster and plot', () => {
    expect(infos.get('sh')).toEqual({ title: 'Show (2020)', nfo: show.nfo, imagesText: '1/2', posterPath: 'C:\\lib\\poster.jpg', plot: 'Plot of the show' })
  })

  test('a season row has no nfo and counts its existing posters over the expected ones', () => {
    expect(infos.get(seasonId('sh', 1))).toMatchObject({ nfo: null, imagesText: '1/2', posterPath: null })
  })

  test('the specials expect only the Kodi poster', () => {
    expect(infos.get(seasonId('sh', 0))).toMatchObject({ imagesText: '0/1' })
  })

  test('an episode row shows whether its thumb exists', () => {
    expect(infos.get('C:\\lib\\e1.mkv')).toMatchObject({ imagesText: '✓' })
    expect(infos.get('C:\\lib\\e0.mkv')).toMatchObject({ imagesText: '✗' })
  })

  test('an episode row is keyed by its video path and carries its own nfo plot', () => {
    expect(infos.get('C:\\lib\\e1.mkv')).toMatchObject({ title: 'Pilot', plot: 'Pilot plot' })
  })

  test('a missing poster file gives no poster path', () => {
    const none = showsView([{ ...show, images: [image('poster.jpg', false)] }])
    expect(none.infos.get('sh')?.posterPath).toBeNull()
  })
})

describe('moviesView', () => {
  const movie = (videos: string[]): MovieNode => ({
    kind: 'movie',
    id: 'Movie',
    directory: 'C:\\m',
    name: 'Movie',
    year: null,
    videos: videos.map((path, index) => ({ path, nfo: index === 0 ? read(true, 'Movie plot') : { kind: 'missing' }, nfoPath: `${path}.nfo` })),
    extras: [],
    images: [image('poster.jpg', true)],
  })

  test('a single-video movie is one row keyed by its video with the main nfo and poster', () => {
    const { infos } = moviesView([movie(['C:\\m\\a.mkv'])])
    expect(infos.get('C:\\m\\a.mkv')).toMatchObject({ title: 'Movie', imagesText: '1/1', posterPath: 'C:\\lib\\poster.jpg', plot: 'Movie plot' })
    expect(infos.has('Movie')).toBe(false)
  })

  test('a movie with two videos has a parent row of its own and a row per video', () => {
    const { infos } = moviesView([movie(['C:\\m\\a.mkv', 'C:\\m\\b.mkv'])])
    expect(infos.get('Movie')).toMatchObject({ imagesText: '1/1', plot: 'Movie plot' })
    expect(infos.get('C:\\m\\b.mkv')).toMatchObject({ nfo: { kind: 'missing' }, imagesText: '', posterPath: null })
  })
})
