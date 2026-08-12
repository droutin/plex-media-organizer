import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { isExcluded, SAMPLE_PATTERN, selectCandidateVideoFiles, VIDEO_EXTENSIONS } from './videoFiles.ts'

function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    sourcePath: 'C:\\Inbox',
    moviesPath: 'C:\\Library\\Movies',
    tvShowsPath: 'C:\\Library\\TV Shows',
    unmatchedPath: '',
    logsPath: 'C:\\Inbox\\logs',
    contentType: 'Auto',
    includeSidecars: true,
    includeExactArtworkSidecars: true,
    keepQualityTags: true,
    skipSamples: true,
    minimumVideoSizeMB: 20,
    moveUnmatched: false,
    removeEmptyFolders: false,
    enableOnlineLookup: false,
    tmdbApiKey: '',
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.json',
    ...overrides,
  }
}

function sourceFile(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

describe('VIDEO_EXTENSIONS / SAMPLE_PATTERN', () => {
  test('recognizes common video extensions', () => {
    expect(VIDEO_EXTENSIONS.has('.mkv')).toBe(true)
    expect(VIDEO_EXTENSIONS.has('.srt')).toBe(false)
  })

  test('matches "sample" as a whole word in a file stem', () => {
    expect(SAMPLE_PATTERN.test('movie.2020.sample')).toBe(true)
    expect(SAMPLE_PATTERN.test('sampled.footage')).toBe(false)
  })
})

describe('isExcluded', () => {
  test('excludes a file already under a configured destination root', () => {
    const file = sourceFile({ fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv' })
    expect(isExcluded(file, ['C:\\Library\\Movies'], 'C:\\Inbox')).toBe(true)
  })

  test('does not exclude a file under the source root even if a root matches it', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Inception.2010.mkv' })
    expect(isExcluded(file, ['C:\\Inbox'], 'C:\\Inbox')).toBe(false)
  })
})

describe('selectCandidateVideoFiles', () => {
  test('keeps a normal video file', () => {
    const file = sourceFile({})
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([file])
  })

  test('drops non-video files', () => {
    const file = sourceFile({ extension: '.srt' })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('drops files already under the movies/tv/unmatched destination', () => {
    const file = sourceFile({ fullPath: 'C:\\Library\\Movies\\x.mkv' })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('drops a small sample file when skipSamples is on', () => {
    const file = sourceFile({ baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('keeps a small sample file when skipSamples is off', () => {
    const file = sourceFile({ baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig({ skipSamples: false }))).toEqual([file])
  })
})
