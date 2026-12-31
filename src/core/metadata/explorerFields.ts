import { hasUsableVotes, yearFromDate, type EpisodeMetadata, type MediaMetadata, type MovieMetadata } from './mediaMetadata.ts'

export type RatingStars = 1 | 2 | 3 | 4 | 5

export interface ExplorerFields {
  title: string
  subtitle: string | null
  comment: string | null
  year: number | null
  releaseDate: string | null
  genre: string | null
  directors: string[]
  writers: string[]
  producers: string[]
  publisher: string | null
  artists: string[]
  composers: string[]
  parentalRating: string | null
  ratingStars: RatingStars | null
  keywords: string[]
  authorUrl: string
  promotionUrl: string | null
  season: number | null
  episode: number | null
}

const MAX_ARTISTS = 10
const LIST_SEPARATOR = '; '
const GENRE_SEPARATOR = ' / '
const PUBLISHER_SEPARATOR = ', '
const TITLE_SEPARATOR = ' / '
const OVERVIEW_SEPARATOR = '\n\n'
const TMDB_WEB_URL = 'https://www.themoviedb.org'
const IMDB_TITLE_URL = 'https://www.imdb.com/title'

export function ratingStarsFromVotes(voteAverage: number | null, voteCount: number): RatingStars | null {
  if (!hasUsableVotes(voteAverage, voteCount)) return null
  return Math.min(5, Math.max(1, Math.round(voteAverage / 2))) as RatingStars
}

function textOrNull(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : trimmed
}

function joinOrNull(values: string[], separator: string): string | null {
  return values.length === 0 ? null : values.join(separator)
}

function idKeywords(tmdbId: number, imdbId: string | null): string[] {
  return imdbId === null ? [`tmdb:${tmdbId}`] : [`tmdb:${tmdbId}`, `imdb:${imdbId}`]
}

function imdbUrl(imdbId: string | null): string | null {
  return imdbId === null ? null : `${IMDB_TITLE_URL}/${imdbId}/`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)]
}

function movieFields(movie: MovieMetadata): ExplorerFields {
  return {
    title: movie.title,
    subtitle: textOrNull(movie.tagline),
    comment: textOrNull(movie.overview),
    year: yearFromDate(movie.releaseDate),
    releaseDate: movie.releaseDate,
    genre: joinOrNull(movie.genres, GENRE_SEPARATOR),
    directors: movie.directors,
    writers: movie.writers,
    producers: movie.producers,
    publisher: joinOrNull(movie.studios, PUBLISHER_SEPARATOR),
    artists: movie.cast.slice(0, MAX_ARTISTS).map((member) => member.name),
    composers: movie.composers,
    parentalRating: movie.certification,
    ratingStars: ratingStarsFromVotes(movie.voteAverage, movie.voteCount),
    keywords: [...movie.keywords, ...idKeywords(movie.tmdbId, movie.imdbId)],
    authorUrl: `${TMDB_WEB_URL}/movie/${movie.tmdbId}`,
    promotionUrl: imdbUrl(movie.imdbId),
    season: null,
    episode: null,
  }
}

function episodeFields(metadata: EpisodeMetadata): ExplorerFields {
  const { show, season, episodes } = metadata
  const first = episodes[0]
  if (!first) throw new Error('EpisodeMetadata bez epizód')
  const titles = episodes.map((episode) => episode.title).filter((title) => title !== '')
  const overviews = episodes.map((episode) => episode.overview.trim()).filter((overview) => overview !== '')
  return {
    title: titles.length > 0 ? titles.join(TITLE_SEPARATOR) : `${show.title} S${pad2(season)}E${pad2(first.number)}`,
    subtitle: show.title,
    comment: joinOrNull(overviews, OVERVIEW_SEPARATOR),
    year: yearFromDate(show.firstAirDate),
    releaseDate: first.airDate,
    genre: joinOrNull(show.genres, GENRE_SEPARATOR),
    directors: uniqueValues(episodes.flatMap((episode) => episode.directors)),
    writers: uniqueValues(episodes.flatMap((episode) => episode.writers)),
    producers: show.creators,
    publisher: joinOrNull(show.networks, PUBLISHER_SEPARATOR),
    artists: show.cast.slice(0, MAX_ARTISTS).map((member) => member.name),
    composers: [],
    parentalRating: show.certification,
    ratingStars: ratingStarsFromVotes(first.voteAverage, first.voteCount),
    keywords: [...show.keywords, ...idKeywords(show.tmdbId, show.imdbId)],
    authorUrl: `${TMDB_WEB_URL}/tv/${show.tmdbId}/season/${season}/episode/${first.number}`,
    promotionUrl: imdbUrl(show.imdbId),
    season,
    episode: first.number,
  }
}

export function buildExplorerFields(metadata: MediaMetadata): ExplorerFields {
  return metadata.kind === 'movie' ? movieFields(metadata) : episodeFields(metadata)
}

/** One Explorer Details row as the plan detail shows it. */
export interface ExplorerFieldEntry {
  label: string
  value: string
}

const FIELD_LABELS: Record<keyof ExplorerFields, string> = {
  title: 'Názov',
  subtitle: 'Podtitul',
  comment: 'Popis',
  year: 'Rok',
  releaseDate: 'Dátum vydania',
  genre: 'Žáner',
  directors: 'Réžia',
  writers: 'Scenár',
  producers: 'Producent',
  publisher: 'Štúdio',
  artists: 'Hrajú',
  composers: 'Hudba',
  parentalRating: 'Vek',
  ratingStars: 'Hodnotenie',
  keywords: 'Kľúčové slová',
  season: 'Séria',
  episode: 'Epizóda',
  authorUrl: 'Odkaz',
  promotionUrl: 'Odkaz IMDb',
}

// An episode stores the show's title, creators and network in these fields.
const EPISODE_LABELS: Partial<Record<keyof ExplorerFields, string>> = {
  subtitle: 'Seriál',
  producers: 'Tvorca',
  publisher: 'Stanica',
}

const isFieldKey = (key: string): key is keyof ExplorerFields => Object.hasOwn(FIELD_LABELS, key)

/** The non-empty display texts under their labels, in {@link ExplorerFields} key order. */
export function labelledFields(
  values: Partial<Record<keyof ExplorerFields, string>>,
  isEpisode: boolean,
): ExplorerFieldEntry[] {
  return Object.keys(FIELD_LABELS).filter(isFieldKey).flatMap((key) => {
    const value = values[key] ?? ''
    const label = (isEpisode ? EPISODE_LABELS[key] : undefined) ?? FIELD_LABELS[key]
    return value === '' ? [] : [{ label, value }]
  })
}

/** The non-empty fields as Explorer Details labels and display text, in {@link ExplorerFields} key order. */
export function explorerFieldList(fields: ExplorerFields): ExplorerFieldEntry[] {
  const values: Partial<Record<keyof ExplorerFields, string>> = {}
  for (const key of Object.keys(fields).filter(isFieldKey)) {
    const raw = fields[key]
    if (raw === null) continue
    if (Array.isArray(raw)) values[key] = raw.join(LIST_SEPARATOR)
    else values[key] = key === 'ratingStars' ? ratingText(String(raw)) : String(raw)
  }
  return labelledFields(values, fields.season !== null)
}

/** How a 1 to 5 star rating reads; any other stored text stays as it is. */
export function ratingText(stars: string): string {
  return /^[1-5]$/.test(stars) ? `${stars}/5` : stars
}
