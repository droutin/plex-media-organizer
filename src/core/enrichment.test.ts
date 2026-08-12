import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import { buildTitleOverrides } from './enrichment.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import type { TmdbCache } from './tmdbCache.ts'
import { TmdbNetworkError } from './tmdbClient.ts'
import type { TmdbClient } from './tmdbClient.ts'

function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    sourcePath: 'C:\\Inbox',
    moviesPath: 'C:\\Library\\Movies',
    tvShowsPath: 'C:\\Library\\TV Shows',
    unmatchedPath: '',
    logsPath: 'C:\\Inbox\\logs',
    contentType: 'Auto',
    includeSidecars: true,
    includeExactArtworkSidecars: true,
    keepQualityTags: true,
    skipSamples: true,
    minimumVideoSizeMB: 20,
    moveUnmatched: false,
    removeEmptyFolders: false,
    enableOnlineLookup: true,
    tmdbApiKey: 'test-key',
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.json',
    ...overrides,
  }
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

function fakeClient(overrides: Partial<TmdbClient> = {}): TmdbClient {
  return {
    searchMovie: async () => [],
    searchTv: async () => [],
    getSeasonEpisodeNames: async () => ({}),
    ...overrides,
  }
}

function fakeCache(): TmdbCache {
  const store = new Map<string, unknown>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
    save: async () => {},
  }
}

describe('buildTitleOverrides', () => {
  test('finds a movie without a year and overrides title and year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const client = fakeClient({ searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }] })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|kral lev')).toEqual({ kind: 'movie', title: 'The Lion King', year: 1994 })
  })

  test('prefers the search result matching a known local year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const client = fakeClient({
      searchMovie: async () => [
        { id: 1, title: 'Wrong Movie', releaseYear: 2005 },
        { id: 2, title: 'Right Movie', releaseYear: 1999 },
      ],
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|movie.1999')).toEqual({ kind: 'movie', title: 'Right Movie', year: 1999 })
  })

  test('does not override when TMDb finds no results', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const overrides = await buildTitleOverrides([file], baseConfig(), fakeClient(), fakeCache())
    expect(overrides.size).toBe(0)
  })

  test('finds a TV episode name and applies it alongside the show title', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getSeasonEpisodeNames: async () => ({ 1: 'Winter Is Coming' }),
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|hra o truny s01e01')).toEqual({
      kind: 'tv',
      title: 'Game of Thrones',
      year: 2011,
      episodeTitle: 'Winter Is Coming',
    })
  })

  test('leaves episodeTitle unset when TMDb has no translation for it', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getSeasonEpisodeNames: async () => ({}),
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|hra o truny s01e01')?.episodeTitle).toBeUndefined()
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
      getSeasonEpisodeNames: async () => {
        seasonCalls += 1
        return { 1: 'First Episode', 2: 'Second Episode' }
      },
    })
    const overrides = await buildTitleOverrides([fileA, fileB], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(1)
    expect(seasonCalls).toBe(1)
    expect(overrides.get('c:\\inbox|show s01e01')?.episodeTitle).toBe('First Episode')
    expect(overrides.get('c:\\inbox|show s01e02')?.episodeTitle).toBe('Second Episode')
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
    await buildTitleOverrides([file], baseConfig(), client, cache)
    await buildTitleOverrides([file], baseConfig(), client, cache)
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
    const overrides = await buildTitleOverrides(files, baseConfig(), client, fakeCache())
    expect(overrides.size).toBe(0)
    expect(searchCalls).toBeLessThan(5)
  })

  test('reports progress as files are processed', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const progressUpdates: Array<{ done: number; total: number }> = []
    await buildTitleOverrides([file], baseConfig(), fakeClient(), fakeCache(), (progress) => progressUpdates.push(progress))
    expect(progressUpdates[0]).toEqual({ done: 0, total: 1 })
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({ done: 1, total: 1 })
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
    await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(0)
  })
})
