import { describe, expect, test } from 'bun:test'
import { guessMovieTitle, parseMovie } from './parseMovie.ts'
import type { SourceFile } from './parseTvEpisode.ts'

function file(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

describe('parseMovie', () => {
  test('parses title and year from the stem, strips release noise for the folder name', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010.1080p.BluRay.x264-GROUP' }), true)
    expect(result?.mediaType).toBe('Movie')
    expect(result?.title).toBe('Inception')
    expect(result?.year).toBe(2010)
    expect(result?.folderName).toBe('Inception (2010)')
    expect(result?.targetBaseName).toBe('Inception (2010) [1080p BluRay x264]')
  })

  test('falls back to the parent folder year when the stem has none', () => {
    const result = parseMovie(
      file({
        baseName: 'movie',
        directoryName: 'C:\\Inbox\\Inception (2010)',
        fullPath: 'C:\\Inbox\\Inception (2010)\\movie.mkv',
      }),
      false,
    )
    expect(result?.title).toBe('Inception')
    expect(result?.year).toBe(2010)
  })

  test('returns null when no year is found anywhere', () => {
    expect(parseMovie(file({ baseName: 'Some Random Video' }), false)).toBeNull()
  })

  test('recognizes a Plex extra suffix and targets it as MovieExtra', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010.Trailer-trailer' }), false)
    expect(result?.mediaType).toBe('MovieExtra')
    expect(result?.targetBaseName).toBe('Trailer-trailer')
  })

  test('uses a generic extra description when the trailer segment is empty', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010-trailer' }), false)
    expect(result?.targetBaseName).toBe('Inception Extra-trailer')
  })

  test('strips audio-track language tags out of the title when they precede the year', () => {
    const result = parseMovie(file({ baseName: 'Some Movie ENG ITA 2020' }), false)
    expect(result?.title).toBe('Some Movie')
  })
})

describe('parseMovie with a TMDb override', () => {
  test('uses the override title and year, bypassing the missing-year rule', () => {
    const result = parseMovie(file({ baseName: 'Kral Lev' }), true, { title: 'The Lion King', year: 1994 })
    expect(result?.title).toBe('The Lion King')
    expect(result?.year).toBe(1994)
    expect(result?.folderName).toBe('The Lion King (1994)')
    expect(result?.warning).toContain('TMDb')
  })

  test('still strips quality tags from the filename when an override is given', () => {
    const result = parseMovie(file({ baseName: 'Kral Lev 1080p BluRay x264-GROUP' }), true, {
      title: 'The Lion King',
      year: 1994,
    })
    expect(result?.targetBaseName).toBe('The Lion King (1994) [1080p BluRay x264]')
  })
})

describe('guessMovieTitle', () => {
  test('strips release noise without requiring a year', () => {
    expect(guessMovieTitle(file({ baseName: 'Kral Lev 1080p WEB-DL x264-GROUP' }))).toBe('Kral Lev')
  })

  test('returns the cleaned stem when there is no noise to strip', () => {
    expect(guessMovieTitle(file({ baseName: 'Kral Lev' }))).toBe('Kral Lev')
  })
})
