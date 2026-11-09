import type { ResolvedConfig } from './config.ts'
import { metadataOutputsEnabled } from './config.ts'
import { episodeMetadataFromTmdb, movieMetadataFromTmdb, showMetadataFromTmdb } from './metadata/mediaMetadata.ts'
import { guessMovieTitle, parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { TmdbNetworkError, type TmdbClient, type TmdbMovieResult, type TmdbTvResult } from './tmdbClient.ts'
import type { TmdbCache } from './tmdbCache.ts'
import { realEpisodeName, type TmdbSeason } from './tmdbSchemas.ts'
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

function fileKeyOf(file: SourceFile): string {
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

function isOriginalTitleOf(result: TmdbTvResult, fileTitle: string): boolean {
  return comparableTitle(result.originalName) === comparableTitle(fileTitle)
}

// Shows like The Traitors or SuperStar exist in many countries under one English name.
// The file names the version it holds, so its title decides among results of the same year.
function pickTvMatch(results: TmdbTvResult[], fileTitle: string, year: number | null): TmdbTvResult | undefined {
  const sameYear = year === null ? [] : results.filter((result) => result.firstAirYear === year)
  const candidates = sameYear.length > 0 ? sameYear : results
  return candidates.find((result) => isOriginalTitleOf(result, fileTitle)) ?? candidates[0]
}

function showFolderTitle(match: TmdbTvResult, fileTitle: string): string {
  return isOriginalTitleOf(match, fileTitle) ? match.originalName : match.name
}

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
  fileKeys: string[]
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
  fileKeys: string[]
  episodes: Map<string, EpisodeNeed>
}

export async function matchFilesOnTmdb(
  files: SourceFile[],
  config: ResolvedConfig,
  client: TmdbClient,
  cache: TmdbCache,
  onProgress?: (progress: EnrichmentProgress) => void,
): Promise<Map<string, TmdbMatch>> {
  const candidateFiles = selectCandidateVideoFiles(files, config)

  const fileSeeds: Array<{ fileKey: string; seed: Seed }> = []
  for (const file of candidateFiles) {
    const seed = computeSeed(file, config)
    if (seed) fileSeeds.push({ fileKey: fileKeyOf(file), seed })
  }

  const movieGroups = new Map<string, MovieGroup>()
  const tvGroups = new Map<string, TvGroup>()

  for (const { fileKey, seed } of fileSeeds) {
    if (seed.kind === 'movie') {
      const groupKey = `${seed.title.toLowerCase()}|${seed.year ?? ''}`
      let group = movieGroups.get(groupKey)
      if (!group) {
        group = { title: seed.title, year: seed.year, fileKeys: [] }
        movieGroups.set(groupKey, group)
      }
      group.fileKeys.push(fileKey)
    } else {
      const showKey = seed.title.toLowerCase()
      let show = tvGroups.get(showKey)
      if (!show) {
        show = { title: seed.title, year: seed.year, fileKeys: [], episodes: new Map() }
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

  async function cachedLookup<T>(key: string, fetchFn: () => Promise<T>): Promise<T | undefined> {
    const cached = cache.get(key) as T | undefined
    if (cached !== undefined) return cached
    const fetched = await withCircuitBreaker(fetchFn)
    if (fetched !== undefined) cache.set(key, fetched)
    return fetched
  }

  await runWithConcurrency([...movieGroups.values()], 4, async (group) => {
    const results =
      (await cachedLookup(`movie|${group.title.toLowerCase()}|${group.year ?? ''}`, () =>
        client.searchMovie(group.title, group.year),
      )) ?? []
    const match = pickMovieMatch(results, group.year)
    if (match && match.releaseYear !== null) {
      const details = wantMetadata
        ? await cachedLookup(`movieDetails|${match.id}`, () => client.getMovieDetails(match.id))
        : undefined
      const metadata = details ? movieMetadataFromTmdb(details) : null
      for (const fileKey of group.fileKeys) {
        matches.set(fileKey, { kind: 'movie', title: match.title, year: match.releaseYear, metadata })
      }
    }

    done += group.fileKeys.length
    onProgress?.({ done, total })
  })

  await runWithConcurrency([...tvGroups.values()], 4, async (show) => {
    // tvSearch, not tv: entries cached before originalName existed lack it and would never match a file title.
    const results =
      (await cachedLookup(`tvSearch|${show.title.toLowerCase()}`, () => client.searchTv(show.title))) ?? []
    const match = pickTvMatch(results, show.title, show.year)
    if (!match) {
      done += show.fileKeys.length
      onProgress?.({ done, total })
      return
    }

    const showDetails = wantMetadata
      ? await cachedLookup(`tvDetails|${match.id}`, () => client.getTvDetails(match.id))
      : undefined
    const showTitle = showFolderTitle(match, show.title)
    const showMetadata = showDetails ? { ...showMetadataFromTmdb(showDetails), title: showTitle } : null

    const seasons = new Map<number, TmdbSeason | null>()
    for (const need of show.episodes.values()) {
      if (seasons.has(need.season)) continue
      const season = await cachedLookup(`seasonDetails|${match.id}|${need.season}`, () =>
        client.getSeason(match.id, need.season),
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
          year: match.firstAirYear,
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
