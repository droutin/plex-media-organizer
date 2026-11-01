import { describe, expect, test } from 'bun:test'
import type { SourceFile } from './parseTvEpisode.ts'
import { baseConfig } from './testing/baseConfig.ts'
import { isExcluded, SAMPLE_PATTERN, selectCandidateVideoFiles, VIDEO_EXTENSIONS } from './videoFiles.ts'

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

  test('drops a release sample over the size threshold when its stem ends with sample', () => {
    const file = sourceFile({ baseName: 'Star.Wars.Episode.IV.A.New.Hope.1977.1080p.BluRay.x264-LEGi0N.sample', sizeBytes: 100_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('keeps a large file with sample in the middle of its stem', () => {
    const file = sourceFile({ baseName: 'The.Sample.2020.1080p', sizeBytes: 2_000_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([file])
  })

  test('keeps a small sample file when skipSamples is off', () => {
    const file = sourceFile({ baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig({ skipSamples: false }))).toEqual([file])
  })
})
