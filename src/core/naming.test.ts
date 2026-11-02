import { describe, expect, test } from 'bun:test'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  isSidecarBaseName,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseGroupPrefix,
  removeReleaseNoise,
} from './naming.ts'

describe('removeInvalidNameCharacters', () => {
  test('replaces Windows-invalid characters with a space and collapses whitespace', () => {
    expect(removeInvalidNameCharacters('Colon: Test / Slash')).toBe('Colon Test Slash')
  })

  test('trims trailing dots and spaces', () => {
    expect(removeInvalidNameCharacters('Movie Title. ')).toBe('Movie Title')
  })

  test('returns Unknown for empty result', () => {
    expect(removeInvalidNameCharacters('...')).toBe('Unknown')
  })
})

describe('removeReleaseGroupPrefix', () => {
  test('strips a leading [Group] tag', () => {
    expect(removeReleaseGroupPrefix('[SubsPlease] Some Show - 01')).toBe('Some Show - 01')
  })

  test('leaves text without a prefix unchanged', () => {
    expect(removeReleaseGroupPrefix('Some Show - 01')).toBe('Some Show - 01')
  })
})

describe('removeReleaseNoise', () => {
  test('strips resolution/codec/audio noise tokens and everything after', () => {
    expect(removeReleaseNoise('Some.Movie.2020.1080p.BluRay.x264-GROUP')).toBe('Some Movie 2020')
  })

  test('strips a trailing release group with no other noise token', () => {
    expect(removeReleaseNoise('Episode Title -GROUP')).toBe('Episode Title')
  })

  test('strips trailing audio-track language tags', () => {
    expect(removeReleaseNoise('House of the Dragon ENG ITA')).toBe('House of the Dragon')
  })

  test('strips a trailing MULTI/DUAL audio marker', () => {
    expect(removeReleaseNoise('Some Movie MULTI')).toBe('Some Movie')
    expect(removeReleaseNoise('Some Movie DUAL')).toBe('Some Movie')
  })

  test('strips a trailing CZ/CZE language tag', () => {
    expect(removeReleaseNoise('South Park CZ')).toBe('South Park')
  })
})

describe('normalizeTitle', () => {
  test('replaces dots/underscores with spaces and collapses whitespace', () => {
    expect(normalizeTitle('The.Great_Movie')).toBe('The Great Movie')
  })

  test('returns Unknown for blank input', () => {
    expect(normalizeTitle('   ')).toBe('Unknown')
  })
})

describe('getYearMatch', () => {
  test('returns the last 19xx/20xx year with its position', () => {
    const match = getYearMatch('Movie.1999.Remaster.2020.1080p')
    expect(match?.year).toBe(2020)
  })

  test('does not match a year embedded in a longer number', () => {
    expect(getYearMatch('Episode.19999')).toBeNull()
  })

  test('returns null when there is no year', () => {
    expect(getYearMatch('Some Show S01E02')).toBeNull()
  })
})

describe('getQualityTag', () => {
  test('detects multiple tags in filename order of the rule list', () => {
    expect(getQualityTag('Movie.2020.1080p.BluRay.x264.Atmos', true)).toBe(' [1080p BluRay x264 Atmos]')
  })

  test('returns empty string when disabled', () => {
    expect(getQualityTag('Movie.2020.1080p', false)).toBe('')
  })

  test('returns empty string when nothing matches', () => {
    expect(getQualityTag('Movie 2020', true)).toBe('')
  })
})

describe('getPlexTags', () => {
  test('extracts a tmdb tag', () => {
    expect(getPlexTags('Movie (2020) {tmdb-12345}')).toBe(' {tmdb-12345}')
  })

  test('extracts multiple distinct tags without duplicates', () => {
    expect(getPlexTags('Movie {tmdb-12345} {edition-Extended}')).toBe(' {tmdb-12345} {edition-Extended}')
  })

  test('returns empty string when no tag present', () => {
    expect(getPlexTags('Plain Movie Name')).toBe('')
  })
})

describe('isSidecarBaseName', () => {
  test('accepts the video base name itself and names that extend it', () => {
    expect(isSidecarBaseName('Movie', 'Movie')).toBe(true)
    expect(isSidecarBaseName('Movie.en', 'Movie')).toBe(true)
  })

  test('ignores case', () => {
    expect(isSidecarBaseName('MOVIE.EN', 'movie')).toBe(true)
  })

  test('rejects another name and a shorter name', () => {
    expect(isSidecarBaseName('Other', 'Movie')).toBe(false)
    expect(isSidecarBaseName('Mov', 'Movie')).toBe(false)
    expect(isSidecarBaseName('', 'Movie')).toBe(false)
  })
})
