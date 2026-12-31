import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { buildAssignPlan, searchTmdbTitles, type AssignLookup, type AssignPlan, type AssignRefusal, type Assignment } from './assignPlan.ts'
import type { ResolvedConfig } from './config.ts'
import { loadJsonFixture } from './metadata/fixtures/fixtures.ts'
import { baseConfig } from './testing/baseConfig.ts'
import { fakeMetadataEnvironment } from './testing/metadataFakes.ts'
import { fakeTmdbClient } from './testing/tmdbFakes.ts'
import { TmdbNetworkError, type TmdbClient } from './tmdbClient.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from './tmdbSchemas.ts'

const MATRIX = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
const THRONES = TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
const MOVIE: Assignment['media'] = { kind: 'movie', tmdbId: 603 }
const EPISODE = { kind: 'episode', tmdbId: 1399, season: 1, episode: 2, query: 'game of thrones' } as const

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'plexmo-assign-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function touch(...path: string[]): Promise<string> {
  const file = join(root, ...path)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, '')
  return file
}

function tmdb(overrides: Partial<TmdbClient> = {}): TmdbClient {
  return fakeTmdbClient({
    getMovieDetails: async (id) => (id === 603 ? MATRIX : null),
    getTvDetails: async (id) => (id === 1399 ? THRONES : null),
    getSeason: async (_id, season) => (season === 1 ? TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')) : null),
    ...overrides,
  })
}

function assign(video: string, media: Assignment['media'], lookup: Partial<AssignLookup> = {}, config: Partial<ResolvedConfig> = {}) {
  return buildAssignPlan(
    baseConfig({
      sourcePath: join(root, 'inbox'),
      moviesPath: join(root, 'Movies'),
      tvShowsPath: join(root, 'TV'),
      unmatchedPath: join(root, 'Review'),
      ...config,
    }),
    '20260101-120000',
    '2026-01-01T12:00:00',
    { video, media },
    { client: tmdb(), metadataEnvironment: undefined, showFolder: null, ...lookup },
  )
}

async function planOf(result: ReturnType<typeof assign>): Promise<AssignPlan> {
  const built = await result
  if (built.kind !== 'plan') throw new Error(`expected a plan, got ${built.kind}`)
  return built
}

const moves = ({ rows }: AssignPlan) => rows.map((row) => [row.source, row.destination, row.status])

describe('buildAssignPlan', () => {
  test.each<[string, string, Assignment['media'], string[]]>([
    ['a movie from a name without a year', 'pulp_cz_final', MOVIE, ['Movies', 'The Matrix (1999)', 'The Matrix (1999)']],
    ['a movie from a name that looks like an episode', 'Nieco S01E02', MOVIE, ['Movies', 'The Matrix (1999)', 'The Matrix (1999)']],
    [
      'an episode from a name without numbers',
      'VTS_01_1',
      EPISODE,
      ['TV', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E02 - The Kingsroad'],
    ],
    [
      'an episode over the numbers in the name',
      'Ine S05E09 Nazov',
      EPISODE,
      ['TV', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E02 - The Kingsroad'],
    ],
    [
      'an episode TMDb has no real name for',
      'VTS_01_1',
      { ...EPISODE, episode: 3 },
      ['TV', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E03'],
    ],
  ])('names %s and takes its subtitle along', async (_case, name, media, target) => {
    const video = await touch('Review', 'Unmatched', `${name}.mkv`)
    const subtitle = await touch('Review', 'Unmatched', `${name}.sk.srt`)

    expect(moves(await planOf(assign(video, media)))).toEqual([
      [video, `${join(root, ...target)}.mkv`, 'Planned'],
      [subtitle, `${join(root, ...target)}.sk.srt`, 'Planned'],
    ])
  })

  test('plans the metadata of the chosen episode', async () => {
    const video = await touch('Review', 'VTS_01_1.mkv')

    const { rows } = await planOf(assign(video, EPISODE, { metadataEnvironment: fakeMetadataEnvironment() }, { writeNfo: true }))

    const nfo = rows.filter((row) => row.action === 'WriteNfo').map((row) => row.destination)
    expect(nfo).toContain(join(root, 'TV', 'Game of Thrones (2011)', 'tvshow.nfo'))
    expect(nfo).toContain(join(root, 'TV', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E02 - The Kingsroad.nfo'))
  })

  test('puts an episode into the folder the show already has', async () => {
    const video = await touch('Review', 'VTS_01_1.mkv')

    const [row] = (await planOf(assign(video, EPISODE, { showFolder: 'Hra o tróny' }))).rows

    expect(row?.destination).toBe(join(root, 'TV', 'Hra o tróny', 'Season 01', 'Hra o tróny - S01E02 - The Kingsroad.mkv'))
  })

  test('names a new show by its original name when that is what the user searched for', async () => {
    const video = await touch('Review', 'VTS_01_1.mkv')
    const client = tmdb({ getTvDetails: async () => ({ ...THRONES, original_name: 'Hra o tróny' }) })

    const [row] = (await planOf(assign(video, { ...EPISODE, query: 'hra o tróny' }, { client }))).rows

    expect(row?.destination).toContain(join(root, 'TV', 'Hra o tróny (2011)'))
  })

  test.each<[string, Assignment['media'], Partial<TmdbClient>, AssignRefusal]>([
    ['a movie TMDb does not have', { kind: 'movie', tmdbId: 1 }, {}, { kind: 'notFound' }],
    ['a show TMDb does not have', { ...EPISODE, tmdbId: 1 }, {}, { kind: 'notFound' }],
    ['a movie without a year', MOVIE, { getMovieDetails: async () => ({ ...MATRIX, release_date: '' }) }, { kind: 'noYear' }],
    ['a season the show does not have', { ...EPISODE, season: 9 }, {}, { kind: 'noSeason' }],
    ['an episode the season does not have', { ...EPISODE, episode: 9 }, {}, { kind: 'noEpisode', episodeCount: 3 }],
  ])('refuses %s', async (_case, media, client, refusal) => {
    const video = await touch('Review', 'VTS_01_1.mkv')
    expect(await assign(video, media, { client: tmdb(client) })).toEqual(refusal)
  })

  test('a TMDb that does not answer rejects instead of saying the title is missing', async () => {
    const video = await touch('Review', 'VTS_01_1.mkv')
    const failure = new TmdbNetworkError('TMDb neodpovedá')
    const client = tmdb({ getMovieDetails: () => Promise.reject(failure) })
    await expect(assign(video, MOVIE, { client })).rejects.toBe(failure)
  })

  test('marks a taken target as a conflict', async () => {
    const video = await touch('Review', 'x.mkv')
    const taken = await touch('Movies', 'The Matrix (1999)', 'The Matrix (1999).mkv')
    expect(moves(await planOf(assign(video, MOVIE)))).toEqual([[video, taken, 'Conflict']])
  })

  test('takes along every subtitle closest to the video and its exact sidecars, not those of another video', async () => {
    const video = await touch('Review', 'Film.mkv')
    await touch('Review', 'Film-2.mkv')
    await touch('Review', 'Film-2.srt')
    await touch('Review', 'Film-2.jpg')
    const own = await Promise.all(['Film.srt', 'Film_cz.srt', 'Film cz.srt', 'Film.jpg'].map((name) => touch('Review', name)))

    const { rows } = await planOf(assign(video, MOVIE, {}, { includeExactArtworkSidecars: true }))

    expect(rows.map((row) => row.source).toSorted()).toEqual([video, ...own].toSorted())
  })

  test('takes a name that ends like an extra for the movie itself, with its metadata', async () => {
    const video = await touch('Review', 'The.Big-Short.mkv')
    const client = tmdb({ getMovieDetails: async () => ({ ...MATRIX, title: 'The Big Short', release_date: '2015-12-11' }) })

    const { rows } = await planOf(assign(video, MOVIE, { client, metadataEnvironment: fakeMetadataEnvironment() }, { writeNfo: true }))

    const target = join(root, 'Movies', 'The Big Short (2015)', 'The Big Short (2015)')
    expect(rows.map((row) => [row.action, row.destination])).toEqual([['Move', `${target}.mkv`], ['WriteNfo', `${target}.nfo`]])
  })

  test.each<[string, Assignment['media'], string]>([
    ['a movie', MOVIE, join('Movies', 'The Matrix (1999) {edition-Uncut}', 'The Matrix (1999) {edition-Uncut}.mkv')],
    [
      'an episode',
      EPISODE,
      join('TV', 'Game of Thrones (2011) {edition-Uncut}', 'Season 01', 'Game of Thrones (2011) {edition-Uncut} - S01E02 - The Kingsroad.mkv'),
    ],
  ])('drops the ids of the old name and folder of %s and keeps the edition', async (_case, media, target) => {
    const video = await touch('Review', 'Old {tvdb-7}', 'x {tmdb-1} {imdb-tt12} {edition-Uncut}.mkv')
    expect((await planOf(assign(video, media))).rows[0]?.destination).toBe(join(root, target))
  })

  test('plans a video whose unmatched folder lies inside the library', async () => {
    const video = await touch('Movies', 'Review', 'x.mkv')
    const { rows } = await planOf(assign(video, MOVIE, {}, { unmatchedPath: join(root, 'Movies', 'Review') }))
    expect(rows.map((row) => row.status)).toEqual(['Planned'])
  })
})

test('a search returns the original title of a show only', async () => {
  const client = fakeTmdbClient({
    searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
    searchTv: async () => [{ id: 1399, name: 'Game of Thrones', originalName: 'Hra o tróny', firstAirYear: null }],
  })
  expect(await searchTmdbTitles('movie', 'matrix', client)).toEqual([{ id: 603, title: 'The Matrix', originalTitle: null, year: 1999 }])
  expect(await searchTmdbTitles('episode', 'hra', client)).toEqual([
    { id: 1399, title: 'Game of Thrones', originalTitle: 'Hra o tróny', year: null },
  ])
})
