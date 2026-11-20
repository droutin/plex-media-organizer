import type { TmdbCache } from '../tmdbCache.ts'
import type { TmdbClient } from '../tmdbClient.ts'
import type { TmdbSeason } from '../tmdbSchemas.ts'

export function fakeTmdbClient(overrides: Partial<TmdbClient> = {}): TmdbClient {
  return {
    searchMovie: async () => [],
    searchTv: async () => [],
    getMovieDetails: async () => null,
    getTvDetails: async () => null,
    getSeason: async () => null,
    ...overrides,
  }
}

export function fakeTmdbCache(): TmdbCache {
  const store = new Map<string, unknown>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
    clear: () => {
      store.clear()
    },
    close: () => {},
  }
}

export function seasonWithEpisodeNames(seasonNumber: number, names: Record<number, string>): TmdbSeason {
  return {
    season_number: seasonNumber,
    poster_path: null,
    episodes: Object.entries(names).map(([episodeNumber, name]) => ({
      id: seasonNumber * 1000 + Number(episodeNumber),
      episode_number: Number(episodeNumber),
      name,
      air_date: null,
      overview: '',
      vote_average: null,
      vote_count: 0,
      still_path: null,
      crew: [],
      guest_stars: [],
    })),
  }
}
