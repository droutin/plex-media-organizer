import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { fileKeyOf, showFolderTitle } from './enrichment.ts'
import { episodeMetadataFromTmdb, movieMetadataFromTmdb, showMetadataFromTmdb, yearFromDate } from './metadata/mediaMetadata.ts'
import type { MetadataEnvironment } from './metadata/metadataEnvironment.ts'
import { getYearMatch } from './naming.ts'
import { samePath } from './paths.ts'
import { closestVideoName, computePlan, scanSourceFiles, SUBTITLE_EXTENSIONS, type SourceFile } from './planBuilder.ts'
import type { TmdbClient } from './tmdbClient.ts'
import { realEpisodeName } from './tmdbSchemas.ts'
import type { PlanRow, TmdbMatch } from './types.ts'
import { VIDEO_EXTENSIONS } from './videoFiles.ts'

/** An unrecognized video and the TMDb movie or episode the user says it is; `query` is the text that found the show. */
export interface Assignment {
  video: string
  media:
    | { kind: 'movie'; tmdbId: number }
    | { kind: 'episode'; tmdbId: number; season: number; episode: number; query: string }
}

/** A movie or a show TMDb found; `originalTitle` is null for a movie, whose search does not return it. */
export interface TmdbTitle {
  id: number
  title: string
  originalTitle: string | null
  year: number | null
}

/** The plan of one assigned video, the video's own row first. */
export interface AssignPlan {
  kind: 'plan'
  /** Empty when the video is no longer in the unmatched folder. */
  rows: PlanRow[]
  /** Episodes of the chosen season; null for a movie. */
  episodeCount: number | null
  /** Null for a movie and for an episode TMDb has no name for. */
  episodeName: string | null
}

/** Why TMDb has not enough to name the video. */
export type AssignRefusal = { kind: 'notFound' } | { kind: 'noYear' } | { kind: 'noSeason' } | { kind: 'noEpisode'; episodeCount: number }

export interface AssignLookup {
  client: TmdbClient
  /** Undefined when the settings write no metadata. */
  metadataEnvironment: MetadataEnvironment | undefined
  /** The name of the folder the show already has in the library. */
  showFolder: string | null
}

export async function searchTmdbTitles(kind: Assignment['media']['kind'], query: string, client: TmdbClient): Promise<TmdbTitle[]> {
  switch (kind) {
    case 'movie':
      return (await client.searchMovie(query, null)).map(({ id, title, releaseYear }) => ({ id, title, originalTitle: null, year: releaseYear }))
    case 'episode':
      return (await client.searchTv(query)).map(({ id, name, originalName, firstAirYear }) => ({
        id,
        title: name,
        originalTitle: originalName,
        year: firstAirYear,
      }))
  }
}

/** Plans the move of one unrecognized video; a TMDb failure rejects, so it is never taken for a missing title. */
export async function buildAssignPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  { video, media }: Assignment,
  lookup: AssignLookup,
): Promise<AssignPlan | AssignRefusal> {
  const found = await findMatch(media, lookup)
  if (found.kind !== 'found') return found
  const { match, episodeCount, episodeName } = found
  const { files } = await scanSourceFiles(config.unmatchedPath)
  const neighbours = files.filter((file) => samePath(file.directoryName, dirname(video)))
  const videos = neighbours.filter((file) => samePath(file.fullPath, video))
  const rows = computePlan({
    allFiles: [...videos, ...videos.flatMap((file) => companionsOf(file, neighbours))],
    config: {
      ...config,
      sourcePath: config.unmatchedPath,
      contentType: media.kind === 'movie' ? 'Movies' : 'TV',
      skipSamples: false,
      moveUnmatched: false,
    },
    runId,
    timestamp,
    mode: 'Assign',
    destinationExists: existsSync,
    scope: 'organize',
    tmdbMatches: new Map(videos.map((file) => [fileKeyOf(file), match])),
    metadataEnvironment: lookup.metadataEnvironment,
    overwrite: 'own',
  })
  return { kind: 'plan', rows, episodeCount, episodeName }
}

type Found = { kind: 'found'; match: TmdbMatch } & Pick<AssignPlan, 'episodeCount' | 'episodeName'>

async function findMatch(media: Assignment['media'], { client, showFolder }: AssignLookup): Promise<Found | AssignRefusal> {
  switch (media.kind) {
    case 'movie': {
      const details = await client.getMovieDetails(media.tmdbId)
      if (details === null) return { kind: 'notFound' }
      const year = yearFromDate(details.release_date)
      if (year === null) return { kind: 'noYear' }
      const match: TmdbMatch = { kind: 'movie', isAssigned: true, title: details.title, year, metadata: movieMetadataFromTmdb(details) }
      return { kind: 'found', match, episodeCount: null, episodeName: null }
    }
    case 'episode': {
      const details = await client.getTvDetails(media.tmdbId)
      if (details === null) return { kind: 'notFound' }
      const season = await client.getSeason(media.tmdbId, media.season)
      if (season === null) return { kind: 'noSeason' }
      const episodeCount = season.episodes.length
      const episode = season.episodes.find((candidate) => candidate.episode_number === media.episode)
      if (episode === undefined) return { kind: 'noEpisode', episodeCount }
      const wantedTitle = showFolder === null ? media.query : withoutYear(showFolder)
      const title = showFolderTitle({ name: details.name, originalName: details.original_name }, wantedTitle)
      const episodeTitle = realEpisodeName(episode.name)
      const match: TmdbMatch = {
        kind: 'tv',
        isAssigned: true,
        title,
        year: yearFromDate(details.first_air_date),
        episodeTitle,
        numbers: { season: media.season, episode: media.episode },
        folderName: showFolder ?? undefined,
        metadata: episodeMetadataFromTmdb({ ...showMetadataFromTmdb(details), title }, season, media.episode, null),
      }
      return { kind: 'found', match, episodeCount, episodeName: episodeTitle ?? null }
    }
  }
}

function withoutYear(folderName: string): string {
  return folderName.slice(0, getYearMatch(folderName)?.index)
}

// `Film-2.srt` continues the name of `Film.mkv` too, but it belongs to the `Film-2.mkv` next to it
function companionsOf(video: SourceFile, neighbours: SourceFile[]): SourceFile[] {
  const videoName = video.baseName.toLowerCase()
  return neighbours.filter((file) => {
    if (VIDEO_EXTENSIONS.has(file.extension)) return false
    const owner = SUBTITLE_EXTENSIONS.has(file.extension) ? closestVideoName(file, neighbours) : file.baseName.toLowerCase()
    return owner === videoName
  })
}
