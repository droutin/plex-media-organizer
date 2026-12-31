import { afterEach, describe, expect, test } from 'bun:test'
import { loadJsonFixture } from './metadata/fixtures/fixtures.ts'
import { createTmdbClient, TmdbNetworkError } from './tmdbClient.ts'
import { realEpisodeName } from './tmdbSchemas.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockFetchOnce(status: number, body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch
}

function mockFetchSequence(responses: Array<{ status: number; body: unknown }>) {
  let call = 0
  globalThis.fetch = (async () => {
    const response = responses[call] ?? responses[responses.length - 1]!
    call += 1
    return new Response(JSON.stringify(response.body), { status: response.status })
  }) as unknown as typeof fetch
}

function mockFetchCapture(status: number, body: unknown): { calls: Array<[string, RequestInit | undefined]> } {
  const captured: { calls: Array<[string, RequestInit | undefined]> } = { calls: [] }
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    captured.calls.push([url, init])
    return new Response(JSON.stringify(body), { status })
  }) as unknown as typeof fetch
  return captured
}

describe('createTmdbClient', () => {
  test('an abort ends the running request with the abort reason, not as a network failure', async () => {
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('socket closed')))
      })) as unknown as typeof fetch
    const abort = new AbortController()
    const search = createTmdbClient('test-key', abort.signal).searchMovie('Heat', 1995)
    abort.abort()
    await expect(search).rejects.toBe(abort.signal.reason)
  })

  test('an abort during the wait after HTTP 429 ends the request with the abort reason', async () => {
    const limited = Promise.withResolvers<void>()
    globalThis.fetch = (async () => {
      limited.resolve()
      return new Response('', { status: 429 })
    }) as unknown as typeof fetch
    const abort = new AbortController()
    const search = createTmdbClient('test-key', abort.signal).searchMovie('Heat', 1995)
    await limited.promise
    await Bun.sleep(5)
    abort.abort()
    await expect(search).rejects.toBe(abort.signal.reason)
  })

  describe('searchMovie', () => {
    test('maps TMDb results to TmdbMovieResult with a parsed release year', async () => {
      mockFetchOnce(200, { results: [{ id: 27205, title: 'Inception', release_date: '2010-07-15' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('Počiatok', 2010)
      expect(results).toEqual([{ id: 27205, title: 'Inception', releaseYear: 2010 }])
    })

    test('returns a null release year when release_date is missing', async () => {
      mockFetchOnce(200, { results: [{ id: 1, title: 'No Date' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('query', null)
      expect(results[0]?.releaseYear).toBeNull()
    })

    test('returns an empty array when TMDb finds no results', async () => {
      mockFetchOnce(200, { results: [] })
      const client = createTmdbClient('test-key')
      expect(await client.searchMovie('nothing', null)).toEqual([])
    })

    test('retries once on HTTP 429 and succeeds', async () => {
      mockFetchSequence([
        { status: 429, body: {} },
        { status: 200, body: { results: [{ id: 5, title: 'Retried', release_date: '2020-01-01' }] } },
      ])
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('query', null)
      expect(results).toEqual([{ id: 5, title: 'Retried', releaseYear: 2020 }])
    })

    test('throws TmdbNetworkError when fetch rejects', async () => {
      globalThis.fetch = (async () => {
        throw new Error('offline')
      }) as unknown as typeof fetch
      const client = createTmdbClient('test-key')
      await expect(client.searchMovie('query', null)).rejects.toThrow(TmdbNetworkError)
    })

    test('throws TmdbNetworkError on a non-ok, non-429 response', async () => {
      mockFetchOnce(500, {})
      const client = createTmdbClient('test-key')
      await expect(client.searchMovie('query', null)).rejects.toThrow(TmdbNetworkError)
    })
  })

  describe('searchTv', () => {
    test('maps TMDb results to TmdbTvResult with a parsed first-air year', async () => {
      mockFetchOnce(200, {
        results: [{ id: 1399, name: 'Game of Thrones', original_name: 'Game of Thrones', first_air_date: '2011-04-17' }],
      })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('Hra o tróny')
      expect(results).toEqual([{ id: 1399, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }])
    })

    test('returns a null first-air year when first_air_date is missing', async () => {
      mockFetchOnce(200, { results: [{ id: 2, name: 'Unaired', original_name: 'Unaired' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('query')
      expect(results[0]?.firstAirYear).toBeNull()
    })
  })

  describe('getMovieDetails', () => {
    test('requests credits, release dates, keywords and external ids in one call', async () => {
      const captured = mockFetchCapture(200, loadJsonFixture('tmdb-movie-603.json'))
      const client = createTmdbClient('test-key')
      await client.getMovieDetails(603)
      const url = new URL(captured.calls[0]![0])
      expect(url.pathname).toBe('/3/movie/603')
      expect(url.searchParams.get('append_to_response')).toBe('credits,release_dates,keywords,external_ids')
      expect(url.searchParams.get('language')).toBe('en-US')
    })

    test('parses the details response', async () => {
      mockFetchOnce(200, loadJsonFixture('tmdb-movie-603.json'))
      const details = await createTmdbClient('test-key').getMovieDetails(603)
      expect(details?.title).toBe('The Matrix')
      expect(details?.credits.cast).toHaveLength(3)
      expect(details?.release_dates.find((entry) => entry.iso_3166_1 === 'US')?.release_dates).toHaveLength(2)
      expect(details?.keywords.map((keyword) => keyword.name)).toContain('dystopia')
      expect(details?.belongs_to_collection?.name).toBe('The Matrix Collection')
    })

    test('fills missing optional fields with empty values', async () => {
      mockFetchOnce(200, { id: 1, title: 'Bare', tagline: null, release_date: '' })
      const details = await createTmdbClient('test-key').getMovieDetails(1)
      expect(details?.tagline).toBe('')
      expect(details?.release_date).toBeNull()
      expect(details?.credits).toEqual({ cast: [], crew: [] })
      expect(details?.keywords).toEqual([])
      expect(details?.external_ids.imdb_id).toBeNull()
    })

    test('returns null on 404', async () => {
      mockFetchOnce(404, { status_message: 'not found' })
      expect(await createTmdbClient('test-key').getMovieDetails(1)).toBeNull()
    })

    test('throws TmdbNetworkError on a malformed body', async () => {
      mockFetchOnce(200, { id: 'not-a-number' })
      await expect(createTmdbClient('test-key').getMovieDetails(1)).rejects.toBeInstanceOf(TmdbNetworkError)
    })
  })

  describe('getTvDetails', () => {
    test('requests content ratings and external ids and parses them', async () => {
      const captured = mockFetchCapture(200, loadJsonFixture('tmdb-tv-1399.json'))
      const details = await createTmdbClient('test-key').getTvDetails(1399)
      const url = new URL(captured.calls[0]![0])
      expect(url.pathname).toBe('/3/tv/1399')
      expect(url.searchParams.get('append_to_response')).toBe('credits,content_ratings,keywords,external_ids')
      expect(details?.external_ids.tvdb_id).toBe(121361)
      expect(details?.content_ratings.find((entry) => entry.iso_3166_1 === 'US')?.rating).toBe('TV-MA')
      expect(details?.seasons.map((season) => season.poster_path)).toEqual([
        '/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg',
        '/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
        null,
      ])
    })
  })

  describe('getSeason', () => {
    test('parses episodes and coerces null counts and text', async () => {
      mockFetchOnce(200, loadJsonFixture('tmdb-season-1399-1.json'))
      const season = await createTmdbClient('test-key').getSeason(1399, 1)
      expect(season?.episodes).toHaveLength(3)
      expect(season?.episodes[0]?.crew.map((member) => member.job)).toContain('Director')
      expect(season?.episodes[2]?.overview).toBe('')
      expect(season?.episodes[2]?.vote_count).toBe(0)
      expect(season?.episodes[2]?.crew).toEqual([])
    })

    test('returns null on 404', async () => {
      mockFetchOnce(404, {})
      expect(await createTmdbClient('test-key').getSeason(1399, 99)).toBeNull()
    })
  })

  describe('realEpisodeName', () => {
    test('drops TMDb placeholder names and blanks', () => {
      expect(realEpisodeName('Episode 3')).toBeUndefined()
      expect(realEpisodeName('   ')).toBeUndefined()
      expect(realEpisodeName(' The Kingsroad ')).toBe('The Kingsroad')
    })
  })

  describe('authentication', () => {
    test('sends a v3 key as the api_key query parameter, no Authorization header', async () => {
      const capture = mockFetchCapture(200, { results: [] })
      const client = createTmdbClient('abcdef1234567890abcdef1234567890')
      await client.searchMovie('query', null)
      const [url, init] = capture.calls[0]!
      expect(url).toContain('api_key=abcdef1234567890abcdef1234567890')
      expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBeUndefined()
    })

    test('sends a v4 Bearer token as an Authorization header, not as api_key', async () => {
      const v4Token = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0In0.signature-part'
      const capture = mockFetchCapture(200, { results: [] })
      const client = createTmdbClient(v4Token)
      await client.searchMovie('query', null)
      const [url, init] = capture.calls[0]!
      expect(url).not.toContain('api_key=')
      expect((init?.headers as Record<string, string> | undefined)?.Authorization).toBe(`Bearer ${v4Token}`)
    })
  })
})
