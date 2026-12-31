import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import { matchFilesOnTmdb, type TmdbLookupOptions } from './enrichment.ts'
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

const fresh: TmdbLookupOptions = { refresh: false }

describe('matchFilesOnTmdb', () => {
  test('finds a movie without a year and matches title and year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const client = fakeClient({ searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }] })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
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
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    expect(matches.get('c:\\inbox|movie.1999')).toEqual({ kind: 'movie', title: 'Right Movie', year: 1999, metadata: null })
  })

  test('does not override when TMDb finds no results', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const matches = await matchFilesOnTmdb([file], baseConfig(), fakeClient(), fakeCache(), undefined, fresh)
    expect(matches.size).toBe(0)
  })

  test('finds a TV episode name and applies it alongside the show title', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, { 1: 'Winter Is Coming' }),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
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
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, {}),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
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
        return [{ id: 1, name: 'Show', originalName: 'Show', firstAirYear: null }]
      },
      getSeason: async () => {
        seasonCalls += 1
        return seasonWithEpisodeNames(1, { 1: 'First Episode', 2: 'Second Episode' })
      },
    })
    const matches = await matchFilesOnTmdb([fileA, fileB], baseConfig(), client, fakeCache(), undefined, fresh)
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
    await matchFilesOnTmdb([file], baseConfig(), client, cache, undefined, fresh)
    await matchFilesOnTmdb([file], baseConfig(), client, cache, undefined, fresh)
    expect(searchCalls).toBe(1)
  })

  test('fetches again when the cached entry does not have the shape of a search result', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return [{ id: 1, title: 'Right Movie', releaseYear: 1999 }]
      },
    })
    const cache = fakeCache()
    cache.set('movie|movie|1999', [{ id: 'one' }])
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, cache, undefined, fresh)
    expect(searchCalls).toBe(1)
    expect(matches.get('c:\\inbox|movie.1999')?.title).toBe('Right Movie')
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
    const matches = await matchFilesOnTmdb(files, baseConfig(), client, fakeCache(), undefined, fresh)
    expect(matches.size).toBe(0)
    expect(searchCalls).toBeLessThan(5)
  })

  test('an abort rejects the lookup, asks TMDb for nothing more and caches nothing', async () => {
    const files = Array.from({ length: 9 }, (_, index) =>
      sourceFile({ fullPath: `C:\\Inbox\\Movie${index}.1999.mkv`, baseName: `Movie${index}.1999` }),
    )
    const abort = new AbortController()
    const cached: string[] = []
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        abort.abort()
        throw abort.signal.reason
      },
    })
    const cache = { ...fakeCache(), set: (key: string) => void cached.push(key) }
    const lookup = matchFilesOnTmdb(files, baseConfig(), client, cache, undefined, { refresh: false, signal: abort.signal })
    await expect(lookup).rejects.toBe(abort.signal.reason)
    expect(searchCalls).toBe(1)
    expect(cached).toEqual([])
  })

  test('reports progress as files are processed', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const progressUpdates: Array<{ done: number; total: number }> = []
    await matchFilesOnTmdb([file], baseConfig(), fakeClient(), fakeCache(), (progress) => progressUpdates.push(progress), fresh)
    expect(progressUpdates[0]).toEqual({ done: 0, total: 1 })
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({ done: 1, total: 1 })
  })

  test('ignores a TMDb placeholder episode name', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E03.mkv', baseName: 'Show S01E03' })
    const client = fakeClient({
      searchTv: async () => [{ id: 1, name: 'Show', originalName: 'Show', firstAirYear: 2011 }],
      getSeason: async () => seasonWithEpisodeNames(1, { 3: 'Episode 3' }),
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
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
    await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    expect(searchCalls).toBe(0)
  })

  test('names a show by its original title when the file is named by it', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Zradci.S03E01.mkv', baseName: 'Zradci.S03E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 271587, name: 'Traitors', originalName: 'Zrádci', firstAirYear: 2024 }],
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    const match = matches.get('c:\\inbox|zradci.s03e01')
    expect(match?.kind === 'tv' ? match.title : undefined).toBe('Zrádci')
  })

  test('keeps the English title when the file is named by a translation', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Papirovy dum S01E01.mkv', baseName: 'Papirovy dum S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 71446, name: 'Money Heist', originalName: 'La casa de papel', firstAirYear: 2017 }],
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    const match = matches.get('c:\\inbox|papirovy dum s01e01')
    expect(match?.kind === 'tv' ? match.title : undefined).toBe('Money Heist')
  })

  test('prefers the show whose original title matches the file over an earlier result', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Forraeder S01E01.mkv', baseName: 'Forraeder S01E01' })
    const client = fakeClient({
      searchTv: async () => [
        { id: 215943, name: 'The Traitors', originalName: 'The Traitors', firstAirYear: 2023 },
        { id: 231478, name: 'Forraeder', originalName: 'Forræder', firstAirYear: 2023 },
      ],
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    expect(matches.get('c:\\inbox|forraeder s01e01')).toMatchObject({ title: 'Forræder', year: 2023 })
  })

  test('picks the original-title match among results of the file year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Superstar (2004) S01E01.mkv', baseName: 'Superstar (2004) S01E01' })
    const client = fakeClient({
      searchTv: async () => [
        { id: 1, name: 'Superstar', originalName: 'Superstar', firstAirYear: 2009 },
        { id: 2, name: 'Pop Idol CZ', originalName: 'Česko hledá SuperStar', firstAirYear: 2004 },
        { id: 3, name: 'SuperStar', originalName: 'SuperStar', firstAirYear: 2004 },
      ],
    })
    const matches = await matchFilesOnTmdb([file], baseConfig(), client, fakeCache(), undefined, fresh)
    expect(matches.get('c:\\inbox|superstar (2004) s01e01')).toMatchObject({ title: 'SuperStar', year: 2004 })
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
  const thronesSearch = async () => [{ id: 1399, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }]

  test('attaches movie metadata when a metadata output is enabled', async () => {
    const requested: number[] = []
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async (movieId) => {
        requested.push(movieId)
        return movieDetails
      },
    })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache(), undefined, fresh)
    const metadata = matches.get('c:\\inbox|the.matrix.1999')?.metadata
    expect(requested).toEqual([603])
    expect(metadata?.kind === 'movie' ? metadata.directors : null).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
  })

  test('gives show metadata the same original title as the folder', async () => {
    const client = fakeClient({
      searchTv: async () => [{ id: 1399, name: 'Game of Thrones', originalName: 'Hra o trůny', firstAirYear: 2011 }],
      getTvDetails: async () => tvDetails,
      getSeason: async () => season,
    })
    const matches = await matchFilesOnTmdb([thronesFile('Hra o truny S01E01')], withMetadata(), client, fakeCache(), undefined, fresh)
    const metadata = matches.get('c:\\inbox|hra o truny s01e01')?.metadata
    expect(metadata?.kind === 'episode' ? metadata.show.title : null).toBe('Hra o trůny')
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
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache(), undefined, fresh)
    expect(detailCalls).toBe(0)
    expect(matches.get('c:\\inbox|the.matrix.1999')?.metadata).toBeNull()
  })

  test('keeps the title match with null metadata when details are missing', async () => {
    const client = fakeClient({ searchMovie: matrixSearch, getMovieDetails: async () => null })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache(), undefined, fresh)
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
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache, undefined, fresh)
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache, undefined, fresh)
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
    const matches = await matchFilesOnTmdb(files, withMetadata(), client, fakeCache(), undefined, fresh)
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
    const matches = await matchFilesOnTmdb([thronesFile('Game.of.Thrones.S01E09')], withMetadata(), client, fakeCache(), undefined, fresh)
    const match = matches.get('c:\\inbox|game.of.thrones.s01e09')
    expect(match?.title).toBe('Game of Thrones')
    expect(match?.metadata).toBeNull()
  })

  test('refresh ignores a cached entry and stores the fresh one', async () => {
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return [{ id: 603, title: searchCalls === 1 ? 'Old Title' : 'The Matrix', releaseYear: 1999 }]
      },
    })
    const cache = fakeCache()
    await matchFilesOnTmdb([matrixFile], baseConfig(), client, cache, undefined, fresh)
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, cache, undefined, { refresh: true })
    expect(searchCalls).toBe(2)
    expect(matches.get('c:\\inbox|the.matrix.1999')?.title).toBe('The Matrix')
    expect(cache.get('movie|the matrix|1999')).toEqual([{ id: 603, title: 'The Matrix', releaseYear: 1999 }])
  })

  test('a known movie id skips the search and takes title and year from the details', async () => {
    const requested: number[] = []
    const client = fakeClient({
      searchMovie: async () => {
        throw new Error('searchMovie must not be called')
      },
      getMovieDetails: async (movieId) => {
        requested.push(movieId)
        return movieDetails
      },
    })
    const tmdbIds = new Map([[matrixFile.fullPath.toUpperCase(), 603]])
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache(), undefined, { refresh: false, tmdbIds })
    expect(requested).toEqual([603])
    expect(matches.get('c:\\inbox|the.matrix.1999')).toMatchObject({ kind: 'movie', title: 'The Matrix', year: 1999 })
  })

  test('a known movie id whose details have no release year falls back to the name search', async () => {
    const client = fakeClient({
      searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => ({ ...movieDetails, release_date: null }),
    })
    const tmdbIds = new Map([[matrixFile.fullPath, 603]])
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache(), undefined, { refresh: false, tmdbIds })
    expect(matches.get('c:\\inbox|the.matrix.1999')).toMatchObject({ kind: 'movie', title: 'The Matrix', year: 1999 })
  })

  test('a known movie id whose details have no release year ignores a search result with another id', async () => {
    const client = fakeClient({
      searchMovie: async () => [{ id: 604, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => ({ ...movieDetails, release_date: null }),
    })
    const tmdbIds = new Map([[matrixFile.fullPath, 603]])
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache(), undefined, { refresh: false, tmdbIds })
    expect(matches.has('c:\\inbox|the.matrix.1999')).toBe(false)
  })

  test('a known show id skips the search and takes the show name from the details', async () => {
    const client = fakeClient({
      searchTv: async () => {
        throw new Error('searchTv must not be called')
      },
      getTvDetails: async () => tvDetails,
      getSeason: async () => season,
    })
    const file = thronesFile('Game.of.Thrones.S01E01')
    const tmdbIds = new Map([[file.fullPath, 1399]])
    const matches = await matchFilesOnTmdb([file], withMetadata(), client, fakeCache(), undefined, { refresh: false, tmdbIds })
    expect(matches.get('c:\\inbox|game.of.thrones.s01e01')).toMatchObject({ kind: 'tv', title: 'Game of Thrones', year: 2011 })
  })
})
