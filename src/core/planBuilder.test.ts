import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan, computePlan, scanSourceFiles, type ComputePlanInput } from './planBuilder.ts'
import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import type { TitleOverride } from './types.ts'
import type { TmdbCache } from './tmdbCache.ts'
import type { TmdbClient } from './tmdbClient.ts'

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

function run(input: Partial<ComputePlanInput> & { allFiles: SourceFile[] }) {
  return computePlan({
    config: baseConfig(),
    runId: '20260101-120000',
    timestamp: '2026-01-01T12:00:00',
    mode: 'Preview',
    destinationExists: () => false,
    ...input,
  })
}

describe('computePlan', () => {
  test('plans a movie move to the Plex-convention path', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.1080p.BluRay.x264-GROUP.mkv',
      baseName: 'Inception.2010.1080p.BluRay.x264-GROUP',
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('Planned')
    expect(row?.mediaType).toBe('Movie')
    expect(row?.destination).toBe(
      'C:\\Library\\Movies\\Inception (2010)\\Inception (2010) [1080p BluRay x264].mkv',
    )
  })

  test('plans a TV episode move into its season folder', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Some Show S01E02.mkv',
      baseName: 'Some Show S01E02',
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.mediaType).toBe('TV')
    expect(row?.destination).toContain('C:\\Library\\TV Shows\\Some Show\\Season 01\\')
  })

  test('skips a sample video under the size threshold', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\movie.2020.sample.mkv',
      baseName: 'movie.2020.sample',
      sizeBytes: 10_000_000,
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('Skipped')
  })

  test('marks an unparseable file NeedsReview when moveUnmatched is off', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\random.mkv', baseName: 'random' })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('NeedsReview')
    expect(row?.destination).toBe('')
  })

  test('plans an unmatched-bucket move when moveUnmatched is on', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\random.mkv', baseName: 'random' })
    const [row] = run({
      allFiles: [file],
      config: baseConfig({ moveUnmatched: true, unmatchedPath: 'C:\\Library\\_Needs Review' }),
    })
    expect(row?.status).toBe('Planned')
    expect(row?.action).toBe('MoveUnmatched')
    expect(row?.destination).toBe('C:\\Library\\_Needs Review\\Unmatched\\random.mkv')
  })

  test('marks a file already at its target path AlreadyCorrect', () => {
    const file = sourceFile({
      fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv',
      directoryName: 'C:\\Library\\Movies\\Inception (2010)',
      baseName: 'Inception.2010',
    })
    const [row] = run({
      allFiles: [file],
      config: baseConfig({ sourcePath: 'C:\\Library\\Movies', keepQualityTags: false }),
    })
    expect(row?.status).toBe('AlreadyCorrect')
  })

  test('flags a conflict when the destination already exists on disk', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.mkv',
      baseName: 'Inception.2010',
    })
    const [row] = run({ allFiles: [file], destinationExists: () => true })
    expect(row?.status).toBe('Conflict')
  })

  test('flags a conflict when two files plan the same destination', () => {
    const fileA = sourceFile({ fullPath: 'C:\\Inbox\\a\\Inception.2010.mkv', directoryName: 'C:\\Inbox\\a', baseName: 'Inception.2010' })
    const fileB = sourceFile({ fullPath: 'C:\\Inbox\\b\\Inception.2010.mkv', directoryName: 'C:\\Inbox\\b', baseName: 'Inception.2010' })
    const rows = run({ allFiles: [fileA, fileB] })
    expect(rows[0]?.status).toBe('Planned')
    expect(rows[1]?.status).toBe('Conflict')
  })

  test('excludes files already under the configured movies destination', () => {
    const file = sourceFile({
      fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv',
      directoryName: 'C:\\Library\\Movies\\Inception (2010)',
      baseName: 'Inception (2010)',
    })
    const rows = run({ allFiles: [file] })
    expect(rows).toHaveLength(0)
  })

  test('plans a matching subtitle sidecar alongside its video', () => {
    const video = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.mkv',
      baseName: 'Inception.2010',
    })
    const subtitle = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.en.srt',
      baseName: 'Inception.2010.en',
      extension: '.srt',
    })
    const rows = run({ allFiles: [video, subtitle] })
    const sidecarRow = rows.find((row) => row.action === 'MoveSidecar')
    expect(sidecarRow?.status).toBe('Planned')
    expect(sidecarRow?.destination).toBe('C:\\Library\\Movies\\Inception (2010)\\Inception (2010).en.srt')
  })

  test('applies a movie title override, bypassing the missing-year rule', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const titleOverrides = new Map<string, TitleOverride>([
      ['c:\\inbox|kral lev', { kind: 'movie', title: 'The Lion King', year: 1994 }],
    ])
    const [row] = run({ allFiles: [file], titleOverrides })
    expect(row?.status).toBe('Planned')
    expect(row?.destination).toContain('The Lion King (1994)')
  })

  test('applies a TV title and episode-name override', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const titleOverrides = new Map<string, TitleOverride>([
      ['c:\\inbox|hra o truny s01e01', { kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming' }],
    ])
    const [row] = run({ allFiles: [file], titleOverrides })
    expect(row?.destination).toContain('Game of Thrones (2011)')
    expect(row?.destination).toContain('Winter Is Coming')
  })
})

describe('scanSourceFiles', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-scan-'))
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true })
    await writeFile(join(dir, 'Inception.2010.mkv'), '')
    await writeFile(join(dir, 'Show', 'Season 01', 'Show.S01E01.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('recursively lists every file with size and split name/extension', async () => {
    const files = await scanSourceFiles(dir)
    expect(files).toHaveLength(2)
    const nested = files.find((file) => file.baseName === 'Show.S01E01')
    expect(nested?.extension).toBe('.mkv')
    expect(nested?.directoryName).toBe(join(dir, 'Show', 'Season 01'))
  })
})

describe('buildPlan', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-buildplan-'))
    await writeFile(join(dir, 'Kral Lev.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function fakeCache(): TmdbCache {
    const store = new Map<string, unknown>()
    return {
      get: (key) => store.get(key),
      set: (key, value) => {
        store.set(key, value)
      },
      save: async () => {},
    }
  }

  test('skips TMDb enrichment entirely when disabled', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: false, tmdbApiKey: 'unused' })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', 'Preview')
    expect(plan[0]?.status).toBe('NeedsReview')
  })

  test('applies a TMDb override end-to-end when enabled with an injected client', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'test-key' })
    const client: TmdbClient = {
      searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }],
      searchTv: async () => [],
      getSeasonEpisodeNames: async () => ({}),
    }
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', 'Preview', {
      client,
      cache: fakeCache(),
    })
    expect(plan[0]?.status).toBe('Planned')
    expect(plan[0]?.destination).toContain('The Lion King (1994)')
  })

  test('applies a TMDb year and English episode name end-to-end for a real Italian release filename', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'test-key' })
    const seasonFolder = join(
      dir,
      'House.of.the.Dragon.S01.ITA.ENG.2160p.UHD.BluRay.x265-MeM.GP',
    )
    await mkdir(seasonFolder, { recursive: true })
    await writeFile(
      join(
        seasonFolder,
        'House.of.the.Dragon.S01E01.Gli.eredi.del.drago.ITA.ENG.2160p.UHD.BluRay.x265-MeM.GP.mkv',
      ),
      '',
    )

    const client: TmdbClient = {
      searchMovie: async () => [],
      searchTv: async () => [{ id: 94997, name: 'House of the Dragon', firstAirYear: 2022 }],
      getSeasonEpisodeNames: async (_showId, season) => {
        const names: Record<number, string> = {}
        if (season === 1) names[1] = 'The Heirs of the Dragon'
        return names
      },
    }
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', 'Preview', {
      client,
      cache: fakeCache(),
    })

    const row = plan.find((entry) => entry.mediaType === 'TV')
    expect(row?.status).toBe('Planned')
    expect(row?.destination).toContain('House of the Dragon (2022)')
    expect(row?.destination).toContain('The Heirs of the Dragon')
    expect(row?.destination).not.toContain('ITA')
    expect(row?.destination).not.toContain('ENG')
    expect(row?.destination).not.toContain('Gli eredi del drago')
  })
})
