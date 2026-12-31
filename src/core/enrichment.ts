import type { z } from 'zod'
import type { ResolvedConfig } from './config.ts'
import { metadataOutputsEnabled } from './config.ts'
import { episodeMetadataFromTmdb, movieMetadataFromTmdb, showMetadataFromTmdb, yearFromDate } from './metadata/mediaMetadata.ts'
import { guessMovieTitle, parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { TmdbNetworkError, type TmdbClient, type TmdbMovieResult, type TmdbTvResult } from './tmdbClient.ts'
import type { TmdbCache } from './tmdbCache.ts'
import {
  isTmdbMovieDetails,
  isTmdbSeason,
  isTmdbTvDetails,
  realEpisodeName,
  TmdbMovieResultsSchema,
  TmdbTvResultsSchema,
  type TmdbMovieDetails,
  type TmdbSeason,
  type TmdbTvDetails,
} from './tmdbSchemas.ts'
import type { EnrichmentProgress, TmdbMatch } from './types.ts'
import { selectCandidateVideoFiles } from './videoFiles.ts'

type MovieSeed = { kind: 'movie'; title: string; year: number | null }
type TvSeed = {
  kind: 'tv'
  title: string
  year: number | null
  season: number
  episode: number
  episodeEnd: number | null
}
type Seed = MovieSeed | TvSeed

function computeSeed(file: SourceFile, config: ResolvedConfig): Seed | null {
  if (config.contentType === 'TV' || config.contentType === 'Auto') {
    const tv = parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    if (tv)
      return {
        kind: 'tv',
        title: tv.title,
        year: tv.year,
        season: tv.season,
        episode: tv.episode,
        episodeEnd: tv.episodeEnd,
      }
  }
  if (config.contentType === 'Movies' || config.contentType === 'Auto') {
    const movie = parseMovie(file, config.keepQualityTags)
    if (movie) return { kind: 'movie', title: movie.title, year: movie.year }
    const guess = guessMovieTitle(file)
    if (guess !== '' && guess !== 'Unknown') return { kind: 'movie', title: guess, year: null }
  }
  return null
}

/** The key of a video in the matches {@link matchFilesOnTmdb} returns. */
export function fileKeyOf(file: SourceFile): string {
  return `${file.directoryName}|${file.baseName}`.toLowerCase()
}

function pickMovieMatch(results: TmdbMovieResult[], year: number | null): TmdbMovieResult | undefined {
  if (results.length === 0) return undefined
  if (year !== null) {
    const exact = results.find((result) => result.releaseYear === year)
    if (exact) return exact
  }
  return results[0]
}

function comparableTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/æ/gi, 'ae')
    .replace(/ø/gi, 'o')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function isOriginalTitleOf(result: Pick<TmdbTvResult, 'originalName'>, fileTitle: string): boolean {
  return comparableTitle(result.originalName) === comparableTitle(fileTitle)
}

// Shows like The Traitors or SuperStar exist in many countries under one English name.
// The file names the version it holds, so its title decides among results of the same year.
function pickTvMatch(results: TmdbTvResult[], fileTitle: string, year: number | null): TmdbTvResult | undefined {
  const sameYear = year === null ? [] : results.filter((result) => result.firstAirYear === year)
  const candidates = sameYear.length > 0 ? sameYear : results
  return candidates.find((result) => isOriginalTitleOf(result, fileTitle)) ?? candidates[0]
}

export function showFolderTitle(match: Pick<TmdbTvResult, 'name' | 'originalName'>, fileTitle: string): string {
  return isOriginalTitleOf(match, fileTitle) ? match.originalName : match.name
}

// A cached entry that does not fit is treated as missing and fetched again.
function schemaParser<T>(schema: z.ZodType<T>): (value: unknown) => T | undefined {
  return (value) => {
    const result = schema.safeParse(value)
    return result.success ? result.data : undefined
  }
}

// Details are cached as null when TMDb has none.
function nullOr<T>(isT: (value: unknown) => value is T): (value: unknown) => T | null | undefined {
  return (value) => (value === null || isT(value) ? value : undefined)
}

const parseMovieDetails = nullOr(isTmdbMovieDetails)
const parseTvDetails = nullOr(isTmdbTvDetails)
const parseSeason = nullOr(isTmdbSeason)

async function runWithConcurrency<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  async function worker(): Promise<void> {
    while (index < items.length) {
      const item = items[index]!
      index += 1
      await task(item)
    }
  }
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
}

interface MovieGroup {
  title: string
  year: number | null
  tmdbId: number | null
  fileKeys: string[]
}
/** How a lookup treats the cache and which files already have a known TMDb id (movie id, or show id for an episode). */
export interface TmdbLookupOptions {
  refresh: boolean
  tmdbIds?: ReadonlyMap<string, number>
  signal?: AbortSignal
  /** Waited on before every lookup; a pause holds it here. */
  checkpoint?: () => Promise<void>
}

interface EpisodeNeed {
  season: number
  episode: number
  episodeEnd: number | null
  fileKeys: string[]
}
interface TvGroup {
  title: string
  year: number | null
  tmdbId: number | null
  fileKeys: string[]
  episodes: Map<string, EpisodeNeed>
}

export async function matchFilesOnTmdb(
  files: SourceFile[],
  config: ResolvedConfig,
  client: TmdbClient,
  cache: TmdbCache,
  onProgress: ((progress: EnrichmentProgress) => void) | undefined,
  lookup: TmdbLookupOptions,
): Promise<Map<string, TmdbMatch>> {
  const candidateFiles = selectCandidateVideoFiles(files, config)
  const knownIds = new Map([...(lookup.tmdbIds ?? [])].map(([path, id]) => [path.toLowerCase(), id]))

  const fileSeeds: Array<{ fileKey: string; seed: Seed; tmdbId: number | null }> = []
  for (const file of candidateFiles) {
    const seed = computeSeed(file, config)
    if (seed) fileSeeds.push({ fileKey: fileKeyOf(file), seed, tmdbId: knownIds.get(file.fullPath.toLowerCase()) ?? null })
  }

  const movieGroups = new Map<string, MovieGroup>()
  const tvGroups = new Map<string, TvGroup>()

  for (const { fileKey, seed, tmdbId } of fileSeeds) {
    if (seed.kind === 'movie') {
      const groupKey = tmdbId === null ? `${seed.title.toLowerCase()}|${seed.year ?? ''}` : `id|${tmdbId}`
      let group = movieGroups.get(groupKey)
      if (!group) {
        group = { title: seed.title, year: seed.year, tmdbId, fileKeys: [] }
        movieGroups.set(groupKey, group)
      }
      group.fileKeys.push(fileKey)
    } else {
      const showKey = tmdbId === null ? seed.title.toLowerCase() : `id|${tmdbId}`
      let show = tvGroups.get(showKey)
      if (!show) {
        show = { title: seed.title, year: seed.year, tmdbId, fileKeys: [], episodes: new Map() }
        tvGroups.set(showKey, show)
      }
      show.fileKeys.push(fileKey)
      const episodeKey = `S${seed.season}E${seed.episode}-${seed.episodeEnd ?? ''}`
      let episodeNeed = show.episodes.get(episodeKey)
      if (!episodeNeed) {
        episodeNeed = { season: seed.season, episode: seed.episode, episodeEnd: seed.episodeEnd, fileKeys: [] }
        show.episodes.set(episodeKey, episodeNeed)
      }
      episodeNeed.fileKeys.push(fileKey)
    }
  }

  const matches = new Map<string, TmdbMatch>()
  let consecutiveNetworkFailures = 0
  let circuitOpen = false
  let done = 0
  const total = fileSeeds.length
  onProgress?.({ done, total })

  async function withCircuitBreaker<T>(fetchFn: () => Promise<T>): Promise<T | undefined> {
    if (circuitOpen) return undefined
    try {
      const result = await fetchFn()
      consecutiveNetworkFailures = 0
      return result
    } catch (error) {
      if (!(error instanceof TmdbNetworkError)) throw error
      consecutiveNetworkFailures += 1
      if (consecutiveNetworkFailures >= 3) circuitOpen = true
      return undefined
    }
  }

  const wantMetadata = metadataOutputsEnabled(config)

  async function cachedLookup<T>(
    key: string,
    fetchFn: () => Promise<T>,
    parse: (value: unknown) => T | undefined,
  ): Promise<T | undefined> {
    // no await without a checkpoint, so the lookup still starts in the same tick
    if (lookup.checkpoint) await lookup.checkpoint()
    lookup.signal?.throwIfAborted()
    const cached = lookup.refresh ? undefined : parse(cache.get(key))
    if (cached !== undefined) return cached
    const fetched = await withCircuitBreaker(fetchFn)
    if (fetched !== undefined) cache.set(key, fetched)
    return fetched
  }

  async function findMovie(
    group: MovieGroup,
  ): Promise<{ title: string; year: number; details: TmdbMovieDetails | null | undefined } | undefined> {
    if (group.tmdbId !== null) {
      const id = group.tmdbId
      const details = await cachedLookup(`movieDetails|${id}`, () => client.getMovieDetails(id), parseMovieDetails)
      const year = details ? yearFromDate(details.release_date) : null
      if (details && year !== null) return { title: details.title, year, details }
    }
    const results =
      (await cachedLookup(
        `movie|${group.title.toLowerCase()}|${group.year ?? ''}`,
        () => client.searchMovie(group.title, group.year),
        schemaParser(TmdbMovieResultsSchema),
      )) ?? []
    const match = pickMovieMatch(results, group.year)
    if (!match || match.releaseYear === null) return undefined
    // The id is known: a search hit is only the same movie when it carries that id.
    if (group.tmdbId !== null && match.id !== group.tmdbId) return undefined
    const details = wantMetadata
      ? await cachedLookup(`movieDetails|${match.id}`, () => client.getMovieDetails(match.id), parseMovieDetails)
      : undefined
    return { title: match.title, year: match.releaseYear, details }
  }

  await runWithConcurrency([...movieGroups.values()], 4, async (group) => {
    const found = await findMovie(group)
    if (found) {
      const metadata = wantMetadata && found.details ? movieMetadataFromTmdb(found.details) : null
      for (const fileKey of group.fileKeys) {
        matches.set(fileKey, { kind: 'movie', title: found.title, year: found.year, metadata })
      }
    }

    done += group.fileKeys.length
    onProgress?.({ done, total })
  })

  async function findShow(
    show: TvGroup,
  ): Promise<{ id: number; title: string; year: number | null; details: TmdbTvDetails | null | undefined } | undefined> {
    if (show.tmdbId !== null) {
      const id = show.tmdbId
      const details = await cachedLookup(`tvDetails|${id}`, () => client.getTvDetails(id), parseTvDetails)
      return details ? { id, title: details.name, year: yearFromDate(details.first_air_date), details } : undefined
    }
    // tvSearch, not tv: entries cached before originalName existed lack it and would never match a file title.
    const results =
      (await cachedLookup(
        `tvSearch|${show.title.toLowerCase()}`,
        () => client.searchTv(show.title),
        schemaParser(TmdbTvResultsSchema),
      )) ?? []
    const match = pickTvMatch(results, show.title, show.year)
    if (!match) return undefined
    const details = wantMetadata
      ? await cachedLookup(`tvDetails|${match.id}`, () => client.getTvDetails(match.id), parseTvDetails)
      : undefined
    return { id: match.id, title: showFolderTitle(match, show.title), year: match.firstAirYear, details }
  }

  await runWithConcurrency([...tvGroups.values()], 4, async (show) => {
    const found = await findShow(show)
    if (!found) {
      done += show.fileKeys.length
      onProgress?.({ done, total })
      return
    }

    const { id: showId, title: showTitle, details: showDetails } = found
    const showMetadata = wantMetadata && showDetails ? { ...showMetadataFromTmdb(showDetails), title: showTitle } : null

    const seasons = new Map<number, TmdbSeason | null>()
    for (const need of show.episodes.values()) {
      if (seasons.has(need.season)) continue
      const season = await cachedLookup(
        `seasonDetails|${showId}|${need.season}`,
        () => client.getSeason(showId, need.season),
        parseSeason,
      )
      seasons.set(need.season, season ?? null)
    }

    for (const need of show.episodes.values()) {
      const season = seasons.get(need.season) ?? null
      const episodeName = season?.episodes.find((episode) => episode.episode_number === need.episode)?.name
      const episodeTitle = episodeName === undefined ? undefined : realEpisodeName(episodeName)
      const metadata =
        showMetadata && season ? episodeMetadataFromTmdb(showMetadata, season, need.episode, need.episodeEnd) : null
      for (const fileKey of need.fileKeys) {
        matches.set(fileKey, {
          kind: 'tv',
          title: showTitle,
          year: found.year,
          episodeTitle,
          metadata,
        })
      }
    }

    done += show.fileKeys.length
    onProgress?.({ done, total })
  })

  return matches
}
