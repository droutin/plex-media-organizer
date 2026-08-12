import { basename, dirname } from 'node:path'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseNoise,
} from './naming.ts'
import { isUnderPath, stripTrailingSep } from './paths.ts'
import type { ParsedTvEpisode } from './types.ts'

export interface SourceFile {
  fullPath: string
  directoryName: string
  baseName: string
  extension: string
  sizeBytes: number
}

export interface TvTitleOverride {
  title: string
  year: number | null
  episodeTitle?: string
}

const EPISODE_PATTERN =
  /^(?<show>.*?)(?:[\s._-]+)?S(?<season>\d{1,2})[\s._-]*E(?<ep1>\d{1,3})(?:[\s._-]*-?E(?<ep2>\d{1,3}))?(?<after>.*)$/i
const ALT_EPISODE_PATTERN =
  /^(?<show>.*?)(?:[\s._-]+)?(?<season>\d{1,2})x(?<ep1>\d{1,3})(?:-(?<ep2>\d{1,3}))?(?<after>.*)$/i
const SEASON_FOLDER_PATTERN = /^(?:Season|Series|S)\s*\d{1,3}$/i

function getYearFromAncestors(file: SourceFile, sourceRoot: string): number | null {
  let directory = file.directoryName
  while (isUnderPath(directory, sourceRoot)) {
    const match = getYearMatch(basename(directory))
    if (match) return match.year
    if (stripTrailingSep(directory).toLowerCase() === stripTrailingSep(sourceRoot).toLowerCase()) break
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return null
}

function getSeriesNameFromParents(file: SourceFile, sourceRoot: string): string {
  let directory = file.directoryName
  if (SEASON_FOLDER_PATTERN.test(basename(directory))) {
    const parent = dirname(directory)
    if (parent !== directory) directory = parent
  }
  if (stripTrailingSep(directory).toLowerCase() === stripTrailingSep(sourceRoot).toLowerCase()) {
    return ''
  }
  return basename(directory)
}

function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}

export function parseTvEpisode(
  file: SourceFile,
  sourceRoot: string,
  keepQualityTags: boolean,
  override?: TvTitleOverride,
): ParsedTvEpisode | null {
  const stem = file.baseName
  const match = EPISODE_PATTERN.exec(stem) ?? ALT_EPISODE_PATTERN.exec(stem)
  if (!match?.groups) return null

  let showRaw = match.groups.show ?? ''
  if (showRaw.replace(/[\s._-]/g, '') === '') {
    showRaw = getSeriesNameFromParents(file, sourceRoot)
  }

  let showTitle: string
  let year: number | null
  let warning: string

  if (override) {
    showTitle = override.title
    year = override.year
    warning = 'TMDb: názov doplnený online.'
  } else {
    const showYearMatch = getYearMatch(showRaw)
    if (showYearMatch) {
      year = showYearMatch.year
      showRaw = showRaw.slice(0, showYearMatch.index)
    } else {
      year = getYearFromAncestors(file, sourceRoot)
    }

    const normalized = normalizeTitle(removeReleaseNoise(showRaw))
    if (normalized === 'Unknown') return null
    showTitle = normalized
    warning = year === null ? 'Rok seriálu sa nenašiel; Plex ho odporúča uviesť.' : ''
  }

  const season = Number(match.groups.season)
  const episodeStart = Number(match.groups.ep1)
  const episodeEnd = match.groups.ep2 ? Number(match.groups.ep2) : null

  let episodeTitle: string
  if (override?.episodeTitle && override.episodeTitle.trim() !== '') {
    episodeTitle = override.episodeTitle.trim()
  } else {
    episodeTitle = removeReleaseNoise((match.groups.after ?? '').replace(/^[\s._-]+|[\s._-]+$/g, ''))
    if (episodeTitle === 'Unknown') episodeTitle = ''
  }

  let folderTitle = showTitle
  if (year !== null) folderTitle += ` (${year})`
  folderTitle += getPlexTags(`${file.directoryName} ${stem}`)

  let episodeCode = `S${pad2(season)}E${pad2(episodeStart)}`
  if (episodeEnd !== null) episodeCode += `-E${pad2(episodeEnd)}`

  let fileTitle = `${folderTitle} - ${episodeCode}`
  if (episodeTitle.trim() !== '') fileTitle += ` - ${episodeTitle}`
  fileTitle += getQualityTag(stem, keepQualityTags)

  return {
    mediaType: 'TV',
    title: showTitle,
    year,
    season,
    episode: episodeStart,
    episodeEnd,
    folderName: removeInvalidNameCharacters(folderTitle),
    seasonFolder: `Season ${pad2(season)}`,
    targetBaseName: removeInvalidNameCharacters(fileTitle),
    confidence: year !== null ? 'High' : 'Medium',
    warning,
  }
}
