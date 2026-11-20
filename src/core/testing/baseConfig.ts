import type { ResolvedConfig } from '../config.ts'

export function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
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
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.sqlite',
    writeFileTags: false,
    writeNfo: false,
    downloadArtwork: false,
    embedCoverArt: false,
    mkvToolNixPath: 'C:\\Program Files\\MKVToolNix',
    ...overrides,
  }
}
