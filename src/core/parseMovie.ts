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
import type { ParsedMovie } from './types.ts'

const EXTRA_SUFFIX_PATTERN = /-(behindthescenes|deleted|featurette|interview|scene|short|trailer|other)$/i

export function parseMovie(file: SourceFile, keepQualityTags: boolean): ParsedMovie | null {
  const stem = file.baseName
  const yearMatch = getYearMatch(stem)
  let titleRaw = ''
  let year: number | null = null
  let afterYear = ''

  if (yearMatch) {
    year = yearMatch.year
    titleRaw = stem.slice(0, yearMatch.index)
    afterYear = stem.slice(yearMatch.index + yearMatch.length)
  } else {
    const parentDirName = basename(file.directoryName)
    const parentYearMatch = getYearMatch(parentDirName)
    if (parentYearMatch) {
      year = parentYearMatch.year
      titleRaw = parentDirName.slice(0, parentYearMatch.index)
      afterYear = stem
    }
  }

  if (year === null) return null

  const title = normalizeTitle(titleRaw)
  if (title === 'Unknown') return null

  const plexTags = getPlexTags(`${file.directoryName} ${stem}`)
  const folderName = `${title} (${year})${plexTags}`

  const extraMatch = EXTRA_SUFFIX_PATTERN.exec(stem)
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
    warning: '',
  }
}
