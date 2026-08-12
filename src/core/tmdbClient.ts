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

function yearFromDate(date: string | undefined): number | null {
  return date && date.length >= 4 ? Number(date.slice(0, 4)) : null
}

async function fetchJson(url: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new TmdbNetworkError(`TMDb požiadavka zlyhala: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    try {
      response = await fetch(url)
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
  return {
    async searchMovie(query, year) {
      const params = new URLSearchParams({ api_key: apiKey, query, language: 'en-US', include_adult: 'false' })
      if (year !== null) params.set('primary_release_year', String(year))
      const data = (await fetchJson(`${BASE_URL}/search/movie?${params}`)) as { results?: unknown[] } | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; title: string; release_date?: string }
        return { id: item.id, title: item.title, releaseYear: yearFromDate(item.release_date) }
      })
    },

    async searchTv(query) {
      const params = new URLSearchParams({ api_key: apiKey, query, language: 'en-US' })
      const data = (await fetchJson(`${BASE_URL}/search/tv?${params}`)) as { results?: unknown[] } | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; name: string; first_air_date?: string }
        return { id: item.id, name: item.name, firstAirYear: yearFromDate(item.first_air_date) }
      })
    },

    async getSeasonEpisodeNames(showId, season) {
      const params = new URLSearchParams({ api_key: apiKey, language: 'en-US' })
      const data = (await fetchJson(`${BASE_URL}/tv/${showId}/season/${season}?${params}`)) as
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
