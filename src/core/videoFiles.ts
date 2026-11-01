import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { isUnderPath, samePath } from './paths.ts'

export const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
  '.mpg', '.mpeg', '.webm', '.flv', '.vob',
])

export const SAMPLE_PATTERN = /(^|[\s._-])sample($|[\s._-])/i
// Scene releases name their sample `<release>.sample.mkv`; those often exceed the size threshold.
const RELEASE_SAMPLE_SUFFIX = /[\s._-]sample$/i

export function isSample(file: SourceFile, sampleThresholdBytes: number): boolean {
  if (RELEASE_SAMPLE_SUFFIX.test(file.baseName)) return true
  return SAMPLE_PATTERN.test(file.baseName) && file.sizeBytes < sampleThresholdBytes
}

export function isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean {
  for (const root of excludedRoots) {
    const rootIsSource = samePath(root, sourcePath)
    if (!rootIsSource && isUnderPath(file.fullPath, root)) return true
  }
  return false
}

export function selectCandidateVideoFiles(files: SourceFile[], config: ResolvedConfig): SourceFile[] {
  const excludedRoots = [config.moviesPath, config.tvShowsPath]
  if (config.unmatchedPath !== '') excludedRoots.push(config.unmatchedPath)
  const sampleThresholdBytes = config.minimumVideoSizeMB * 1024 * 1024

  return files.filter((file) => {
    if (!VIDEO_EXTENSIONS.has(file.extension)) return false
    if (isExcluded(file, excludedRoots, config.sourcePath)) return false
    if (config.skipSamples && isSample(file, sampleThresholdBytes)) return false
    return true
  })
}
