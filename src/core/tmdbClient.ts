import type { z } from 'zod'
import { yearFromDate } from './metadata/mediaMetadata.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from './tmdbSchemas.ts'
import type { TmdbMovieDetails, TmdbSeason, TmdbTvDetails } from './tmdbSchemas.ts'

export class TmdbNetworkError extends Error {}

export interface TmdbMovieResult {
  id: number
  title: string
  releaseYear: number | null
}

export interface TmdbTvResult {
  id: number
  name: string
  originalName: string
  firstAirYear: number | null
}

export interface TmdbClient {
  searchMovie(query: string, year: number | null): Promise<TmdbMovieResult[]>
  searchTv(query: string): Promise<TmdbTvResult[]>
  getMovieDetails(movieId: number): Promise<TmdbMovieDetails | null>
  getTvDetails(showId: number): Promise<TmdbTvDetails | null>
  getSeason(showId: number, season: number): Promise<TmdbSeason | null>
}

const BASE_URL = 'https://api.themoviedb.org/3'
const V4_TOKEN_PATTERN = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/

interface TmdbAuth {
  queryApiKey: string | null
  headers: Record<string, string> | undefined
}

function resolveAuth(apiKey: string): TmdbAuth {
  if (V4_TOKEN_PATTERN.test(apiKey)) {
    return { queryApiKey: null, headers: { Authorization: `Bearer ${apiKey}` } }
  }
  return { queryApiKey: apiKey, headers: undefined }
}

async function fetchJson(url: string, headers: Record<string, string> | undefined): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url, { headers })
  } catch (error) {
    throw new TmdbNetworkError(`TMDb požiadavka zlyhala: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    try {
      response = await fetch(url, { headers })
    } catch (error) {
      throw new TmdbNetworkError(`TMDb požiadavka zlyhala: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (response.status === 404) return null
  if (!response.ok) {
    throw new TmdbNetworkError(`TMDb odpovedalo HTTP ${response.status}`)
  }
  return response.json()
}

async function fetchParsed<T extends z.ZodType>(
  url: string,
  headers: Record<string, string> | undefined,
  schema: T,
): Promise<z.output<T> | null> {
  const data = await fetchJson(url, headers)
  if (data === null) return null
  const parsed = schema.safeParse(data)
  if (!parsed.success) {
    throw new TmdbNetworkError(`TMDb vrátilo neočakávanú odpoveď: ${parsed.error.message}`)
  }
  return parsed.data
}

export function createTmdbClient(apiKey: string): TmdbClient {
  const auth = resolveAuth(apiKey)

  function buildParams(extra: Record<string, string>): URLSearchParams {
    const params = new URLSearchParams(extra)
    if (auth.queryApiKey !== null) params.set('api_key', auth.queryApiKey)
    return params
  }

  return {
    async searchMovie(query, year) {
      const params = buildParams({ query, language: 'en-US', include_adult: 'false' })
      if (year !== null) params.set('primary_release_year', String(year))
      const data = (await fetchJson(`${BASE_URL}/search/movie?${params}`, auth.headers)) as
        | { results?: unknown[] }
        | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; title: string; release_date?: string }
        return { id: item.id, title: item.title, releaseYear: yearFromDate(item.release_date) }
      })
    },

    async searchTv(query) {
      const params = buildParams({ query, language: 'en-US' })
      const data = (await fetchJson(`${BASE_URL}/search/tv?${params}`, auth.headers)) as
        | { results?: unknown[] }
        | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; name: string; original_name: string; first_air_date?: string }
        return {
          id: item.id,
          name: item.name,
          originalName: item.original_name,
          firstAirYear: yearFromDate(item.first_air_date),
        }
      })
    },

    getMovieDetails(movieId) {
      const params = buildParams({
        language: 'en-US',
        append_to_response: 'credits,release_dates,keywords,external_ids',
      })
      return fetchParsed(`${BASE_URL}/movie/${movieId}?${params}`, auth.headers, TmdbMovieDetailsSchema)
    },

    getTvDetails(showId) {
      const params = buildParams({
        language: 'en-US',
        append_to_response: 'credits,content_ratings,keywords,external_ids',
      })
      return fetchParsed(`${BASE_URL}/tv/${showId}?${params}`, auth.headers, TmdbTvDetailsSchema)
    },

    getSeason(showId, season) {
      const params = buildParams({ language: 'en-US' })
      return fetchParsed(`${BASE_URL}/tv/${showId}/season/${season}?${params}`, auth.headers, TmdbSeasonSchema)
    },
  }
}
