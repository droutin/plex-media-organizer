import { afterEach, describe, expect, test } from 'bun:test'
import { createTmdbClient, TmdbNetworkError } from './tmdbClient.ts'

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

describe('createTmdbClient', () => {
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
      mockFetchOnce(200, { results: [{ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('Hra o tróny')
      expect(results).toEqual([{ id: 1399, name: 'Game of Thrones', firstAirYear: 2011 }])
    })

    test('returns a null first-air year when first_air_date is missing', async () => {
      mockFetchOnce(200, { results: [{ id: 2, name: 'Unaired' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('query')
      expect(results[0]?.firstAirYear).toBeNull()
    })
  })

  describe('getEpisodeName', () => {
    test('returns the English episode name', async () => {
      mockFetchOnce(200, { name: 'Winter Is Coming' })
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 1, 1)).toBe('Winter Is Coming')
    })

    test('returns null when TMDb has no translation (placeholder name)', async () => {
      mockFetchOnce(200, { name: 'Episode 5' })
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 1, 5)).toBeNull()
    })

    test('returns null on HTTP 404', async () => {
      mockFetchOnce(404, {})
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 99, 1)).toBeNull()
    })
  })
})
