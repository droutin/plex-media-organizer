import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { DEFAULT_TMDB_CACHE_PATH } from './configFields.ts'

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

function expandEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match)
}

function resolveConfiguredPath(pathValue: string, baseDirectory: string): string {
  const expanded = expandEnvironmentVariables(pathValue.trim())
  if (expanded.includes('CHANGE_ME')) {
    throw new Error(`V konfigurácii zostal zástupný text CHANGE_ME: ${pathValue}`)
  }
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(join(baseDirectory, expanded))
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
  const configDirectory = dirname(resolve(configPath))

  const unmatchedPath =
    parsed.unmatchedPath.trim() === '' ? '' : resolveConfiguredPath(parsed.unmatchedPath, configDirectory)

  if (parsed.moveUnmatched && unmatchedPath === '') {
    throw new Error('moveUnmatched=true vyžaduje nastavený unmatchedPath.')
  }

  const resolved: ResolvedConfig = {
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

  try {
    const sourceStat = await stat(resolved.sourcePath)
    if (!sourceStat.isDirectory()) throw new Error()
  } catch {
    throw new Error(`Zdrojový priečinok neexistuje: ${resolved.sourcePath}`)
  }

  return resolved
}

export function metadataOutputsEnabled(config: ResolvedConfig): boolean {
  return (
    config.enableOnlineLookup &&
    config.tmdbApiKey !== '' &&
    (config.writeFileTags || config.writeNfo || config.downloadArtwork)
  )
}
