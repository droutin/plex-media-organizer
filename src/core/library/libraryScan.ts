import { dirname, join, relative, sep } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import { episodeTitleFromName } from '../episodeTitle.ts'
import { FOLDER_ART_FILES, plexSeasonPosterFileName, seasonPosterFileName } from '../metadata/artwork.ts'
import { getYearMatch } from '../naming.ts'
import { guessMovieTitle, parseMovie } from '../parseMovie.ts'
import { parseTvEpisode, type SourceFile } from '../parseTvEpisode.ts'
import { scanSourceFiles, type SourceScan } from '../planBuilder.ts'
import { isSample, VIDEO_EXTENSIONS } from '../videoFiles.ts'
import type {
  EpisodeNode,
  ImageState,
  LibraryScanResult,
  MovieNode,
  NfoState,
  SeasonNode,
  ShowNode,
  UnmatchedNode,
} from './libraryTypes.ts'
import { readNfo } from './nfoReader.ts'

type Warnings = SourceScan['warnings']

interface Listing {
  videos: SourceFile[]
  // Lowercased full paths of every scanned file: Windows paths compare case-insensitively.
  present: Set<string>
  warnings: Warnings
}

const SHOW_NFO_FILE = 'tvshow.nfo'
const TRAILING_YEAR_PATTERN = /\s*\(\d{4}\)$/
const SPECIALS_SEASON = 0
// Only release-style `<name>.sample` files count as samples here; the size threshold of a sample
// word in a title is a config value the library scan does not have.
const NO_SAMPLE_SIZE_THRESHOLD_BYTES = 0

export async function scanShows(root: string, keepQualityTags: boolean): Promise<LibraryScanResult<ShowNode>> {
  const listing = await listLibrary(root)
  if (listing.kind === 'error') return listing
  const warnings = [...listing.warnings]
  const episodesByShow = new Map<string, Array<{ file: SourceFile; season: number; episode: number; episodeEnd: number | null }>>()

  for (const file of listing.videos) {
    const showDirectory = firstFolderUnder(root, file)
    if (showDirectory === null) {
      warnings.push({ path: file.fullPath, reason: 'Epizóda mimo priečinka seriálu' })
      continue
    }
    const parsed = parseTvEpisode(file, root, keepQualityTags)
    if (parsed === null) {
      warnings.push({ path: file.fullPath, reason: 'Epizóda sa nedá rozpoznať z názvu' })
      continue
    }
    const episodes = episodesByShow.get(showDirectory) ?? []
    episodes.push({ file, season: parsed.season, episode: parsed.episode, episodeEnd: parsed.episodeEnd })
    episodesByShow.set(showDirectory, episodes)
  }

  const nodes: ShowNode[] = []
  for (const [directory, episodes] of episodesByShow) {
    const nfoPath = join(directory, SHOW_NFO_FILE)
    const nfo = await nfoIfPresent(listing.present, nfoPath)
    const folderName = relative(root, directory)
    const bySeason = new Map<number, EpisodeNode[]>()
    for (const { file, season, episode, episodeEnd } of episodes) {
      const episodeNfoPath = join(file.directoryName, `${file.baseName}.nfo`)
      const episodeNfo = await nfoIfPresent(listing.present, episodeNfoPath)
      const node: EpisodeNode = {
        kind: 'episode', id: file.fullPath, videoPath: file.fullPath, season, episode, episodeEnd,
        label: titleOf(episodeNfo) ?? episodeTitleFromName(file.baseName), nfo: episodeNfo, nfoPath: episodeNfoPath,
        thumb: imageState(listing.present, file.directoryName, `${file.baseName}.jpg`),
      }
      bySeason.set(season, [...(bySeason.get(season) ?? []), node])
    }
    nodes.push({
      kind: 'show',
      id: directory,
      directory,
      name: titleOf(nfo) ?? withoutYear(folderName),
      year: yearOf(nfo) ?? getYearMatch(folderName)?.year ?? null,
      nfo,
      nfoPath,
      images: FOLDER_ART_FILES.map((fileName) => imageState(listing.present, directory, fileName)),
      seasons: [...bySeason].map(([season, seasonEpisodes]) => seasonNode(listing.present, directory, season, seasonEpisodes)).sort(bySeasonOrder),
    })
  }
  return { kind: 'ok', nodes: nodes.sort(byName), warnings }
}

export async function scanMovies(root: string, keepQualityTags: boolean): Promise<LibraryScanResult<MovieNode>> {
  const listing = await listLibrary(root)
  if (listing.kind === 'error') return listing
  const warnings = [...listing.warnings]
  const videosByFolder = new Map<string, SourceFile[]>()

  for (const file of listing.videos) {
    const directory = firstFolderUnder(root, file)
    if (directory === null) {
      warnings.push({ path: file.fullPath, reason: 'Film mimo vlastného priečinka' })
      continue
    }
    videosByFolder.set(directory, [...(videosByFolder.get(directory) ?? []), file])
  }

  const nodes: MovieNode[] = []
  for (const [directory, files] of videosByFolder) {
    const isExtra = (file: SourceFile): boolean => parseMovie(file, keepQualityTags)?.mediaType === 'MovieExtra'
    const main = files.filter((file) => !isExtra(file) && !isSample(file, NO_SAMPLE_SIZE_THRESHOLD_BYTES))
    const extras = files.filter(isExtra)
    const videos: MovieNode['videos'] = []
    for (const file of main) {
      const nfoPath = join(file.directoryName, `${file.baseName}.nfo`)
      videos.push({ path: file.fullPath, nfo: await nfoIfPresent(listing.present, nfoPath), nfoPath })
    }
    const folderName = relative(root, directory)
    const firstNfo = videos.map((video) => video.nfo).find((nfo) => titleOf(nfo) !== null) ?? { kind: 'missing' as const }
    nodes.push({
      kind: 'movie',
      id: directory,
      directory,
      name: titleOf(firstNfo) ?? withoutYear(folderName),
      year: yearOf(firstNfo) ?? getYearMatch(folderName)?.year ?? null,
      videos,
      extras: extras.map((file) => file.fullPath),
      images: FOLDER_ART_FILES.map((fileName) => imageState(listing.present, directory, fileName)),
    })
  }
  return { kind: 'ok', nodes: nodes.sort(byName), warnings }
}

export async function scanUnmatched(root: string, contentType: ResolvedConfig['contentType']): Promise<LibraryScanResult<UnmatchedNode>> {
  const listing = await listLibrary(root)
  if (listing.kind === 'error') return listing
  const nodes = listing.videos
    .map((file): UnmatchedNode => {
      const guess = guessMovieTitle(file)
      return {
        kind: 'unmatched', id: file.fullPath, path: file.fullPath, sizeBytes: file.sizeBytes,
        reason: unmatchedReason(file, contentType), titleGuess: guess === 'Unknown' ? '' : guess,
      }
    })
    .sort((a, b) => a.path.localeCompare(b.path, 'sk'))
  return { kind: 'ok', nodes, warnings: listing.warnings }
}

function unmatchedReason(file: SourceFile, contentType: ResolvedConfig['contentType']): UnmatchedNode['reason'] {
  // the user moves the file back alone, so the name of the folder it lies in must not count
  const alone = { ...file, directoryName: '' }
  const isEpisode = parseTvEpisode(alone, '', false) !== null
  const isMovie = parseMovie(alone, false) !== null
  if (!isEpisode && !isMovie) return 'noPattern'
  switch (contentType) {
    case 'Auto':
      return 'recognized'
    case 'Movies':
      return isMovie ? 'recognized' : 'otherType'
    case 'TV':
      return isEpisode ? 'recognized' : 'otherType'
  }
}

async function listLibrary(root: string): Promise<({ kind: 'ok' } & Listing) | { kind: 'error'; reason: string }> {
  let scan: SourceScan
  try {
    scan = await scanSourceFiles(root)
  } catch (error) {
    return { kind: 'error', reason: `Priečinok sa nedá prečítať: ${root} (${String(error)})` }
  }
  return {
    kind: 'ok',
    videos: scan.files.filter((file) => VIDEO_EXTENSIONS.has(file.extension)),
    present: new Set(scan.files.map((file) => file.fullPath.toLowerCase())),
    warnings: scan.warnings,
  }
}

function firstFolderUnder(root: string, file: SourceFile): string | null {
  const [first, ...rest] = relative(root, file.fullPath).split(sep)
  return first !== undefined && rest.length > 0 ? join(root, first) : null
}

async function nfoIfPresent(present: Set<string>, path: string): Promise<NfoState> {
  return present.has(path.toLowerCase()) ? readNfo(path) : { kind: 'missing' }
}

function imageState(present: Set<string>, directory: string, fileName: string): ImageState {
  const path = join(directory, fileName)
  return { fileName, path, present: present.has(path.toLowerCase()) }
}

function seasonNode(present: Set<string>, showDirectory: string, season: number, episodes: EpisodeNode[]): SeasonNode {
  const [firstEpisode] = episodes
  const plexFileName = plexSeasonPosterFileName(season)
  return {
    kind: 'season',
    id: `${showDirectory}|${season}`,
    season,
    poster: imageState(present, showDirectory, seasonPosterFileName(season)),
    plexPoster: plexFileName === null || firstEpisode === undefined ? null : imageState(present, dirname(firstEpisode.videoPath), plexFileName),
    episodes: episodes.sort((a, b) => a.episode - b.episode || a.videoPath.localeCompare(b.videoPath, 'sk')),
  }
}

function bySeasonOrder(a: SeasonNode, b: SeasonNode): number {
  if (a.season === SPECIALS_SEASON) return b.season === SPECIALS_SEASON ? 0 : 1
  if (b.season === SPECIALS_SEASON) return -1
  return a.season - b.season
}

function byName(a: { name: string }, b: { name: string }): number {
  return a.name.localeCompare(b.name, 'sk')
}

// The year is shown in its own column, so a folder name `Title (1999)` must not repeat it.
function withoutYear(folderName: string): string {
  return folderName.replace(TRAILING_YEAR_PATTERN, '')
}

function titleOf(nfo: NfoState): string | null {
  return nfo.kind === 'read' ? nfo.title : null
}

function yearOf(nfo: NfoState): number | null {
  return nfo.kind === 'read' ? nfo.year : null
}
