import { basename } from 'node:path'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseNoise,
} from './naming.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import type { ParsedMovie, TmdbMatch } from './types.ts'

const EXTRA_SUFFIX_PATTERN = /-(behindthescenes|deleted|featurette|interview|scene|short|trailer|other)$/i

export type MovieTitleOverride = Omit<Extract<TmdbMatch, { kind: 'movie' }>, 'kind' | 'metadata'>

export function guessMovieTitle(file: SourceFile): string {
  return normalizeTitle(removeReleaseNoise(file.baseName))
}

export function parseMovie(
  file: SourceFile,
  keepQualityTags: boolean,
  override?: MovieTitleOverride,
): ParsedMovie | null {
  const stem = file.baseName
  const yearMatch = getYearMatch(stem)
  const afterYear = yearMatch ? stem.slice(yearMatch.index + yearMatch.length) : stem

  let title: string
  let year: number
  let warning = ''

  if (override) {
    title = override.title
    year = override.year
    warning = 'TMDb: názov a rok doplnené online.'
  } else {
    let titleRaw = ''
    let localYear: number | null = null

    if (yearMatch) {
      localYear = yearMatch.year
      titleRaw = stem.slice(0, yearMatch.index)
    } else {
      const parentDirName = basename(file.directoryName)
      const parentYearMatch = getYearMatch(parentDirName)
      if (parentYearMatch) {
        localYear = parentYearMatch.year
        titleRaw = parentDirName.slice(0, parentYearMatch.index)
      }
    }

    if (localYear === null) return null

    const normalized = normalizeTitle(removeReleaseNoise(titleRaw))
    if (normalized === 'Unknown') return null

    title = normalized
    year = localYear
  }

  const plexTags = getPlexTags(`${file.directoryName} ${stem}`, override?.isAssigned ? 'edition' : 'all')
  const folderName = `${title} (${year})${plexTags}`

  const extraMatch = override?.isAssigned ? null : EXTRA_SUFFIX_PATTERN.exec(stem)
  const extraType = extraMatch ? `-${extraMatch[1]!.toLowerCase()}` : ''

  let targetBase: string
  if (extraType !== '') {
    let withoutSuffix = afterYear
    if (afterYear.endsWith(extraType)) {
      withoutSuffix = afterYear.slice(0, afterYear.length - extraType.length)
    }
    let description = removeReleaseNoise(withoutSuffix.replace(/^[\s._-]+|[\s._-]+$/g, ''))
    if (description.trim() === '' || description === 'Unknown') {
      description = `${title} Extra`
    }
    targetBase = removeInvalidNameCharacters(description) + extraType
  } else {
    targetBase = folderName + getQualityTag(stem, keepQualityTags)
  }

  return {
    mediaType: extraType !== '' ? 'MovieExtra' : 'Movie',
    title,
    year,
    folderName: removeInvalidNameCharacters(folderName),
    targetBaseName: removeInvalidNameCharacters(targetBase),
    confidence: 'High',
    warning,
  }
}
