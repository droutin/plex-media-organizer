import { existsSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { metadataOutputsEnabled, onlineLookupEnabled } from './config.ts'
import { parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { samePath } from './paths.ts'
import { isExcluded, isSample, VIDEO_EXTENSIONS } from './videoFiles.ts'
import type { EnrichmentProgress, OverwriteMode, PlanRow, PlanScope, RunMode, TmdbMatch } from './types.ts'
import { matchFilesOnTmdb } from './enrichment.ts'
import { createTmdbClient, type TmdbClient } from './tmdbClient.ts'
import { openTmdbCache, type TmdbCache } from './tmdbCache.ts'
import { buildMetadataRows, type MetadataVideo, type WholeNodes } from './metadata/metadataRows.ts'
import { detectMetadataEnvironment, type MetadataEnvironment } from './metadata/metadataEnvironment.ts'
import type { MediaMetadata } from './metadata/mediaMetadata.ts'

export type { SourceFile } from './parseTvEpisode.ts'

export const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi'])
const SIDECAR_SEPARATORS = new Set(['.', '-'])
const EXACT_SIDECAR_EXTENSIONS = new Set(['.nfo', '.xml', '.jpg', '.jpeg', '.png'])

export interface SourceScan {
  files: SourceFile[]
  warnings: Array<{ path: string; reason: string }>
}

export async function scanSourceFiles(
  sourcePath: string,
  signal?: AbortSignal,
  checkpoint?: () => Promise<void>,
): Promise<SourceScan> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const files: SourceFile[] = []
  const warnings: SourceScan['warnings'] = []
  for (const relativePath of relativePaths) {
    if (checkpoint) await checkpoint()
    signal?.throwIfAborted()
    const fullPath = join(sourcePath, relativePath)
    let fileStat: Stats
    try {
      fileStat = await stat(fullPath)
    } catch (error) {
      warnings.push({ path: fullPath, reason: `Súbor sa nedá prečítať: ${fullPath} (${String(error)})` })
      continue
    }
    if (!fileStat.isFile()) continue
    const ext = extname(fullPath).toLowerCase()
    files.push({
      fullPath,
      directoryName: dirname(fullPath),
      baseName: basename(fullPath, ext),
      extension: ext,
      sizeBytes: fileStat.size,
    })
  }
  return { files, warnings }
}

function warningRows(warnings: SourceScan['warnings'], runId: string, timestamp: string, mode: RunMode): PlanRow[] {
  return warnings.map(({ path, reason }) => ({
    runId, timestamp, mode, action: 'Review', mediaType: 'Unknown', source: path,
    destination: '', status: 'NeedsReview', confidence: '', reason,
  }))
}

function groupByDirectory(files: SourceFile[]): Map<string, SourceFile[]> {
  const map = new Map<string, SourceFile[]>()
  for (const file of files) {
    const key = file.directoryName.toLowerCase()
    const list = map.get(key)
    if (list) list.push(file)
    else map.set(key, [file])
  }
  return map
}

interface MappingEntry {
  original: SourceFile
  targetPath: string
  targetDirectory: string
  targetBaseName: string
  mediaType: 'Movie' | 'MovieExtra' | 'TV'
  confidence: 'High' | 'Medium'
  metadata: MediaMetadata | null
  showDirectory: string | null
}

export interface ComputePlanInput {
  allFiles: SourceFile[]
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  destinationExists: (path: string) => boolean
  scope: PlanScope
  tmdbMatches?: Map<string, TmdbMatch>
  metadataEnvironment?: MetadataEnvironment
  overwrite: OverwriteMode
  wholeNodes?: WholeNodes
}

const METADATA_MISSING_NOTE = 'Metadáta z TMDb nedostupné.'

function joinReason(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ')
}

function showDirectoryInLibrary(file: SourceFile, libraryRoot: string): string | null {
  const relativeDirectory = relative(libraryRoot, file.directoryName)
  if (relativeDirectory === '' || relativeDirectory.startsWith('..') || isAbsolute(relativeDirectory)) return null
  const [first] = relativeDirectory.split(sep)
  return first ? join(libraryRoot, first) : null
}

export function computePlan(input: ComputePlanInput): PlanRow[] {
  const { allFiles, config, runId, timestamp, mode, destinationExists, scope, tmdbMatches, metadataEnvironment, overwrite, wholeNodes } = input
  const plan: PlanRow[] = []
  const mapping = new Map<string, MappingEntry>()
  const plannedTargets = new Set<string>()
  const filesByDirectory = groupByDirectory(allFiles)

  // an assigned video is chosen by hand, also when the unmatched folder lies inside the library
  const excludedRoots =
    mode === 'Assign' ? [] : [config.moviesPath, config.tvShowsPath, config.unmatchedPath].filter((path) => path !== '')

  const videoFiles = allFiles.filter(
    (file) => VIDEO_EXTENSIONS.has(file.extension) && !isExcluded(file, excludedRoots, config.sourcePath),
  )
  const sampleThresholdBytes = config.minimumVideoSizeMB * 1024 * 1024

  for (const file of videoFiles) {
    if (config.skipSamples && isSample(file, sampleThresholdBytes)) {
      plan.push({
        runId, timestamp, mode, action: 'Skip', mediaType: 'Unknown',
        source: file.fullPath, destination: '', status: 'Skipped',
        reason: 'Sample súbor; nepresúva sa.', confidence: 'High',
      })
      continue
    }

    const match = tmdbMatches?.get(`${file.directoryName}|${file.baseName}`.toLowerCase())

    let parsed = null
    if (config.contentType === 'TV' || config.contentType === 'Auto') {
      parsed = parseTvEpisode(file, config.sourcePath, config.keepQualityTags, match?.kind === 'tv' ? match : undefined)
    }
    if (!parsed && (config.contentType === 'Movies' || config.contentType === 'Auto')) {
      const movieOverride = match?.kind === 'movie' ? { title: match.title, year: match.year } : undefined
      parsed = parseMovie(file, config.keepQualityTags, movieOverride)
    }

    if (!parsed) {
      let destination = ''
      let status: PlanRow['status'] = 'NeedsReview'
      let reason = 'Nenašiel sa bezpečný vzor: film potrebuje rok; seriál potrebuje SxxEyy alebo 1x02.'
      const moveUnmatched = scope === 'organize' && config.moveUnmatched

      if (moveUnmatched) {
        destination = join(config.unmatchedPath, 'Unmatched', file.baseName + file.extension)
        status = 'Planned'
        reason += ' Súbor bude presunutý do Unmatched.'
      }

      plan.push({
        runId, timestamp, mode, action: moveUnmatched ? 'MoveUnmatched' : 'Review',
        mediaType: 'Unknown', source: file.fullPath, destination, status,
        confidence: 'Low', reason,
      })
      continue
    }

    const metadata = match?.metadata ?? null
    const metadataNote =
      metadataEnvironment !== undefined && parsed.mediaType !== 'MovieExtra' && match !== undefined && metadata === null
        ? METADATA_MISSING_NOTE
        : ''
    const episodeField: Pick<PlanRow, 'episode'> =
      parsed.mediaType === 'TV'
        ? { episode: { show: parsed.folderName, season: parsed.season, episode: parsed.episode, episodeEnd: parsed.episodeEnd } }
        : {}
    const organizeShowDirectory = parsed.mediaType === 'TV' ? join(config.tvShowsPath, parsed.folderName) : null

    const targetDirectory =
      parsed.mediaType === 'TV'
        ? join(config.tvShowsPath, parsed.folderName, parsed.seasonFolder)
        : join(config.moviesPath, parsed.folderName)
    const targetPath = join(targetDirectory, parsed.targetBaseName + file.extension)

    if (scope === 'tagInPlace') {
      const inPlace = samePath(file.fullPath, targetPath)
      plan.push({
        runId, timestamp, mode,
        action: inPlace ? 'None' : 'Review',
        mediaType: parsed.mediaType,
        source: file.fullPath,
        destination: inPlace ? file.fullPath : targetPath,
        status: inPlace ? 'AlreadyCorrect' : 'NeedsReview',
        confidence: parsed.confidence,
        reason: inPlace
          ? joinReason(parsed.warning, metadataNote)
          : joinReason(`Podľa Plex/TMDb by cieľ bol ${targetPath}.`, metadataNote),
        ...episodeField,
      })
      mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
        original: file,
        targetPath: file.fullPath,
        targetDirectory: file.directoryName,
        targetBaseName: file.baseName,
        mediaType: parsed.mediaType,
        confidence: parsed.confidence,
        metadata,
        showDirectory: parsed.mediaType === 'TV' ? showDirectoryInLibrary(file, config.sourcePath) : null,
      })
      continue
    }

    const isSamePath = samePath(file.fullPath, targetPath)
    const targetBaseNameNoExt = basename(targetPath, file.extension)

    if (isSamePath) {
      plan.push({
        runId, timestamp, mode, action: 'None', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'AlreadyCorrect',
        confidence: parsed.confidence, reason: joinReason(parsed.warning, metadataNote), ...episodeField,
      })
      mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
        original: file, targetPath, targetDirectory,
        targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
        metadata, showDirectory: organizeShowDirectory,
      })
      continue
    }

    if (destinationExists(targetPath) || plannedTargets.has(targetPath.toLowerCase())) {
      plan.push({
        runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'Conflict',
        confidence: parsed.confidence, reason: 'Cieľ už existuje alebo ho plánuje iný súbor; nič sa neprepíše.',
        ...episodeField,
      })
      continue
    }

    plannedTargets.add(targetPath.toLowerCase())
    plan.push({
      runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
      source: file.fullPath, destination: targetPath, status: 'Planned',
      confidence: parsed.confidence, reason: joinReason(parsed.warning, metadataNote), ...episodeField,
    })
    mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
      original: file, targetPath, targetDirectory,
      targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
      metadata, showDirectory: organizeShowDirectory,
    })
  }

  // Mirrors the video selection below: buildMetadataRows writes an NFO for exactly these videos.
  const willWriteNfo = (media: { metadata: unknown; mediaType: string }): boolean =>
    metadataEnvironment !== undefined && config.writeNfo && media.metadata !== null && media.mediaType !== 'MovieExtra'

  if (scope === 'organize' && config.includeSidecars) {
    for (const media of mapping.values()) {
      const sourceFile = media.original
      const siblings = filesByDirectory.get(sourceFile.directoryName.toLowerCase()) ?? []

      for (const sidecar of siblings) {
        if (sidecar.fullPath.toLowerCase() === sourceFile.fullPath.toLowerCase()) continue

        const ext = sidecar.extension
        const isSubtitle = SUBTITLE_EXTENSIONS.has(ext)
        const isExactSidecar =
          config.includeExactArtworkSidecars &&
          EXACT_SIDECAR_EXTENSIONS.has(ext) &&
          sidecar.baseName.toLowerCase() === sourceFile.baseName.toLowerCase()

        if (!isSubtitle && !isExactSidecar) continue
        if (isSubtitle && closestVideoName(sidecar, siblings) !== sourceFile.baseName.toLowerCase()) continue

        let suffix = ''
        if (isSubtitle && sidecar.baseName.length > sourceFile.baseName.length) {
          suffix = sidecar.baseName.slice(sourceFile.baseName.length)
          if (!/^[._-]/.test(suffix)) suffix = '.' + suffix
        }

        const sidecarTarget = join(media.targetDirectory, media.targetBaseName + suffix + ext)
        if (sidecar.fullPath.toLowerCase() === sidecarTarget.toLowerCase()) continue

        if (ext === '.nfo' && willWriteNfo(media)) {
          plan.push({
            runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
            source: sidecar.fullPath, destination: sidecarTarget, status: 'Skipped',
            videoSources: [media.original.fullPath], confidence: media.confidence, reason: 'Release .nfo ostáva; nahradí ho NFO z TMDb.',
          })
          continue
        }

        if (destinationExists(sidecarTarget) || plannedTargets.has(sidecarTarget.toLowerCase())) {
          plan.push({
            runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
            source: sidecar.fullPath, destination: sidecarTarget, status: 'Conflict',
            videoSources: [media.original.fullPath], confidence: media.confidence, reason: 'Cieľový sidecar už existuje; nič sa neprepíše.',
          })
          continue
        }

        plannedTargets.add(sidecarTarget.toLowerCase())
        plan.push({
          runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
          source: sidecar.fullPath, destination: sidecarTarget, status: 'Planned',
          videoSources: [media.original.fullPath], confidence: media.confidence, reason: `Sidecar pre ${basename(sourceFile.fullPath)}`,
        })
      }
    }
  }

  if (metadataEnvironment) {
    const videos: MetadataVideo[] = []
    for (const media of mapping.values()) {
      if (media.metadata === null || media.mediaType === 'MovieExtra') continue
      videos.push({
        source: media.original,
        targetPath: media.targetPath,
        showDirectory: media.showDirectory,
        mediaType: media.mediaType,
        confidence: media.confidence,
        metadata: media.metadata,
      })
    }
    plan.push(
      ...buildMetadataRows({
        videos,
        config,
        context: { runId, timestamp, mode },
        environment: metadataEnvironment,
        destinationExists,
        plannedTargets,
        overwrite,
        wholeNodes,
      }),
    )
  }

  return plan
}

/** The longest name of a video next to the subtitle that the subtitle's name equals or continues. */
export function closestVideoName(subtitle: SourceFile, siblings: readonly SourceFile[]): string | null {
  const baseName = subtitle.baseName.toLowerCase()
  const names = siblings
    .filter((file) => VIDEO_EXTENSIONS.has(file.extension))
    .map((file) => file.baseName.toLowerCase())
    .filter((name) => baseName.startsWith(name) && isNameBoundary(name, baseName.slice(name.length)))
  return names.toSorted((a, b) => b.length - a.length)[0] ?? null
}

// a letter right after a digit starts a language mark (S01E02CZ), but a digit or E03 there names another episode
function isNameBoundary(name: string, rest: string): boolean {
  return !/^[\p{L}\p{N}]/u.test(rest) || (/\p{N}$/u.test(name) && /^(?!e\p{N})\p{L}/iu.test(rest))
}

export interface BuildPlanOptions {
  onProgress?: (progress: EnrichmentProgress) => void
  client?: TmdbClient
  cache?: TmdbCache
  metadataEnvironment?: MetadataEnvironment
  /** Stops the scan and the TMDb lookup; the plan then rejects. */
  signal?: AbortSignal
  /** Waited on before every scanned file and TMDb lookup; a pause holds the plan there. */
  checkpoint?: () => Promise<void>
}

/** Videos a tag plan is limited to, keyed by video full path; a TMDb id is the movie's, or the show's for an episode. */
export interface TagSelection extends WholeNodes {
  videos: readonly string[]
  tmdbIds: ReadonlyMap<string, number>
}

export type TagPlanOptions = BuildPlanOptions & {
  overwrite: OverwriteMode
  refresh: boolean
  selection?: TagSelection
}

interface TmdbLookup {
  match(
    files: SourceFile[],
    config: ResolvedConfig,
    tmdbIds: ReadonlyMap<string, number> | undefined,
  ): Promise<Map<string, TmdbMatch>>
  close(): void
  metadataEnvironment: MetadataEnvironment | undefined
}

async function openTmdbLookup(
  config: ResolvedConfig,
  options: BuildPlanOptions,
  refresh: boolean,
): Promise<TmdbLookup | null> {
  if (!onlineLookupEnabled(config)) return null
  const client = options.client ?? createTmdbClient(config.tmdbApiKey, options.signal)
  const cache = options.cache ?? openTmdbCache(config.tmdbCachePath)
  const metadataEnvironment = await metadataEnvironmentFor(config, options)
  return {
    match: (files, passConfig, tmdbIds) =>
      matchFilesOnTmdb(files, passConfig, client, cache, options.onProgress, {
        refresh,
        tmdbIds,
        signal: options.signal,
        checkpoint: options.checkpoint,
      }),
    close: () => {
      if (options.cache === undefined) cache.close()
    },
    metadataEnvironment,
  }
}

/** Undefined when the config writes no metadata. */
export async function metadataEnvironmentFor(
  config: ResolvedConfig,
  options: Pick<BuildPlanOptions, 'metadataEnvironment'>,
): Promise<MetadataEnvironment | undefined> {
  if (!metadataOutputsEnabled(config)) return undefined
  return options.metadataEnvironment ?? (await detectMetadataEnvironment(config))
}

export async function buildPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  options: BuildPlanOptions & { refresh: boolean },
): Promise<PlanRow[]> {
  const { files: allFiles, warnings } = await scanSourceFiles(config.sourcePath, options.signal, options.checkpoint)
  const lookup = await openTmdbLookup(config, options, options.refresh)
  let tmdbMatches: Map<string, TmdbMatch> | undefined
  try {
    tmdbMatches = lookup ? await lookup.match(allFiles, config, undefined) : undefined
  } finally {
    lookup?.close()
  }
  return [
    ...computePlan({
      allFiles, config, runId, timestamp, mode: 'Apply',
      destinationExists: existsSync,
      scope: 'organize',
      tmdbMatches,
      metadataEnvironment: lookup?.metadataEnvironment,
      overwrite: 'own',
    }),
    ...warningRows(warnings, runId, timestamp, 'Apply'),
  ]
}

export async function buildTagPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  options: TagPlanOptions,
): Promise<PlanRow[]> {
  const { overwrite, refresh, selection } = options
  const lookup = await openTmdbLookup(config, options, refresh)
  const passes: Array<{ sourcePath: string; contentType: ResolvedConfig['contentType'] }> = [
    { sourcePath: config.moviesPath, contentType: 'Movies' },
    { sourcePath: config.tvShowsPath, contentType: 'TV' },
  ]
  const rows: PlanRow[] = []
  try {
    for (const pass of passes) {
      if (!existsSync(pass.sourcePath)) {
        rows.push({
          runId, timestamp, mode: 'Tag', action: 'Review', mediaType: 'Directory',
          source: pass.sourcePath, destination: '', status: 'NeedsReview', confidence: '',
          reason: 'Priečinok knižnice neexistuje; preskočený.',
        })
        continue
      }
      const passConfig: ResolvedConfig = { ...config, ...pass }
      const scan = await scanSourceFiles(pass.sourcePath, options.signal, options.checkpoint)
      const { warnings } = scan
      const allFiles = selection === undefined ? scan.files : selectedFiles(scan.files, selection.videos)
      const wholeNodes = selection === undefined ? undefined : wholeNodesOnDisk(scan.files, selection, passConfig)
      rows.push(...warningRows(warnings, runId, timestamp, 'Tag'))
      const tmdbMatches = lookup ? await lookup.match(allFiles, passConfig, selection?.tmdbIds) : undefined
      rows.push(
        ...computePlan({
          allFiles,
          config: passConfig,
          runId,
          timestamp,
          mode: 'Tag',
          destinationExists: existsSync,
          scope: 'tagInPlace',
          tmdbMatches,
          metadataEnvironment: lookup?.metadataEnvironment,
          overwrite,
          wholeNodes,
        }),
      )
    }
  } finally {
    lookup?.close()
  }
  return rows
}

/** The selection's whole shows and seasons minus those whose fresh scan holds an episode outside the selection; the session's scan may be older. */
function wholeNodesOnDisk(files: SourceFile[], selection: TagSelection, config: ResolvedConfig): WholeNodes {
  const selected = new Set(selection.videos.map((path) => path.toLowerCase()))
  const staleShows = new Set<string>()
  const staleSeasons = new Set<string>()
  for (const file of files) {
    if (!VIDEO_EXTENSIONS.has(file.extension) || selected.has(file.fullPath.toLowerCase())) continue
    const showDirectory = showDirectoryInLibrary(file, config.sourcePath)
    const parsed = showDirectory === null ? null : parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    if (showDirectory === null || parsed === null) continue
    staleShows.add(showDirectory.toLowerCase())
    staleSeasons.add(`${showDirectory}|${parsed.season}`.toLowerCase())
  }
  return {
    fullShows: new Set([...selection.fullShows].filter((show) => !staleShows.has(show.toLowerCase()))),
    fullSeasons: new Set([...selection.fullSeasons].filter((season) => !staleSeasons.has(season.toLowerCase()))),
  }
}

/** The selected videos plus their sidecars: files named like the video, or continuing its name after a `.` or `-`. */
export function selectedFiles(files: SourceFile[], videos: readonly string[]): SourceFile[] {
  const selected = new Set(videos.map((path) => path.toLowerCase()))
  const selectedByDirectory = new Map<string, string[]>()
  for (const file of files) {
    if (!selected.has(file.fullPath.toLowerCase())) continue
    const key = file.directoryName.toLowerCase()
    selectedByDirectory.set(key, [...(selectedByDirectory.get(key) ?? []), file.baseName.toLowerCase()])
  }
  return files.filter((file) => {
    if (selected.has(file.fullPath.toLowerCase())) return true
    if (VIDEO_EXTENSIONS.has(file.extension)) return false
    const baseName = file.baseName.toLowerCase()
    return (selectedByDirectory.get(file.directoryName.toLowerCase()) ?? []).some(
      (video) => baseName === video || (baseName.startsWith(video) && SIDECAR_SEPARATORS.has(baseName.charAt(video.length))),
    )
  })
}
