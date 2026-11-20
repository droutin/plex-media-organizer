import { link, rm, writeFile } from 'node:fs/promises'
import { isFileExistsError } from '../paths.ts'
import type { MediaMetadata, MovieMetadata, ShowMetadata } from './mediaMetadata.ts'
import { runProcess } from './runProcess.ts'
import { tmdbImageUrl } from './tmdbImages.ts'

export interface ArtworkTarget {
  fileName: string
  url: string
  previewUrl: string
  hidden: boolean
}

export const POSTER_FILE = 'poster.jpg'
const FANART_FILE = 'fanart.jpg'
// Windows Explorer uses folder.jpg as the folder thumbnail; hidden so the folder listing stays clean
const FOLDER_FILE = 'folder.jpg'
export const FOLDER_ART_FILES = [POSTER_FILE, FANART_FILE, FOLDER_FILE] as const
const SPECIALS_SEASON = 0
const TEMPORARY_SUFFIX = '.plexorg-tmp'

export class ArtworkExistsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArtworkExistsError'
  }
}

function artworkTarget(fileName: string, path: string, hidden: boolean): ArtworkTarget {
  return { fileName, url: tmdbImageUrl(path, 'original'), previewUrl: tmdbImageUrl(path, 'w342'), hidden }
}

function folderArtwork(posterPath: string | null, backdropPath: string | null): ArtworkTarget[] {
  const targets: ArtworkTarget[] = []
  if (posterPath !== null) {
    targets.push(artworkTarget(POSTER_FILE, posterPath, false), artworkTarget(FOLDER_FILE, posterPath, true))
  }
  if (backdropPath !== null) {
    targets.push(artworkTarget(FANART_FILE, backdropPath, false))
  }
  return targets
}

export function seasonPosterFileName(season: number): string {
  return season === SPECIALS_SEASON
    ? 'season-specials-poster.jpg'
    : `season${String(season).padStart(2, '0')}-poster.jpg`
}

/** Plex reads a season poster from `Season01.jpg` inside the season folder; null for specials, which Plex reads from the show folder. */
export function plexSeasonPosterFileName(season: number): string | null {
  return season === SPECIALS_SEASON ? null : `Season${String(season).padStart(2, '0')}.jpg`
}

/** Plex reads an episode thumbnail from `<video base name>.jpg` beside the video. */
export function episodeThumbTarget(stillPath: string, videoBaseName: string): ArtworkTarget {
  return artworkTarget(`${videoBaseName}.jpg`, stillPath, false)
}

export function plexSeasonPosterTarget(show: ShowMetadata, season: number): ArtworkTarget | null {
  const fileName = plexSeasonPosterFileName(season)
  const path = show.seasonPosterPaths[season]
  return fileName === null || path === undefined ? null : artworkTarget(fileName, path, false)
}

export function movieArtworkTargets(movie: MovieMetadata): ArtworkTarget[] {
  return folderArtwork(movie.posterPath, movie.backdropPath)
}

export function showArtworkTargets(show: ShowMetadata, seasons: number[]): ArtworkTarget[] {
  const seasonTargets = [...new Set(seasons)]
    .sort((a, b) => a - b)
    .flatMap((season) => {
      const path = show.seasonPosterPaths[season]
      return path === undefined
        ? []
        : [artworkTarget(seasonPosterFileName(season), path, false)]
    })
  return [...folderArtwork(show.posterPath, show.backdropPath), ...seasonTargets]
}

export function coverImageUrl(metadata: MediaMetadata): string | null {
  const path =
    metadata.kind === 'movie'
      ? metadata.posterPath
      : (metadata.show.seasonPosterPaths[metadata.season] ?? metadata.show.posterPath)
  return path === null ? null : tmdbImageUrl(path, 'w500')
}

export async function downloadImage(url: string): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new Error(`Sťahovanie ${url} zlyhalo: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`Sťahovanie ${url} zlyhalo: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export async function saveNewFile(destination: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${destination}${TEMPORARY_SUFFIX}`
  await writeFile(temporary, bytes)
  try {
    // link fails when the target exists; rename would replace it on Windows
    await link(temporary, destination)
  } catch (error) {
    if (isFileExistsError(error)) {
      throw new ArtworkExistsError(`Cieľ už existuje: ${destination}`)
    }
    throw error
  } finally {
    await rm(temporary, { force: true })
  }
}

export async function hideFile(path: string): Promise<void> {
  const result = await runProcess('attrib', ['+h', path])
  if (result.exitCode !== 0) {
    throw new Error(`attrib +h zlyhal: ${(result.stdout || result.stderr).trim()}`)
  }
}
