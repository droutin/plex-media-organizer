import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { isUnderPath, stripTrailingSep } from './paths.ts'
import type { PlanRow, RunMode } from './types.ts'

export type { SourceFile } from './parseTvEpisode.ts'

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
  '.mpg', '.mpeg', '.webm', '.flv', '.vob',
])
const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi'])
const EXACT_SIDECAR_EXTENSIONS = new Set(['.nfo', '.xml', '.jpg', '.jpeg', '.png'])
const SAMPLE_PATTERN = /(^|[\s._-])sample($|[\s._-])/i

export async function scanSourceFiles(sourcePath: string): Promise<SourceFile[]> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const files: SourceFile[] = []
  for (const relativePath of relativePaths) {
    const fullPath = join(sourcePath, relativePath)
    const fileStat = await stat(fullPath)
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
  return files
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

function isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean {
  for (const root of excludedRoots) {
    const rootIsSource = stripTrailingSep(root).toLowerCase() === stripTrailingSep(sourcePath).toLowerCase()
    if (!rootIsSource && isUnderPath(file.fullPath, root)) return true
  }
  return false
}

interface MappingEntry {
  original: SourceFile
  targetPath: string
  targetDirectory: string
  targetBaseName: string
  mediaType: 'Movie' | 'MovieExtra' | 'TV'
  confidence: 'High' | 'Medium'
}

export interface ComputePlanInput {
  allFiles: SourceFile[]
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  destinationExists: (path: string) => boolean
}

export function computePlan(input: ComputePlanInput): PlanRow[] {
  const { allFiles, config, runId, timestamp, mode, destinationExists } = input
  const plan: PlanRow[] = []
  const mapping = new Map<string, MappingEntry>()
  const plannedTargets = new Set<string>()
  const filesByDirectory = groupByDirectory(allFiles)

  const excludedRoots = [config.moviesPath, config.tvShowsPath]
  if (config.unmatchedPath !== '') excludedRoots.push(config.unmatchedPath)

  const videoFiles = allFiles.filter(
    (file) => VIDEO_EXTENSIONS.has(file.extension) && !isExcluded(file, excludedRoots, config.sourcePath),
  )
  const sampleThresholdBytes = config.minimumVideoSizeMB * 1024 * 1024

  for (const file of videoFiles) {
    if (config.skipSamples && SAMPLE_PATTERN.test(file.baseName) && file.sizeBytes < sampleThresholdBytes) {
      plan.push({
        runId, timestamp, mode, action: 'Skip', mediaType: 'Unknown',
        source: file.fullPath, destination: '', status: 'Skipped',
        reason: `Sample pod ${config.minimumVideoSizeMB} MB`, confidence: 'High',
      })
      continue
    }

    let parsed = null
    if (config.contentType === 'TV' || config.contentType === 'Auto') {
      parsed = parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    }
    if (!parsed && (config.contentType === 'Movies' || config.contentType === 'Auto')) {
      parsed = parseMovie(file, config.keepQualityTags)
    }

    if (!parsed) {
      let destination = ''
      let status: PlanRow['status'] = 'NeedsReview'
      let reason = 'Nenašiel sa bezpečný vzor: film potrebuje rok; seriál potrebuje SxxEyy alebo 1x02.'

      if (config.moveUnmatched) {
        destination = join(config.unmatchedPath, 'Unmatched', file.baseName + file.extension)
        status = 'Planned'
        reason += ' Súbor bude presunutý do Unmatched.'
      }

      plan.push({
        runId, timestamp, mode, action: config.moveUnmatched ? 'MoveUnmatched' : 'Review',
        mediaType: 'Unknown', source: file.fullPath, destination, status,
        confidence: 'Low', reason,
      })
      continue
    }

    const targetDirectory =
      parsed.mediaType === 'TV'
        ? join(config.tvShowsPath, parsed.folderName, parsed.seasonFolder)
        : join(config.moviesPath, parsed.folderName)
    const targetPath = join(targetDirectory, parsed.targetBaseName + file.extension)
    const isSamePath = stripTrailingSep(file.fullPath).toLowerCase() === stripTrailingSep(targetPath).toLowerCase()
    const targetBaseNameNoExt = basename(targetPath, file.extension)

    if (isSamePath) {
      plan.push({
        runId, timestamp, mode, action: 'None', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'AlreadyCorrect',
        confidence: parsed.confidence, reason: parsed.warning,
      })
      mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
        original: file, targetPath, targetDirectory,
        targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
      })
      continue
    }

    if (destinationExists(targetPath) || plannedTargets.has(targetPath.toLowerCase())) {
      plan.push({
        runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'Conflict',
        confidence: parsed.confidence, reason: 'Cieľ už existuje alebo ho plánuje iný súbor; nič sa neprepíše.',
      })
      continue
    }

    plannedTargets.add(targetPath.toLowerCase())
    plan.push({
      runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
      source: file.fullPath, destination: targetPath, status: 'Planned',
      confidence: parsed.confidence, reason: parsed.warning,
    })
    mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
      original: file, targetPath, targetDirectory,
      targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
    })
  }

  if (config.includeSidecars) {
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
        if (isSubtitle && !sidecar.baseName.toLowerCase().startsWith(sourceFile.baseName.toLowerCase())) continue

        let suffix = ''
        if (isSubtitle && sidecar.baseName.length > sourceFile.baseName.length) {
          suffix = sidecar.baseName.slice(sourceFile.baseName.length)
          if (!/^[._-]/.test(suffix)) suffix = '.' + suffix
        }

        const sidecarTarget = join(media.targetDirectory, media.targetBaseName + suffix + ext)
        if (sidecar.fullPath.toLowerCase() === sidecarTarget.toLowerCase()) continue

        if (destinationExists(sidecarTarget) || plannedTargets.has(sidecarTarget.toLowerCase())) {
          plan.push({
            runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
            source: sidecar.fullPath, destination: sidecarTarget, status: 'Conflict',
            confidence: media.confidence, reason: 'Cieľový sidecar už existuje; nič sa neprepíše.',
          })
          continue
        }

        plannedTargets.add(sidecarTarget.toLowerCase())
        plan.push({
          runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
          source: sidecar.fullPath, destination: sidecarTarget, status: 'Planned',
          confidence: media.confidence, reason: `Sidecar pre ${basename(sourceFile.fullPath)}`,
        })
      }
    }
  }

  return plan
}

export async function buildPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  mode: RunMode,
): Promise<PlanRow[]> {
  const allFiles = await scanSourceFiles(config.sourcePath)
  return computePlan({ allFiles, config, runId, timestamp, mode, destinationExists: existsSync })
}
