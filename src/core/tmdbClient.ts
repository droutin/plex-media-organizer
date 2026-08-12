export class TmdbNetworkError extends Error {}

export interface TmdbMovieResult {
  id: number
  title: string
  releaseYear: number | null
}

export interface TmdbTvResult {
  id: number
  name: string
  firstAirYear: number | null
}

export interface TmdbClient {
  searchMovie(query: string, year: number | null): Promise<TmdbMovieResult[]>
  searchTv(query: string): Promise<TmdbTvResult[]>
  getSeasonEpisodeNames(showId: number, season: number): Promise<Record<number, string>>
}

const BASE_URL = 'https://api.themoviedb.org/3'
const EPISODE_PLACEHOLDER_PATTERN = /^Episode\s+\d+$/i
const V4_TOKEN_PATTERN = /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/

function yearFromDate(date: string | undefined): number | null {
  return date && date.length >= 4 ? Number(date.slice(0, 4)) : null
}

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
        const item = raw as { id: number; name: string; first_air_date?: string }
        return { id: item.id, name: item.name, firstAirYear: yearFromDate(item.first_air_date) }
      })
    },

    async getSeasonEpisodeNames(showId, season) {
      const params = buildParams({ language: 'en-US' })
      const data = (await fetchJson(`${BASE_URL}/tv/${showId}/season/${season}?${params}`, auth.headers)) as
        | { episodes?: unknown[] }
        | null
      const episodes = data?.episodes ?? []
      const names: Record<number, string> = {}
      for (const raw of episodes) {
        const item = raw as { episode_number: number; name?: string }
        const name = item.name?.trim() ?? ''
        if (name !== '' && !EPISODE_PLACEHOLDER_PATTERN.test(name)) {
          names[item.episode_number] = name
        }
      }
      return names
    },
  }
}
