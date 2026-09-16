import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import { matchFilesOnTmdb } from './enrichment.ts'
import { loadJsonFixture } from './metadata/fixtures/fixtures.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { baseConfig as sharedBaseConfig } from './testing/baseConfig.ts'
import { fakeTmdbCache as fakeCache, fakeTmdbClient as fakeClient, seasonWithEpisodeNames } from './testing/tmdbFakes.ts'
import { TmdbNetworkError } from './tmdbClient.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from './tmdbSchemas.ts'

function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return sharedBaseConfig({ enableOnlineLookup: true, tmdbApiKey: 'test-key', ...overrides })
}

function sourceFile(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

describe('matchFilesOnTmdb', () => {
  test('finds a movie without a year and matches title and year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const client = fakeClient({ searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }] })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    expect(matches.get('c:\\inbox|kral lev')).toEqual({ kind: 'movie', title: 'The Lion King', year: 1994, metadata: null })
  })

  test('prefers the search result matching a known local year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const client = fakeClient({
      searchMovie: async () => [
        { id: 1, title: 'Wrong Movie', releaseYear: 2005 },
        { id: 2, title: 'Right Movie', releaseYear: 1999 },
      ],
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    expect(matches.get('c:\\inbox|movie.1999')).toEqual({ kind: 'movie', title: 'Right Movie', year: 1999, metadata: null })
  })

  test('does not override when TMDb finds no results', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const matches = await matchFilesOnTmdb([file], baseConfig(), fakeClient(), fakeCache())
    expect(matches.size).toBe(0)
  })

  test('finds a TV episode name and applies it alongside the show title', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, { 1: 'Winter Is Coming' }),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    expect(matches.get('c:\\inbox|hra o truny s01e01')).toEqual({
      kind: 'tv',
      title: 'Game of Thrones',
      year: 2011,
      episodeTitle: 'Winter Is Coming',
      metadata: null,
    })
  })

  test('leaves episodeTitle unset when TMDb has no translation for it', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, {}),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    const match = matches.get('c:\\inbox|hra o truny s01e01')
    expect(match?.kind === 'tv' ? match.episodeTitle : undefined).toBeUndefined()
  })

  test('queries TMDb once for two episodes of the same show and same season', async () => {
    const fileA = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E01.mkv', baseName: 'Show S01E01' })
    const fileB = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E02.mkv', baseName: 'Show S01E02' })
    let searchCalls = 0
    let seasonCalls = 0
    const client = fakeClient({
      searchTv: async () => {
        searchCalls += 1
        return [{ id: 1, name: 'Show', firstAirYear: null }]
      },
      getSeason: async () => {
        seasonCalls += 1
        return seasonWithEpisodeNames(1, { 1: 'First Episode', 2: 'Second Episode' })
      },
    })
    const matches = await matchFilesOnTmdb([fileA, fileB], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(1)
    expect(seasonCalls).toBe(1)
    const matchOne = matches.get('c:\\inbox|show s01e01')
    const matchTwo = matches.get('c:\\inbox|show s01e02')
    expect(matchOne?.kind === 'tv' ? matchOne.episodeTitle : undefined).toBe('First Episode')
    expect(matchTwo?.kind === 'tv' ? matchTwo.episodeTitle : undefined).toBe('Second Episode')
  })

  test('reuses a cached search result on a second run without calling the client again', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return [{ id: 1, title: 'Right Movie', releaseYear: 1999 }]
      },
    })
    const cache = fakeCache()
    await matchFilesOnTmdb([file], baseConfig(), client, cache)
    await matchFilesOnTmdb([file], baseConfig(), client, cache)
    expect(searchCalls).toBe(1)
  })

  test('opens the circuit breaker after repeated network failures and stops early', async () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      sourceFile({ fullPath: `C:\\Inbox\\Movie${index}.1999.mkv`, baseName: `Movie${index}.1999` }),
    )
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        throw new TmdbNetworkError('offline')
      },
    })
    const matches = await matchFilesOnTmdb(files, baseConfig(), client, fakeCache())
    expect(matches.size).toBe(0)
    expect(searchCalls).toBeLessThan(5)
  })

  test('reports progress as files are processed', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const progressUpdates: Array<{ done: number; total: number }> = []
    await matchFilesOnTmdb([file], baseConfig(), fakeClient(), fakeCache(), (progress) => progressUpdates.push(progress))
    expect(progressUpdates[0]).toEqual({ done: 0, total: 1 })
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({ done: 1, total: 1 })
  })

  test('ignores a TMDb placeholder episode name', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E03.mkv', baseName: 'Show S01E03' })
    const client = fakeClient({
      searchTv: async () => [{ id: 1, name: 'Show', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, { 3: 'Episode 3' }),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    const match = matches.get('c:\\inbox|show s01e03')
    expect(match?.kind === 'tv' ? match.episodeTitle : undefined).toBeUndefined()
  })

  test('does not query TMDb for a sample file below the size threshold', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\movie.2020.sample.mkv', baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return []
      },
    })
    await matchFilesOnTmdb([file], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(0)
  })
})

describe('matchFilesOnTmdb metadata', () => {
  const movieDetails = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
  const tvDetails = TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
  const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))
  const withMetadata = () => baseConfig({ writeNfo: true })
  const matrixFile = sourceFile({ fullPath: 'C:\\Inbox\\The.Matrix.1999.mkv', baseName: 'The.Matrix.1999' })
  const thronesFile = (baseName: string) => sourceFile({ fullPath: `C:\\Inbox\\${baseName}.mkv`, baseName })
  const matrixSearch = async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }]
  const thronesSearch = async () => [{ id: 1399, name: 'Game of Thrones', firstAirYear: 2011 }]

  test('attaches movie metadata when a metadata output is enabled', async () => {
    const requested: number[] = []
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async (movieId) => {
        requested.push(movieId)
        return movieDetails
      },
    })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache())
    const metadata = matches.get('c:\\inbox|the.matrix.1999')?.metadata
    expect(requested).toEqual([603])
    expect(metadata?.kind === 'movie' ? metadata.directors : null).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
  })

  test('does not fetch details when every metadata output is disabled', async () => {
    let detailCalls = 0
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async () => {
        detailCalls += 1
        return movieDetails
      },
    })
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache())
    expect(detailCalls).toBe(0)
    expect(matches.get('c:\\inbox|the.matrix.1999')?.metadata).toBeNull()
  })

  test('keeps the title match with null metadata when details are missing', async () => {
    const client = fakeClient({ searchMovie: matrixSearch, getMovieDetails: async () => null })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache())
    expect(matches.get('c:\\inbox|the.matrix.1999')).toEqual({
      kind: 'movie',
      title: 'The Matrix',
      year: 1999,
      metadata: null,
    })
  })

  test('reuses cached movie details on a second run', async () => {
    let detailCalls = 0
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async () => {
        detailCalls += 1
        return movieDetails
      },
    })
    const cache = fakeCache()
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache)
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache)
    expect(detailCalls).toBe(1)
  })

  test('attaches episode metadata covering both episodes of a double-episode file', async () => {
    let showCalls = 0
    const client = fakeClient({
      searchTv: thronesSearch,
      getTvDetails: async () => {
        showCalls += 1
        return tvDetails
      },
      getSeason: async () => season,
    })
    const files = [thronesFile('Game.of.Thrones.S01E01E02'), thronesFile('Game.of.Thrones.S01E01')]
    const matches = await matchFilesOnTmdb(files, withMetadata(), client, fakeCache())
    const double = matches.get('c:\\inbox|game.of.thrones.s01e01e02')?.metadata
    const single = matches.get('c:\\inbox|game.of.thrones.s01e01')?.metadata
    expect(showCalls).toBe(1)
    expect(double?.kind === 'episode' ? double.episodes.map((episode) => episode.number) : null).toEqual([1, 2])
    expect(single?.kind === 'episode' ? single.episodes.length : null).toBe(1)
  })

  test('leaves episode metadata null when TMDb lacks the episode', async () => {
    const client = fakeClient({
      searchTv: thronesSearch,
      getTvDetails: async () => tvDetails,
      getSeason: async () => season,
    })
    const matches = await matchFilesOnTmdb([thronesFile('Game.of.Thrones.S01E09')], withMetadata(), client, fakeCache())
    const match = matches.get('c:\\inbox|game.of.thrones.s01e09')
    expect(match?.title).toBe('Game of Thrones')
    expect(match?.metadata).toBeNull()
  })
})
