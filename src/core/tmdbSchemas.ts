import { z } from 'zod'

const text = z.string().nullish().transform((value) => value ?? '')
const optionalText = z.string().nullish().transform((value) => (value ? value : null))
const optionalNumber = z.number().nullish().transform((value) => value ?? null)
const zeroIfMissing = z.number().nullish().transform((value) => value ?? 0)

function list<T extends z.ZodType>(item: T) {
  return z.array(item).nullish().transform((value) => value ?? [])
}

const NamedSchema = z.object({ name: z.string() })

const CastSchema = z.object({
  name: z.string(),
  character: text,
  order: zeroIfMissing,
  profile_path: optionalText,
})

const CrewSchema = z.object({
  name: z.string(),
  job: text,
  department: text,
})

const CreditsSchema = z
  .object({ cast: list(CastSchema), crew: list(CrewSchema) })
  .nullish()
  .transform((value) => value ?? { cast: [], crew: [] })

export const TmdbMovieDetailsSchema = z.object({
  id: z.number(),
  imdb_id: optionalText,
  title: z.string(),
  original_title: text,
  release_date: optionalText,
  tagline: text,
  overview: text,
  runtime: optionalNumber,
  genres: list(NamedSchema),
  production_companies: list(NamedSchema),
  production_countries: list(NamedSchema),
  vote_average: optionalNumber,
  vote_count: zeroIfMissing,
  poster_path: optionalText,
  backdrop_path: optionalText,
  belongs_to_collection: NamedSchema.nullish().transform((value) => value ?? null),
  credits: CreditsSchema,
  release_dates: z
    .object({
      results: list(
        z.object({
          iso_3166_1: z.string(),
          release_dates: list(z.object({ certification: text, type: optionalNumber })),
        }),
      ),
    })
    .nullish()
    .transform((value) => value?.results ?? []),
  keywords: z
    .object({ keywords: list(NamedSchema) })
    .nullish()
    .transform((value) => value?.keywords ?? []),
  external_ids: z
    .object({ imdb_id: optionalText })
    .nullish()
    .transform((value) => value ?? { imdb_id: null }),
})

export const TmdbTvDetailsSchema = z.object({
  id: z.number(),
  name: z.string(),
  original_name: text,
  first_air_date: optionalText,
  overview: text,
  tagline: text,
  genres: list(NamedSchema),
  networks: list(NamedSchema),
  created_by: list(NamedSchema),
  production_countries: list(NamedSchema),
  vote_average: optionalNumber,
  vote_count: zeroIfMissing,
  poster_path: optionalText,
  backdrop_path: optionalText,
  seasons: list(z.object({ season_number: z.number(), poster_path: optionalText })),
  credits: CreditsSchema,
  content_ratings: z
    .object({ results: list(z.object({ iso_3166_1: z.string(), rating: text })) })
    .nullish()
    .transform((value) => value?.results ?? []),
  keywords: z
    .object({ results: list(NamedSchema) })
    .nullish()
    .transform((value) => value?.results ?? []),
  external_ids: z
    .object({ imdb_id: optionalText, tvdb_id: optionalNumber })
    .nullish()
    .transform((value) => value ?? { imdb_id: null, tvdb_id: null }),
})

export const TmdbSeasonSchema = z.object({
  season_number: z.number(),
  poster_path: optionalText,
  episodes: list(
    z.object({
      id: z.number(),
      episode_number: z.number(),
      name: text,
      air_date: optionalText,
      overview: text,
      vote_average: optionalNumber,
      vote_count: zeroIfMissing,
      still_path: optionalText,
      crew: list(CrewSchema),
      guest_stars: list(CastSchema),
    }),
  ),
})

export const TmdbMovieResultsSchema = z.array(
  z.object({ id: z.number(), title: z.string(), releaseYear: z.number().nullable() }),
)

export const TmdbTvResultsSchema = z.array(
  z.object({ id: z.number(), name: z.string(), originalName: z.string(), firstAirYear: z.number().nullable() }),
)

export type TmdbMovieResult = z.output<typeof TmdbMovieResultsSchema>[number]
export type TmdbTvResult = z.output<typeof TmdbTvResultsSchema>[number]
export type TmdbMovieDetails = z.output<typeof TmdbMovieDetailsSchema>
export type TmdbTvDetails = z.output<typeof TmdbTvDetailsSchema>
export type TmdbSeason = z.output<typeof TmdbSeasonSchema>
export type TmdbCastMember = z.output<typeof CastSchema>
export type TmdbCrewMember = z.output<typeof CrewSchema>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

// Cached details passed their schema when fetched and the cache file is the app's own, so only the identifying fields are checked.
export function isTmdbMovieDetails(value: unknown): value is TmdbMovieDetails {
  return isRecord(value) && typeof value.id === 'number' && typeof value.title === 'string' && Array.isArray(value.genres)
}

export function isTmdbTvDetails(value: unknown): value is TmdbTvDetails {
  return isRecord(value) && typeof value.id === 'number' && typeof value.name === 'string' && Array.isArray(value.seasons)
}

export function isTmdbSeason(value: unknown): value is TmdbSeason {
  return isRecord(value) && typeof value.season_number === 'number' && Array.isArray(value.episodes)
}

const EPISODE_PLACEHOLDER_PATTERN = /^Episode\s+\d+$/i

export function realEpisodeName(name: string): string | undefined {
  const trimmed = name.trim()
  return trimmed === '' || EPISODE_PLACEHOLDER_PATTERN.test(trimmed) ? undefined : trimmed
}
