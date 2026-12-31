import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPlan, buildTagPlan, computePlan, scanSourceFiles, selectedFiles, type ComputePlanInput } from './planBuilder.ts'
import { loadJsonFixture } from './metadata/fixtures/fixtures.ts'
import { fakeMetadataEnvironment, matrixMetadata, thronesEpisodeMetadata } from './testing/metadataFakes.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { baseConfig } from './testing/baseConfig.ts'
import { fakeTmdbCache, fakeTmdbClient, seasonWithEpisodeNames } from './testing/tmdbFakes.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from './tmdbSchemas.ts'
import type { TmdbMatch } from './types.ts'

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
    mode: 'Apply',
    destinationExists: () => false,
    scope: 'organize',
    overwrite: 'own',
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

  test('computePlan sets episode on a TV anchor row only', () => {
    const tv = sourceFile({ fullPath: 'C:\Inbox\Some Show S01E02.mkv', baseName: 'Some Show S01E02' })
    const movie = sourceFile({
      fullPath: 'C:\Inbox\Inception.2010.1080p.mkv',
      baseName: 'Inception.2010.1080p',
    })
    const rows = run({ allFiles: [tv, movie] })
    expect(rows.find((row) => row.mediaType === 'TV')?.episode).toEqual({
      show: 'Some Show',
      season: 1,
      episode: 2,
      episodeEnd: null,
    })
    expect(rows.find((row) => row.mediaType === 'Movie')?.episode).toBeUndefined()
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

  test('skips a release sample over the size threshold instead of planning a conflicting move', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Movie.2020.1080p.BluRay.x264-GRP.sample.mkv',
      baseName: 'Movie.2020.1080p.BluRay.x264-GRP.sample',
      sizeBytes: 100_000_000,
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

  test.each<[string, string[], string, string | null]>([
    ['the longer of two episode numbers', ['Show.S01E1', 'Show.S01E10'], 'Show.S01E10', 'Show.S01E10'],
    ['no video when its own edition conflicts', ['Alien.1979', 'Alien.1979.Directors.Cut'], 'Alien.1979.Directors.Cut.en', null],
    ['the only video, after a separator', ['Alien.1979'], 'Alien.1979 [en]', 'Alien.1979'],
    ['no video when the name goes on without a separator', ['Show.S01E1'], 'Show.S01E10', null],
    ['the only video, when a letter follows its last digit', ['Show.S01E02'], 'Show.S01E02CZ', 'Show.S01E02'],
    ['no video when another episode number follows', ['Show.S01E02'], 'Show.S01E02E03', null],
    ['no video when a letter follows a letter', ['Alien'], 'Aliens.1986', null],
    ['no video when its own is a sample', ['Alien.1979', 'Alien.1979.sample'], 'Alien.1979.sample.en', null],
  ])('gives a subtitle to %s', (_case, videos, subtitle, owner) => {
    const file = (baseName: string, extension: string) => sourceFile({ fullPath: `C:\\Inbox\\${baseName}${extension}`, baseName, extension })
    const samples = { sizeBytes: 1 }
    const allFiles = [...videos.map((name) => ({ ...file(name, '.mkv'), ...(name.endsWith('sample') ? samples : {}) })), file(subtitle, '.srt')]
    const owners = run({ allFiles }).flatMap((row) => (row.action === 'MoveSidecar' ? row.videoSources : []))
    expect(owners).toEqual(owner === null ? [] : [`C:\\Inbox\\${owner}.mkv`])
  })

  test('records the video a sidecar row moves with', () => {
    const video = sourceFile({ fullPath: 'C:\\Inbox\\Inception.2010.mkv', baseName: 'Inception.2010' })
    const subtitle = sourceFile({ fullPath: 'C:\\Inbox\\Inception.2010.en.srt', baseName: 'Inception.2010.en', extension: '.srt' })
    const sidecarRow = run({ allFiles: [video, subtitle] }).find((row) => row.action === 'MoveSidecar')
    expect(sidecarRow?.videoSources).toEqual(['C:\\Inbox\\Inception.2010.mkv'])
  })

  test('applies a movie title override, bypassing the missing-year rule', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const tmdbMatches = new Map<string, TmdbMatch>([
      ['c:\\inbox|kral lev', { kind: 'movie', title: 'The Lion King', year: 1994, metadata: null }],
    ])
    const [row] = run({ allFiles: [file], tmdbMatches })
    expect(row?.status).toBe('Planned')
    expect(row?.destination).toContain('The Lion King (1994)')
  })

  test('applies a TV title and episode-name override', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const tmdbMatches = new Map<string, TmdbMatch>([
      [
        'c:\\inbox|hra o truny s01e01',
        { kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming', metadata: null },
      ],
    ])
    const [row] = run({ allFiles: [file], tmdbMatches })
    expect(row?.destination).toContain('Game of Thrones (2011)')
    expect(row?.destination).toContain('Winter Is Coming')
  })
})

describe('scanSourceFiles', () => {
  test('rejects with the abort reason when the scan is cancelled', async () => {
    const signal = AbortSignal.abort()
    await expect(scanSourceFiles(import.meta.dir, signal)).rejects.toBe(signal.reason)
  })

  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-scan-'))
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true })
    await writeFile(join(dir, 'Inception.2010.mkv'), '')
    await writeFile(join(dir, 'Show', 'Season 01', 'Show.S01E01.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('splits off an extension in capital letters', async () => {
    const video = join(dir, 'Film.MKV')
    await writeFile(video, '')
    const { files } = await scanSourceFiles(dir)
    expect(files.find((file) => file.fullPath === video)).toMatchObject({ baseName: 'Film', extension: '.mkv' })
  })

  test('recursively lists every file with size and split name/extension', async () => {
    const { files, warnings } = await scanSourceFiles(dir)
    expect(files).toHaveLength(2)
    expect(warnings).toEqual([])
    const nested = files.find((file) => file.baseName === 'Show.S01E01')
    expect(nested?.extension).toBe('.mkv')
    expect(nested?.directoryName).toBe(join(dir, 'Show', 'Season 01'))
  })

  test('an unreadable entry becomes a warning, the rest is listed', async () => {
    const target = join(dir, 'gone')
    const dangling = join(dir, 'dangling')
    await mkdir(target)
    await symlink(target, dangling, 'junction')
    await rm(target, { recursive: true })

    const { files, warnings } = await scanSourceFiles(dir)

    expect(files).toHaveLength(2)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.path).toBe(dangling)
    expect(warnings[0]?.reason).toStartWith(`Súbor sa nedá prečítať: ${dangling} (`)
  })
})

describe('buildPlan', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-buildplan-'))
    await writeFile(join(dir, 'Kral Lev.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('lists an unreadable entry as a review row and plans the rest', async () => {
    const target = join(dir, 'gone')
    const dangling = join(dir, 'dangling')
    await mkdir(target)
    await symlink(target, dangling, 'junction')
    await rm(target, { recursive: true })
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: false, tmdbApiKey: 'unused' })

    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', { refresh: false })

    const row = plan.find((candidate) => candidate.source === dangling)
    expect(row?.action).toBe('Review')
    expect(row?.status).toBe('NeedsReview')
    expect(row?.reason).toStartWith('Súbor sa nedá prečítať:')
    expect(plan.some((candidate) => candidate.source === join(dir, 'Kral Lev.mkv'))).toBe(true)
  })

  test('skips TMDb enrichment entirely when disabled', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: false, tmdbApiKey: 'unused' })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', { refresh: false })
    expect(plan[0]?.status).toBe('NeedsReview')
  })

  test('applies a TMDb override end-to-end when enabled with an injected client', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'test-key' })
    const client = fakeTmdbClient({
      searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }],
    })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', {
      client,
      cache: fakeTmdbCache(),
      refresh: false,
    })
    expect(plan[0]?.status).toBe('Planned')
    expect(plan[0]?.destination).toContain('The Lion King (1994)')
  })

  test('buildPlan with refresh ignores a cached search', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'test-key' })
    const cache = { ...fakeTmdbCache(), get: () => [{ id: 2, title: 'Cached Title', releaseYear: 1994 }] }
    let searches = 0
    const client = fakeTmdbClient({
      searchMovie: async () => {
        searches += 1
        return [{ id: 1, title: 'The Lion King', releaseYear: 1994 }]
      },
    })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', { client, cache, refresh: true })
    expect(searches).toBe(1)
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

    const client = fakeTmdbClient({
      searchTv: async () => [{ id: 94997, name: 'House of the Dragon', originalName: 'House of the Dragon', firstAirYear: 2022 }],
      getSeason: async (_showId, season) => seasonWithEpisodeNames(season, season === 1 ? { 1: 'The Heirs of the Dragon' } : {}),
    })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', {
      client,
      cache: fakeTmdbCache(),
      refresh: false,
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

describe('computePlan metadata rows', () => {
  const metadataConfig = baseConfig({
    enableOnlineLookup: true,
    tmdbApiKey: 'key',
    writeFileTags: true,
    writeNfo: true,
    downloadArtwork: true,
  })
  const matrixFile = sourceFile({ fullPath: 'C:\\Inbox\\The.Matrix.1999.mkv', baseName: 'The.Matrix.1999' })
  const matrixMatch = (): Map<string, TmdbMatch> =>
    new Map([['c:\\inbox|the.matrix.1999', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]])

  test('adds metadata rows after the move, targeting the moved file', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.map((row) => row.action)).toEqual(['Move', 'WriteTags', 'WriteNfo', 'SaveArtwork', 'SaveArtwork', 'SaveArtwork'])
    expect(rows[1]?.destination).toBe(rows[0]?.destination)
    expect(rows[1]?.source).toBe(matrixFile.fullPath)
    expect(rows[2]?.destination).toBe('C:\\Library\\Movies\\The Matrix (1999)\\The Matrix (1999).nfo')
  })

  test('adds no metadata rows without a metadata environment', () => {
    const rows = run({ allFiles: [matrixFile], config: metadataConfig, tmdbMatches: matrixMatch() })
    expect(rows.map((row) => row.action)).toEqual(['Move'])
  })

  test('notes missing metadata on the move row', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: new Map([['c:\\inbox|the.matrix.1999', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: null }]]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reason).toContain('Metadáta z TMDb nedostupné.')
  })

  test('does not note missing metadata when TMDb found no match', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: new Map(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reason).not.toContain('Metadáta z TMDb nedostupné.')
  })

  test('writes nothing for a conflicting video', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
      destinationExists: (path) => path.endsWith('.mkv'),
    })
    expect(rows.map((row) => row.action)).toEqual(['Move'])
    expect(rows[0]?.status).toBe('Conflict')
  })

  test('writes nothing for a movie extra', () => {
    const trailer = sourceFile({
      fullPath: 'C:\\Inbox\\The.Matrix.1999-trailer.mkv',
      baseName: 'The.Matrix.1999-trailer',
    })
    const rows = run({
      allFiles: [trailer],
      config: metadataConfig,
      tmdbMatches: new Map([['c:\\inbox|the.matrix.1999-trailer', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.every((row) => row.action === 'Move')).toBe(true)
  })

  test('leaves the release NFO behind so the TMDb NFO takes its name', () => {
    const releaseNfo = sourceFile({
      fullPath: 'C:\\Inbox\\The.Matrix.1999.nfo',
      baseName: 'The.Matrix.1999',
      extension: '.nfo',
    })
    const rows = run({
      allFiles: [matrixFile, releaseNfo],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.find((row) => row.action === 'MoveSidecar')?.status).toBe('Skipped')
    expect(rows.find((row) => row.action === 'WriteNfo')?.status).toBe('Planned')
  })

  test('moves the release NFO as a sidecar when no NFO is written', () => {
    const releaseNfo = sourceFile({
      fullPath: 'C:\\Inbox\\The.Matrix.1999.nfo',
      baseName: 'The.Matrix.1999',
      extension: '.nfo',
    })
    const rows = run({
      allFiles: [matrixFile, releaseNfo],
      config: { ...metadataConfig, writeNfo: false },
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.find((row) => row.action === 'MoveSidecar')?.status).toBe('Planned')
  })
})

describe('computePlan tagInPlace scope', () => {
  const moviesRoot = 'C:\\Library\\Movies'
  const showsRoot = 'C:\\Library\\TV Shows'
  const tagConfig = (sourcePath: string, contentType: 'Movies' | 'TV') =>
    baseConfig({
      sourcePath,
      contentType,
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      moveUnmatched: true,
      unmatchedPath: 'C:\\Library\\_Review',
    })
  const organizedMovie = sourceFile({
    fullPath: `${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).mkv`,
    directoryName: `${moviesRoot}\\The Matrix (1999)`,
    baseName: 'The Matrix (1999)',
  })
  const movieMatch = (baseName: string, directory: string): Map<string, TmdbMatch> =>
    new Map([[`${directory}|${baseName}`.toLowerCase(), { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]])

  test('keeps an organized movie in place and writes metadata next to it', () => {
    const rows = run({
      allFiles: [organizedMovie],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
      mode: 'Tag',
      tmdbMatches: movieMatch(organizedMovie.baseName, organizedMovie.directoryName),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.map((row) => [row.action, row.status])).toEqual([
      ['None', 'AlreadyCorrect'],
      ['WriteNfo', 'Planned'],
    ])
    expect(rows[1]?.destination).toBe(`${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).nfo`)
    expect(rows[1]?.mode).toBe('Tag')
  })

  test('flags a misnamed file for review but still tags it where it is', () => {
    const misnamed = sourceFile({
      fullPath: `${moviesRoot}\\matrix\\The.Matrix.1999.mkv`,
      directoryName: `${moviesRoot}\\matrix`,
      baseName: 'The.Matrix.1999',
    })
    const rows = run({
      allFiles: [misnamed],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
      tmdbMatches: movieMatch(misnamed.baseName, misnamed.directoryName),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows[0]).toMatchObject({ action: 'Review', status: 'NeedsReview' })
    expect(rows[0]?.destination).toBe(`${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).mkv`)
    expect(rows[0]?.reason).toContain('Podľa Plex/TMDb by cieľ bol')
    expect(rows[1]?.destination).toBe(`${moviesRoot}\\matrix\\The.Matrix.1999.nfo`)
    expect(rows.some((row) => row.action === 'Move')).toBe(false)
  })

  test('plans no sidecars and does not move unmatched files', () => {
    const subtitle = sourceFile({
      fullPath: `${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).en.srt`,
      directoryName: `${moviesRoot}\\The Matrix (1999)`,
      baseName: 'The Matrix (1999).en',
      extension: '.srt',
    })
    const unknown = sourceFile({
      fullPath: `${moviesRoot}\\random.mkv`,
      directoryName: moviesRoot,
      baseName: 'random',
    })
    const rows = run({
      allFiles: [organizedMovie, subtitle, unknown],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
    })
    expect(rows.some((row) => row.action === 'MoveSidecar')).toBe(false)
    expect(rows.find((row) => row.source === unknown.fullPath)).toMatchObject({ action: 'Review', destination: '' })
  })

  test('finds the show folder under the TV library root', () => {
    const episodePath = `${showsRoot}\\Game of Thrones (2011)\\Season 01\\Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv`
    const episode = sourceFile({
      fullPath: episodePath,
      directoryName: `${showsRoot}\\Game of Thrones (2011)\\Season 01`,
      baseName: 'Game of Thrones (2011) - S01E01 - Winter Is Coming',
    })
    const rows = run({
      allFiles: [episode],
      config: tagConfig(showsRoot, 'TV'),
      scope: 'tagInPlace',
      tmdbMatches: new Map([
        [
          `${episode.directoryName}|${episode.baseName}`.toLowerCase(),
          { kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming', metadata: thronesEpisodeMetadata(1) },
        ],
      ]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows[0]).toMatchObject({ action: 'None', status: 'AlreadyCorrect' })
    expect(rows.map((row) => row.destination)).toContain(`${showsRoot}\\Game of Thrones (2011)\\tvshow.nfo`)
  })
})

describe('buildTagPlan', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-tagplan-'))
    await mkdir(join(dir, 'Movies', 'The Matrix (1999)'), { recursive: true })
    await mkdir(join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01'), { recursive: true })
    await writeFile(join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).mkv'), '')
    await writeFile(
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv'),
      '',
    )
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('tags both libraries in place', async () => {
    const config = baseConfig({
      sourcePath: join(dir, 'inbox-not-used'),
      moviesPath: join(dir, 'Movies'),
      tvShowsPath: join(dir, 'TV Shows'),
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      minimumVideoSizeMB: 0,
    })
    const client = fakeTmdbClient({
      searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
      searchTv: async () => [{ id: 1399, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }],
      getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
      getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
    })
    const rows = await buildTagPlan(config, 'r1', 't1', {
      client,
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
      overwrite: 'own',
      refresh: false,
    })
    expect(rows.every((row) => row.mode === 'Tag')).toBe(true)
    expect(rows.some((row) => row.action === 'Move')).toBe(false)
    const nfoTargets = rows.filter((row) => row.action === 'WriteNfo').map((row) => row.destination)
    expect(nfoTargets).toEqual([
      join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).nfo'),
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.nfo'),
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'tvshow.nfo'),
    ])
  })

  describe('selection', () => {
    const tmdbDetails = {
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
      getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
      getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
    }
    const libraryConfig = () =>
      baseConfig({
        moviesPath: join(dir, 'Movies'),
        tvShowsPath: join(dir, 'TV Shows'),
        enableOnlineLookup: true,
        tmdbApiKey: 'key',
        writeNfo: true,
        minimumVideoSizeMB: 0,
      })
    const episodePath = () =>
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv')

    test('tag plan for selected videos uses the nfo tmdb id without a search', async () => {
      await writeFile(join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E02 - The Kingsroad.mkv'), '')
      const client = fakeTmdbClient({
        ...tmdbDetails,
        searchMovie: async () => {
          throw new Error('searchMovie must not be called')
        },
        searchTv: async () => {
          throw new Error('searchTv must not be called')
        },
      })
      const rows = await buildTagPlan(libraryConfig(), 'r1', 't1', {
        client,
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
        overwrite: 'none',
        refresh: false,
        selection: {
          videos: [episodePath().toUpperCase()],
          tmdbIds: new Map([[episodePath(), 1399]]),
          fullShows: new Set(),
          fullSeasons: new Set(),
        },
      })
      expect(rows.filter((row) => row.action === 'WriteNfo').map((row) => row.destination)).toEqual([
        episodePath().replace('.mkv', '.nfo'),
        join(dir, 'TV Shows', 'Game of Thrones (2011)', 'tvshow.nfo'),
      ])
      expect(rows.filter((row) => row.action === 'None').map((row) => row.source)).toEqual([episodePath()])
      expect(rows.some((row) => row.source.includes('Matrix') || row.source.includes('S01E02'))).toBe(false)
    })

    test('overwrite all keeps show-level files when the disk holds an episode the selection lacks', async () => {
      const show = join(dir, 'TV Shows', 'Game of Thrones (2011)')
      const season = join(show, 'Season 01')
      const second = join(season, 'Game of Thrones (2011) - S01E02 - The Kingsroad.mkv')
      await writeFile(second, '')
      // The session scan saw E01 and E02 only; this one appeared afterwards.
      await writeFile(join(season, 'Game of Thrones (2011) - S01E03 - Lord Snow.mkv'), '')
      for (const file of ['tvshow.nfo', 'poster.jpg', 'season01-poster.jpg']) await writeFile(join(show, file), '')
      const rows = await buildTagPlan({ ...libraryConfig(), downloadArtwork: true }, 'r1', 't1', {
        client: fakeTmdbClient(tmdbDetails),
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
        overwrite: 'all',
        refresh: false,
        selection: {
          videos: [episodePath(), second],
          tmdbIds: new Map([[episodePath(), 1399], [second, 1399]]),
          fullShows: new Set([show]),
          fullSeasons: new Set([`${show}|1`]),
        },
      })
      const showWide = rows.filter((row) => [join(show, 'tvshow.nfo'), join(show, 'poster.jpg'), join(show, 'season01-poster.jpg')].includes(row.destination))
      expect(showWide.map((row) => row.status)).toEqual(['Skipped', 'Skipped', 'Skipped'])
    })

    test('tag plan without selection plans the whole library as before', async () => {
      const client = fakeTmdbClient({
        ...tmdbDetails,
        searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
        searchTv: async () => [{ id: 1399, name: 'Game of Thrones', originalName: 'Game of Thrones', firstAirYear: 2011 }],
      })
      const rows = await buildTagPlan(libraryConfig(), 'r1', 't1', {
        client,
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
        overwrite: 'own',
        refresh: false,
      })
      expect(rows.filter((row) => row.action === 'None').map((row) => row.source)).toEqual([
        join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).mkv'),
        episodePath(),
      ])
    })
  })

  test('reports a library folder that does not exist', async () => {
    const config = baseConfig({
      moviesPath: join(dir, 'Movies'),
      tvShowsPath: join(dir, 'Missing'),
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      minimumVideoSizeMB: 0,
    })
    const rows = await buildTagPlan(config, 'r1', 't1', {
      client: fakeTmdbClient(),
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
      overwrite: 'own',
      refresh: false,
    })
    const missingRoot = join(dir, 'Missing')
    expect(rows.filter((row) => row.source.startsWith(missingRoot))).toEqual([
      {
        runId: 'r1', timestamp: 't1', mode: 'Tag', action: 'Review', mediaType: 'Directory',
        source: missingRoot, destination: '', status: 'NeedsReview', confidence: '',
        reason: 'Priečinok knižnice neexistuje; preskočený.',
      },
    ])
    expect(rows.every((row) => row.source.startsWith(join(dir, 'Movies')) || row.source === missingRoot)).toBe(true)
  })
})

describe('buildPlan metadata', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-buildplan-metadata-'))
    await writeFile(join(dir, 'The.Matrix.1999.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('plans metadata rows when an output is enabled', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'key', writeNfo: true, minimumVideoSizeMB: 0 })
    const client = fakeTmdbClient({
      searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
    })
    const rows = await buildPlan(config, 'r1', 't1', {
      client,
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
      refresh: false,
    })
    expect(rows.map((row) => row.action)).toEqual(['Move', 'WriteNfo'])
  })
})

describe('selectedFiles', () => {
  const file = (name: string, directory = 'C:/Movies/Movie (2000)'): SourceFile => {
    const extension = name.slice(name.lastIndexOf('.'))
    return { fullPath: `${directory}/${name}`, directoryName: directory, baseName: name.slice(0, -extension.length), extension, sizeBytes: 1 }
  }
  const video = file('Movie (2000).mkv')

  test('keeps sidecars named like the video or continuing its name after a dot or a dash', () => {
    const sidecars = [file('Movie (2000).nfo'), file('Movie (2000).en.srt'), file('Movie (2000)-poster.jpg')]
    expect(selectedFiles([video, ...sidecars], [video.fullPath])).toEqual([video, ...sidecars])
  })

  test('drops a file that only shares the start of the name and other videos', () => {
    const directorsCut = file("Movie (2000) - Director's Cut.srt")
    const otherVideo = file("Movie (2000) - Director's Cut.mkv")
    expect(selectedFiles([video, directorsCut, otherVideo], [video.fullPath])).toEqual([video])
  })
})
