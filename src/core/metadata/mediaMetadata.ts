import {
  realEpisodeName,
  type TmdbCastMember,
  type TmdbCrewMember,
  type TmdbMovieDetails,
  type TmdbSeason,
  type TmdbTvDetails,
} from '../tmdbSchemas.ts'

export interface CastMember {
  name: string
  character: string
  order: number
  profilePath: string | null
}

export interface MovieMetadata {
  kind: 'movie'
  tmdbId: number
  imdbId: string | null
  title: string
  originalTitle: string
  releaseDate: string | null
  tagline: string
  overview: string
  runtimeMinutes: number | null
  genres: string[]
  directors: string[]
  writers: string[]
  producers: string[]
  composers: string[]
  cast: CastMember[]
  studios: string[]
  countries: string[]
  certification: string | null
  voteAverage: number | null
  voteCount: number
  keywords: string[]
  collection: string | null
  posterPath: string | null
  backdropPath: string | null
}

export interface ShowMetadata {
  tmdbId: number
  imdbId: string | null
  tvdbId: number | null
  title: string
  originalTitle: string
  firstAirDate: string | null
  overview: string
  tagline: string
  genres: string[]
  networks: string[]
  creators: string[]
  countries: string[]
  certification: string | null
  voteAverage: number | null
  voteCount: number
  keywords: string[]
  cast: CastMember[]
  posterPath: string | null
  backdropPath: string | null
  seasonPosterPaths: Record<number, string>
}

export interface EpisodeDetails {
  tmdbId: number
  number: number
  title: string
  airDate: string | null
  overview: string
  directors: string[]
  writers: string[]
  guestStars: CastMember[]
  voteAverage: number | null
  voteCount: number
  stillPath: string | null
}

export interface EpisodeMetadata {
  kind: 'episode'
  show: ShowMetadata
  season: number
  episodes: EpisodeDetails[]
}

export type MediaMetadata = MovieMetadata | EpisodeMetadata

const CERTIFICATION_COUNTRY = 'US'
const THEATRICAL_RELEASE_TYPE = 3
const WRITING_DEPARTMENT = 'Writing'
const DIRECTOR_JOBS: ReadonlySet<string> = new Set(['Director'])
const PRODUCER_JOBS: ReadonlySet<string> = new Set(['Producer'])
const COMPOSER_JOBS: ReadonlySet<string> = new Set(['Original Music Composer', 'Music'])
const LEADING_YEAR_PATTERN = /^(\d{4})/

export function yearFromDate(date: string | null | undefined): number | null {
  const match = date == null ? null : LEADING_YEAR_PATTERN.exec(date)
  return match ? Number(match[1]) : null
}

export function hasUsableVotes(voteAverage: number | null, voteCount: number): voteAverage is number {
  return voteAverage !== null && Number.isFinite(voteAverage) && Number.isFinite(voteCount) && voteCount > 0
}

function uniqueNames(names: string[]): string[] {
  return [...new Set(names.map((name) => name.trim()).filter((name) => name !== ''))]
}

function namesOf(items: Array<{ name: string }>): string[] {
  return uniqueNames(items.map((item) => item.name))
}

function crewWithJob(crew: TmdbCrewMember[], jobs: ReadonlySet<string>): string[] {
  return uniqueNames(crew.filter((member) => jobs.has(member.job)).map((member) => member.name))
}

function crewInDepartment(crew: TmdbCrewMember[], department: string): string[] {
  return uniqueNames(crew.filter((member) => member.department === department).map((member) => member.name))
}

function castMembers(cast: TmdbCastMember[]): CastMember[] {
  return [...cast]
    .sort((a, b) => a.order - b.order)
    .map((member) => ({
      name: member.name,
      character: member.character,
      order: member.order,
      profilePath: member.profile_path,
    }))
}

function usMovieCertification(releaseDates: TmdbMovieDetails['release_dates']): string | null {
  const us = releaseDates.find((entry) => entry.iso_3166_1 === CERTIFICATION_COUNTRY)
  if (!us) return null
  const certified = us.release_dates.filter((release) => release.certification.trim() !== '')
  const preferred = certified.find((release) => release.type === THEATRICAL_RELEASE_TYPE) ?? certified[0]
  return preferred ? preferred.certification.trim() : null
}

export function movieMetadataFromTmdb(details: TmdbMovieDetails): MovieMetadata {
  const crew = details.credits.crew
  return {
    kind: 'movie',
    tmdbId: details.id,
    imdbId: details.imdb_id ?? details.external_ids.imdb_id,
    title: details.title,
    originalTitle: details.original_title,
    releaseDate: details.release_date,
    tagline: details.tagline,
    overview: details.overview,
    runtimeMinutes: details.runtime,
    genres: namesOf(details.genres),
    directors: crewWithJob(crew, DIRECTOR_JOBS),
    writers: crewInDepartment(crew, WRITING_DEPARTMENT),
    producers: crewWithJob(crew, PRODUCER_JOBS),
    composers: crewWithJob(crew, COMPOSER_JOBS),
    cast: castMembers(details.credits.cast),
    studios: namesOf(details.production_companies),
    countries: namesOf(details.production_countries),
    certification: usMovieCertification(details.release_dates),
    voteAverage: details.vote_average,
    voteCount: details.vote_count,
    keywords: namesOf(details.keywords),
    collection: details.belongs_to_collection?.name ?? null,
    posterPath: details.poster_path,
    backdropPath: details.backdrop_path,
  }
}

export function showMetadataFromTmdb(details: TmdbTvDetails): ShowMetadata {
  const seasonPosterPaths: Record<number, string> = {}
  for (const season of details.seasons) {
    if (season.poster_path !== null) seasonPosterPaths[season.season_number] = season.poster_path
  }
  const usRating = details.content_ratings
    .find((entry) => entry.iso_3166_1 === CERTIFICATION_COUNTRY)
    ?.rating.trim()
  return {
    tmdbId: details.id,
    imdbId: details.external_ids.imdb_id,
    tvdbId: details.external_ids.tvdb_id,
    title: details.name,
    originalTitle: details.original_name,
    firstAirDate: details.first_air_date,
    overview: details.overview,
    tagline: details.tagline,
    genres: namesOf(details.genres),
    networks: namesOf(details.networks),
    creators: namesOf(details.created_by),
    countries: namesOf(details.production_countries),
    certification: usRating ? usRating : null,
    voteAverage: details.vote_average,
    voteCount: details.vote_count,
    keywords: namesOf(details.keywords),
    cast: castMembers(details.credits.cast),
    posterPath: details.poster_path,
    backdropPath: details.backdrop_path,
    seasonPosterPaths,
  }
}

export function episodeDetailsFromTmdb(season: TmdbSeason, episodeNumber: number): EpisodeDetails | null {
  const episode = season.episodes.find((entry) => entry.episode_number === episodeNumber)
  if (!episode) return null
  return {
    tmdbId: episode.id,
    number: episode.episode_number,
    title: realEpisodeName(episode.name) ?? '',
    airDate: episode.air_date,
    overview: episode.overview,
    directors: crewWithJob(episode.crew, DIRECTOR_JOBS),
    writers: crewInDepartment(episode.crew, WRITING_DEPARTMENT),
    guestStars: castMembers(episode.guest_stars),
    voteAverage: episode.vote_average,
    voteCount: episode.vote_count,
    stillPath: episode.still_path,
  }
}

export function episodeMetadataFromTmdb(
  show: ShowMetadata,
  season: TmdbSeason,
  firstEpisode: number,
  lastEpisode: number | null,
): EpisodeMetadata | null {
  const episodes: EpisodeDetails[] = []
  const last = Math.max(firstEpisode, lastEpisode ?? firstEpisode)
  for (let episodeNumber = firstEpisode; episodeNumber <= last; episodeNumber += 1) {
    const details = episodeDetailsFromTmdb(season, episodeNumber)
    if (!details) return null
    episodes.push(details)
  }
  return { kind: 'episode', show, season: season.season_number, episodes }
}
