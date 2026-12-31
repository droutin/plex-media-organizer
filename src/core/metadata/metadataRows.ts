import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import type { SourceFile } from '../parseTvEpisode.ts'
import type { MetadataPayload, NfoPayload, OverwriteMode, PlanRow, RunMode } from '../types.ts'
import {
  coverImageUrl,
  episodeThumbTarget,
  movieArtworkTargets,
  plexSeasonPosterTarget,
  seasonPosterFileName,
  showArtworkTargets,
  type ArtworkTarget,
} from './artwork.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { buildEpisodeNfo, buildMovieNfo, buildTvShowNfo, TVSHOW_NFO_FILE } from './kodiNfo.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'
import type { MediaMetadata, ShowMetadata } from './mediaMetadata.ts'
import type { MetadataEnvironment } from './metadataEnvironment.ts'
import { mp4PropertyValues } from './windowsPropertyStore.ts'

export interface MetadataVideo {
  source: SourceFile
  targetPath: string
  showDirectory: string | null
  mediaType: 'Movie' | 'TV'
  confidence: 'High' | 'Medium'
  metadata: MediaMetadata
}

/** The show folders and seasons whose every scanned episode a library selection holds; show-level files are replaced only for these. */
export interface WholeNodes {
  /** Show directories. */
  fullShows: ReadonlySet<string>
  /** `${showDirectory}|${season}` keys. */
  fullSeasons: ReadonlySet<string>
}

export interface MetadataRowsInput {
  videos: MetadataVideo[]
  config: ResolvedConfig
  context: { runId: string; timestamp: string; mode: RunMode }
  environment: MetadataEnvironment
  destinationExists: (path: string) => boolean
  plannedTargets: Set<string>
  overwrite: OverwriteMode
  /** Set when the videos are a selection of a library; without it show-level files follow `overwrite` as is. */
  wholeNodes?: WholeNodes
}

type RowDraft = Omit<PlanRow, 'runId' | 'timestamp' | 'mode'> & { payload: MetadataPayload }

interface ArtworkFolder {
  directory: string
  video: MetadataVideo
  videos: MetadataVideo[]
  targets: ArtworkTarget[]
  /** Seasons of the show whose posters are among the targets; empty for a movie folder. */
  seasons: number[]
}

const MATROSKA_EXTENSIONS: ReadonlySet<string> = new Set(['.mkv'])
export const MP4_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v'])
const BYTES_PER_GIGABYTE = 1024 ** 3
const OVERWRITE_ALL_REASON = 'Prepíše sa (pôvodný ide do zálohy).'

function tagRows(video: MetadataVideo, config: ResolvedConfig, environment: MetadataEnvironment): RowDraft[] {
  const extension = extname(video.targetPath).toLowerCase()
  const fields = buildExplorerFields(video.metadata)
  const base = {
    action: 'WriteTags' as const,
    mediaType: video.mediaType,
    source: video.source.fullPath,
    destination: video.targetPath,
    confidence: video.confidence,
    videoSources: [video.source.fullPath],
  }

  if (MATROSKA_EXTENSIONS.has(extension)) {
    const payload: MetadataPayload = {
      kind: 'matroskaTags',
      segmentTitle: fields.title,
      tagsXml: buildMatroskaTagsXml(video.metadata, fields),
      coverUrl: config.embedCoverArt ? coverImageUrl(video.metadata) : null,
      fields,
    }
    if (!environment.mkvToolNixAvailable) {
      return [
        {
          ...base,
          payload,
          status: 'NeedsReview',
          reason: `MKVToolNix sa nenašiel v ${config.mkvToolNixPath} (winget install MoritzBunkus.MKVToolNix).`,
        },
      ]
    }
    const icarosNote =
      environment.mkvPropertyHandler === 'icaros' ? '' : ' Explorer ukáže len Title — nainštaluj a aktivuj Icaros.'
    return [{ ...base, payload, status: 'Planned', reason: `Tagy do MKV: ${fields.title}.${icarosNote}` }]
  }

  if (MP4_EXTENSIONS.has(extension)) {
    const payload: MetadataPayload = {
      kind: 'mp4Properties',
      values: mp4PropertyValues(fields),
      expectedTitle: fields.title,
      fields,
    }
    const rewriteNote = environment.isMoovBeforeMdat(video.source.fullPath)
      ? ` Windows prepíše celý súbor (${(video.source.sizeBytes / BYTES_PER_GIGABYTE).toFixed(1)} GB).`
      : ''
    return [{ ...base, payload, status: 'Planned', reason: `Tagy do MP4: ${fields.title}.${rewriteNote}` }]
  }

  return []
}

function nfoDraft(
  input: MetadataRowsInput,
  video: MetadataVideo,
  videos: MetadataVideo[],
  source: string,
  nfoPath: string,
  payload: NfoPayload,
  mode: OverwriteMode,
): RowDraft {
  const base = {
    action: 'WriteNfo' as const,
    mediaType: video.mediaType,
    source,
    destination: nfoPath,
    confidence: video.confidence,
    payload,
    videoSources: videos.map((owner) => owner.source.fullPath),
  }
  const key = nfoPath.toLowerCase()
  if (input.plannedTargets.has(key)) {
    return { ...base, status: 'Conflict', reason: 'Cieľový .nfo plánuje iný riadok (napr. .nfo z release); nič sa neprepíše.' }
  }
  const exists = input.destinationExists(nfoPath)
  if (!exists) {
    input.plannedTargets.add(key)
    return { ...base, status: 'Planned', reason: 'Kodi/Plex NFO.' }
  }
  const isOwn = input.environment.isPlexmoNfo(nfoPath)
  switch (mode) {
    case 'none':
      return { ...base, status: 'Skipped', reason: 'Už existuje.' }
    case 'own':
      if (!isOwn) return { ...base, status: 'Skipped', reason: 'Cudzí .nfo; neprepíše sa.' }
      input.plannedTargets.add(key)
      return { ...base, payload: { ...payload, overwrite: 'own' }, status: 'Planned', reason: 'Obnoví .nfo od plexmo.' }
    case 'all':
      input.plannedTargets.add(key)
      return { ...base, payload: { ...payload, overwrite: 'any' }, status: 'Planned', reason: OVERWRITE_ALL_REASON }
  }
}

/** The mode for a file shared by a whole show (`season` null) or season; a selection that is not the whole node never replaces it. */
function showWideMode(input: MetadataRowsInput, showDirectory: string, season: number | null): OverwriteMode {
  const { overwrite, wholeNodes } = input
  if (overwrite !== 'all' || wholeNodes === undefined) return overwrite
  const [nodes, key] =
    season === null ? [wholeNodes.fullShows, showDirectory] : [wholeNodes.fullSeasons, `${showDirectory}|${season}`]
  const wanted = key.toLowerCase()
  return [...nodes].some((node) => node.toLowerCase() === wanted) ? 'all' : 'none'
}

function videoNfoPath(video: MetadataVideo): string {
  return join(dirname(video.targetPath), `${basename(video.targetPath, extname(video.targetPath))}.nfo`)
}

function nfoRows(input: MetadataRowsInput): RowDraft[] {
  const videoDrafts: RowDraft[] = []
  const shows = new Map<string, { directory: string; video: MetadataVideo; videos: MetadataVideo[]; show: ShowMetadata }>()
  for (const video of input.videos) {
    const nfoPath = videoNfoPath(video)
    const content = video.metadata.kind === 'movie' ? buildMovieNfo(video.metadata) : buildEpisodeNfo(video.metadata)
    videoDrafts.push(
      nfoDraft(
        input,
        video,
        [video],
        video.source.fullPath,
        nfoPath,
        { kind: 'nfo', content, videoPath: video.targetPath, overwrite: 'no' },
        input.overwrite,
      ),
    )
    if (video.metadata.kind === 'episode' && video.showDirectory !== null) {
      const key = video.showDirectory.toLowerCase()
      const entry = shows.get(key)
      if (entry === undefined) shows.set(key, { directory: video.showDirectory, video, videos: [video], show: video.metadata.show })
      else entry.videos.push(video)
    }
  }
  const showDrafts = [...shows.values()].map(({ directory, video, videos, show }) =>
    nfoDraft(
      input,
      video,
      videos,
      directory,
      join(directory, TVSHOW_NFO_FILE),
      { kind: 'nfo', content: buildTvShowNfo(show), videoPath: null, overwrite: 'no' },
      showWideMode(input, directory, null),
    ),
  )
  return [...videoDrafts, ...showDrafts]
}

function artworkFolders(videos: MetadataVideo[]): ArtworkFolder[] {
  const seasonsByShow = new Map<string, number[]>()
  for (const video of videos) {
    if (video.metadata.kind !== 'episode' || video.showDirectory === null) continue
    const key = video.showDirectory.toLowerCase()
    seasonsByShow.set(key, [...(seasonsByShow.get(key) ?? []), video.metadata.season])
  }

  const folders = new Map<string, ArtworkFolder>()
  for (const video of videos) {
    if (video.metadata.kind === 'movie') {
      const directory = dirname(video.targetPath)
      const key = directory.toLowerCase()
      const folder = folders.get(key)
      if (folder === undefined) folders.set(key, { directory, video, videos: [video], targets: movieArtworkTargets(video.metadata), seasons: [] })
      else folder.videos.push(video)
    } else if (video.showDirectory !== null) {
      const key = video.showDirectory.toLowerCase()
      const folder = folders.get(key)
      if (folder === undefined) {
        const seasons = seasonsByShow.get(key) ?? []
        const targets = showArtworkTargets(video.metadata.show, seasons)
        folders.set(key, { directory: video.showDirectory, video, videos: [video], targets, seasons })
      } else folder.videos.push(video)
    }
  }
  return [...folders.values()]
}

function artworkRows(input: MetadataRowsInput): RowDraft[] {
  const folders = artworkFolders(input.videos)
  const folderRows = folders.flatMap(({ directory, video, videos, targets, seasons }) =>
    targets.map((target) => artworkDraft(input, { directory, target, video, owners: videos, mode: artworkMode(input, video, directory, seasons, target) })),
  )
  return [...folderRows, ...plexSeasonPosterRows(input, folders), ...episodeThumbRows(input)]
}

/** `Season{NN}.jpg` inside each season folder, replaced only when its whole season is selected like the Kodi season poster. */
function plexSeasonPosterRows(input: MetadataRowsInput, folders: ArtworkFolder[]): RowDraft[] {
  return folders.flatMap(({ directory, video, videos, seasons }) => {
    const { metadata } = video
    if (metadata.kind !== 'episode') return []
    return [...new Set(seasons)]
      .sort((a, b) => a - b)
      .flatMap((season) => {
        const target = plexSeasonPosterTarget(metadata.show, season)
        const owners = videos.filter((owner) => owner.metadata.kind === 'episode' && owner.metadata.season === season)
        const [first] = owners
        if (target === null || first === undefined) return []
        return [artworkDraft(input, { directory: dirname(first.targetPath), target, video, owners, mode: showWideMode(input, directory, season) })]
      })
  })
}

function episodeThumbRows(input: MetadataRowsInput): RowDraft[] {
  return input.videos.flatMap((video) => {
    const { metadata } = video
    if (metadata.kind !== 'episode') return []
    const stillPath = metadata.episodes.find((details) => details.stillPath !== null)?.stillPath
    if (stillPath === undefined || stillPath === null) return []
    const target = episodeThumbTarget(stillPath, basename(video.targetPath, extname(video.targetPath)))
    return [artworkDraft(input, { directory: dirname(video.targetPath), target, video, owners: [video], mode: input.overwrite })]
  })
}

interface ArtworkRowSpec {
  /** The folder the file lands in. */
  directory: string
  target: ArtworkTarget
  video: MetadataVideo
  owners: MetadataVideo[]
  /** Decides an already existing file: only `all` replaces it. */
  mode: OverwriteMode
}

function artworkDraft(input: MetadataRowsInput, { directory, target, video, owners, mode }: ArtworkRowSpec): RowDraft {
  const destination = join(directory, target.fileName)
  const key = destination.toLowerCase()
  const base = {
    action: 'SaveArtwork' as const,
    mediaType: video.mediaType,
    source: directory,
    destination,
    confidence: video.confidence,
    videoSources: owners.map((owner) => owner.source.fullPath),
    payload: { kind: 'artwork' as const, url: target.url, previewUrl: target.previewUrl, hidden: target.hidden, overwrite: false },
  }
  if (input.plannedTargets.has(key)) return { ...base, status: 'Skipped', reason: 'Už existuje.' }
  if (!input.destinationExists(destination)) {
    input.plannedTargets.add(key)
    return { ...base, status: 'Planned', reason: `Obrázok z TMDb: ${target.fileName}` }
  }
  if (mode !== 'all') return { ...base, status: 'Skipped', reason: 'Už existuje.' }
  input.plannedTargets.add(key)
  return { ...base, payload: { ...base.payload, overwrite: true }, status: 'Planned', reason: OVERWRITE_ALL_REASON }
}

function artworkMode(
  input: MetadataRowsInput,
  video: MetadataVideo,
  directory: string,
  seasons: number[],
  target: ArtworkTarget,
): OverwriteMode {
  switch (video.metadata.kind) {
    case 'movie':
      return input.overwrite
    case 'episode': {
      const season = seasons.find((candidate) => seasonPosterFileName(candidate) === target.fileName)
      return showWideMode(input, directory, season ?? null)
    }
  }
}

export function buildMetadataRows(input: MetadataRowsInput): PlanRow[] {
  const { videos, config, context, environment } = input
  const taggable = input.overwrite === 'none' ? videos.filter((video) => !input.destinationExists(videoNfoPath(video))) : videos
  const drafts: RowDraft[] = [
    ...(config.writeFileTags ? taggable.flatMap((video) => tagRows(video, config, environment)) : []),
    ...(config.writeNfo ? nfoRows(input) : []),
    ...(config.downloadArtwork ? artworkRows(input) : []),
  ]
  return drafts.map((draft) => ({ ...context, ...draft }))
}
