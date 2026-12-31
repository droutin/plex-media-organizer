import { readFile, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { z } from 'zod'
import { configLoadProblems, resolveConfiguredPath } from './configCheck.ts'
import { CONFIG_FIELDS, DEFAULT_TMDB_CACHE_PATH } from './configFields.ts'

const ConfigSchema = z.object({
  sourcePath: z.string(),
  moviesPath: z.string(),
  tvShowsPath: z.string(),
  unmatchedPath: z.string().optional().default(''),
  logsPath: z.string().optional().default('.\\logs'),
  contentType: z.enum(['Auto', 'Movies', 'TV']).optional().default('Auto'),
  includeSidecars: z.boolean().optional().default(true),
  includeExactArtworkSidecars: z.boolean().optional().default(true),
  keepQualityTags: z.boolean().optional().default(true),
  skipSamples: z.boolean().optional().default(true),
  minimumVideoSizeMB: z.number().optional().default(20),
  moveUnmatched: z.boolean().optional().default(false),
  removeEmptyFolders: z.boolean().optional().default(false),
  enableOnlineLookup: z.boolean().optional().default(true),
  tmdbApiKey: z.string().optional().default(''),
  tmdbCachePath: z.string().optional().default(DEFAULT_TMDB_CACHE_PATH),
  writeFileTags: z.boolean().optional().default(true),
  writeNfo: z.boolean().optional().default(true),
  downloadArtwork: z.boolean().optional().default(true),
  embedCoverArt: z.boolean().optional().default(true),
  // install directory of the MKVToolNix installer / winget package MoritzBunkus.MKVToolNix
  mkvToolNixPath: z.string().optional().default('C:\\Program Files\\MKVToolNix'),
})

export interface ResolvedConfig {
  sourcePath: string
  moviesPath: string
  tvShowsPath: string
  unmatchedPath: string
  logsPath: string
  contentType: 'Auto' | 'Movies' | 'TV'
  includeSidecars: boolean
  includeExactArtworkSidecars: boolean
  keepQualityTags: boolean
  skipSamples: boolean
  minimumVideoSizeMB: number
  moveUnmatched: boolean
  removeEmptyFolders: boolean
  enableOnlineLookup: boolean
  tmdbApiKey: string
  tmdbCachePath: string
  writeFileTags: boolean
  writeNfo: boolean
  downloadArtwork: boolean
  embedCoverArt: boolean
  mkvToolNixPath: string
}

// The cache was a JSON file before it became a SQLite database; the old file is never read.
function resolveCachePath(pathValue: string, baseDirectory: string): string {
  return resolveConfiguredPath(pathValue, baseDirectory).replace(/\.json$/i, '.sqlite')
}

export async function loadConfig(configPath: string): Promise<ResolvedConfig> {
  let configStat
  try {
    configStat = await stat(configPath)
  } catch {
    throw new Error(`Konfiguračný súbor neexistuje: ${configPath}`)
  }
  if (!configStat.isFile()) {
    throw new Error(`Konfiguračný súbor neexistuje: ${configPath}`)
  }

  const raw: unknown = JSON.parse(await readFile(configPath, 'utf8'))
  const parsed = ConfigSchema.parse(raw)
  const [problem] = configLoadProblems(parsed, configPath)
  if (problem !== undefined) {
    const { key, message } = problem
    const label = CONFIG_FIELDS.find((field) => field.key === key)?.label ?? 'Nastavenie'
    throw new Error(`${label} (${key} "${parsed[key]}"): ${message}`)
  }
  const configDirectory = dirname(resolve(configPath))

  const unmatchedPath =
    parsed.unmatchedPath.trim() === '' ? '' : resolveConfiguredPath(parsed.unmatchedPath, configDirectory)

  return {
    sourcePath: resolveConfiguredPath(parsed.sourcePath, configDirectory),
    moviesPath: resolveConfiguredPath(parsed.moviesPath, configDirectory),
    tvShowsPath: resolveConfiguredPath(parsed.tvShowsPath, configDirectory),
    unmatchedPath,
    logsPath: resolveConfiguredPath(parsed.logsPath, configDirectory),
    contentType: parsed.contentType,
    includeSidecars: parsed.includeSidecars,
    includeExactArtworkSidecars: parsed.includeExactArtworkSidecars,
    keepQualityTags: parsed.keepQualityTags,
    skipSamples: parsed.skipSamples,
    minimumVideoSizeMB: parsed.minimumVideoSizeMB,
    moveUnmatched: parsed.moveUnmatched,
    removeEmptyFolders: parsed.removeEmptyFolders,
    enableOnlineLookup: parsed.enableOnlineLookup,
    tmdbApiKey: parsed.tmdbApiKey,
    tmdbCachePath: resolveCachePath(parsed.tmdbCachePath, configDirectory),
    writeFileTags: parsed.writeFileTags,
    writeNfo: parsed.writeNfo,
    downloadArtwork: parsed.downloadArtwork,
    embedCoverArt: parsed.embedCoverArt,
    mkvToolNixPath: resolveConfiguredPath(parsed.mkvToolNixPath, configDirectory),
  }
}

export function onlineLookupEnabled(config: ResolvedConfig): boolean {
  return config.enableOnlineLookup && config.tmdbApiKey !== ''
}

export function metadataOutputsEnabled(config: ResolvedConfig): boolean {
  return onlineLookupEnabled(config) && (config.writeFileTags || config.writeNfo || config.downloadArtwork)
}
