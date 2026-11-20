import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from '../config.ts'
import type { OverwriteMode, PlanRow } from '../types.ts'
import { baseConfig } from '../testing/baseConfig.ts'
import {
  fakeMetadataEnvironment,
  matrixMetadata,
  thronesEpisodeMetadata,
} from '../testing/metadataFakes.ts'
import { buildExplorerFields } from './explorerFields.ts'
import type { MetadataEnvironment } from './metadataEnvironment.ts'
import { buildMetadataRows, type MetadataVideo, type WholeNodes } from './metadataRows.ts'

const allOutputs: Partial<ResolvedConfig> = {
  enableOnlineLookup: true,
  tmdbApiKey: 'key',
  writeFileTags: true,
  writeNfo: true,
  downloadArtwork: true,
  embedCoverArt: true,
}
const movieFolder = 'C:\\Library\\Movies\\The Matrix (1999)'
const showFolder = 'C:\\Library\\TV Shows\\Game of Thrones (2011)'

function movieVideo(extension = '.mkv', sizeBytes = 2 * 1024 ** 3): MetadataVideo {
  return {
    source: {
      fullPath: `C:\\Inbox\\The.Matrix.1999${extension}`,
      directoryName: 'C:\\Inbox',
      baseName: 'The.Matrix.1999',
      extension,
      sizeBytes,
    },
    targetPath: `${movieFolder}\\The Matrix (1999)${extension}`,
    showDirectory: null,
    mediaType: 'Movie',
    confidence: 'High',
    metadata: matrixMetadata(),
  }
}

function episodeVideo(season: number, episode: number): MetadataVideo {
  const code = `S0${season}E0${episode}`
  const metadata = thronesEpisodeMetadata(1)
  return {
    source: {
      fullPath: `C:\\Inbox\\GoT.${code}.mkv`,
      directoryName: 'C:\\Inbox',
      baseName: `GoT.${code}`,
      extension: '.mkv',
      sizeBytes: 1,
    },
    targetPath: `${showFolder}\\Season 0${season}\\Game of Thrones (2011) - ${code}.mkv`,
    showDirectory: showFolder,
    mediaType: 'TV',
    confidence: 'High',
    metadata: { ...metadata, season },
  }
}

function build(
  videos: MetadataVideo[],
  options: {
    config?: Partial<ResolvedConfig>
    environment?: Partial<MetadataEnvironment>
    existing?: string[]
    planned?: string[]
    overwrite?: OverwriteMode
    wholeNodes?: WholeNodes
  } = {},
) {
  const existing = new Set((options.existing ?? []).map((path) => path.toLowerCase()))
  const plannedTargets = new Set((options.planned ?? []).map((path) => path.toLowerCase()))
  const rows = buildMetadataRows({
    videos,
    config: baseConfig({ ...allOutputs, ...options.config }),
    context: { runId: 'r1', timestamp: 't1', mode: 'Apply' },
    environment: fakeMetadataEnvironment(options.environment),
    destinationExists: (path) => existing.has(path.toLowerCase()),
    plannedTargets,
    overwrite: options.overwrite ?? 'own',
    wholeNodes: options.wholeNodes,
  })
  return { rows, plannedTargets }
}

describe('buildMetadataRows for a movie', () => {
  test('plans tags, NFO and artwork in that order', () => {
    const { rows } = build([movieVideo()])
    expect(rows.map((row) => [row.action, row.status, row.destination])).toEqual([
      ['WriteTags', 'Planned', `${movieFolder}\\The Matrix (1999).mkv`],
      ['WriteNfo', 'Planned', `${movieFolder}\\The Matrix (1999).nfo`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\poster.jpg`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\folder.jpg`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\fanart.jpg`],
    ])
    expect(rows.every((row) => row.runId === 'r1' && row.mode === 'Apply' && row.mediaType === 'Movie')).toBe(true)
  })

  test('uses the video source for tags and NFO so excluding the video excludes them', () => {
    const { rows } = build([movieVideo()])
    expect(rows[0]?.source).toBe('C:\\Inbox\\The.Matrix.1999.mkv')
    expect(rows[1]?.source).toBe('C:\\Inbox\\The.Matrix.1999.mkv')
    expect(rows[2]?.source).toBe(movieFolder)
  })

  test('records the video on its tags, NFO and artwork rows', () => {
    const { rows } = build([movieVideo()])
    expect(rows.map((row) => row.videoSources)).toEqual(rows.map(() => ['C:\\Inbox\\The.Matrix.1999.mkv']))
  })

  test('carries a Matroska payload with a w500 cover', () => {
    const payload = build([movieVideo()]).rows[0]?.payload
    expect(payload?.kind).toBe('matroskaTags')
    if (payload?.kind !== 'matroskaTags') return
    expect(payload.segmentTitle).toBe('The Matrix')
    expect(payload.tagsXml).toContain('<Name>DIRECTOR</Name>')
    expect(payload.coverUrl).toBe('https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg')
  })

  test('carries the Explorer fields and a w342 artwork preview for display', () => {
    const { rows } = build([movieVideo()])
    const tags = rows[0]?.payload
    expect(tags?.kind === 'matroskaTags' && tags.fields).toEqual(buildExplorerFields(matrixMetadata()))
    const poster = rows[2]?.payload
    expect(poster?.kind === 'artwork' && poster.previewUrl).toBe(
      'https://image.tmdb.org/t/p/w342/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg',
    )
    const mp4 = build([movieVideo('.mp4')]).rows[0]?.payload
    expect(mp4?.kind === 'mp4Properties' && mp4.fields).toEqual(buildExplorerFields(matrixMetadata()))
  })

  test('leaves the cover out when embedCoverArt is off', () => {
    const payload = build([movieVideo()], { config: { embedCoverArt: false } }).rows[0]?.payload
    expect(payload?.kind === 'matroskaTags' && payload.coverUrl).toBeNull()
  })

  test('needs review when MKVToolNix is missing', () => {
    const row = build([movieVideo()], { environment: { mkvToolNixAvailable: false } }).rows[0]
    expect(row?.status).toBe('NeedsReview')
    expect(row?.reason).toContain('winget install MoritzBunkus.MKVToolNix')
  })

  test('warns that Explorer shows only the title without Icaros', () => {
    const row = build([movieVideo()], { environment: { mkvPropertyHandler: 'other' } }).rows[0]
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Icaros')
  })

  test('carries MP4 property values and warns about a full rewrite of a faststart file', () => {
    const row = build([movieVideo('.mp4')], { environment: { isMoovBeforeMdat: () => true } }).rows[0]
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Windows prepíše celý súbor (2.0 GB)')
    expect(row?.payload?.kind === 'mp4Properties' && row.payload.values['System.Title']).toBe('The Matrix')
    expect(row?.payload?.kind === 'mp4Properties' && row.payload.expectedTitle).toBe('The Matrix')
  })

  test('does not mention a rewrite for an MP4 with mdat first', () => {
    expect(build([movieVideo('.m4v')]).rows[0]?.reason).not.toContain('prepíše')
  })

  test('writes no tags into formats without tag support but still writes the NFO', () => {
    const actions = build([movieVideo('.avi')]).rows.map((row) => row.action)
    expect(actions).not.toContain('WriteTags')
    expect(actions).toContain('WriteNfo')
  })

  test('skips each output that is switched off', () => {
    expect(build([movieVideo()], { config: { writeFileTags: false } }).rows.map((row) => row.action)).not.toContain('WriteTags')
    expect(build([movieVideo()], { config: { writeNfo: false } }).rows.map((row) => row.action)).not.toContain('WriteNfo')
    expect(build([movieVideo()], { config: { downloadArtwork: false } }).rows.map((row) => row.action)).not.toContain('SaveArtwork')
    expect(build([movieVideo()], { config: { writeFileTags: false, writeNfo: false, downloadArtwork: false } }).rows).toEqual([])
  })
})

describe('buildMetadataRows NFO and artwork safety', () => {
  const nfoPath = `${movieFolder}\\The Matrix (1999).nfo`

  test('conflicts with an NFO another row already plans', () => {
    const row = build([movieVideo()], { planned: [nfoPath] }).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.status).toBe('Conflict')
  })

  test('skips a foreign NFO', () => {
    const row = build([movieVideo()], { existing: [nfoPath] }).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.status).toBe('Skipped')
    expect(row?.reason).toContain('Cudzí')
  })

  test('refreshes an NFO plexorg wrote earlier', () => {
    const row = build([movieVideo()], { existing: [nfoPath], environment: { isPlexorgNfo: () => true } }).rows.find(
      (entry) => entry.action === 'WriteNfo',
    )
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Obnoví')
  })

  test('marks an NFO refresh as an overwrite and a new NFO as not', () => {
    const nfoOf = (rows: PlanRow[]) => rows.find((entry) => entry.action === 'WriteNfo')?.payload
    const refreshed = build([movieVideo()], { existing: [nfoPath], environment: { isPlexorgNfo: () => true } }).rows
    expect(nfoOf(refreshed)).toMatchObject({ kind: 'nfo', overwrite: 'own' })
    expect(nfoOf(build([movieVideo()]).rows)).toMatchObject({ kind: 'nfo', overwrite: 'no' })
  })

  test('skips artwork that already exists and records planned targets', () => {
    const { rows, plannedTargets } = build([movieVideo()], { existing: [`${movieFolder}\\poster.jpg`] })
    const poster = rows.find((row) => row.destination.endsWith('poster.jpg'))
    expect(poster?.status).toBe('Skipped')
    expect(plannedTargets.has(`${movieFolder}\\fanart.jpg`.toLowerCase())).toBe(true)
    expect(plannedTargets.has(nfoPath.toLowerCase())).toBe(true)
  })

  test('carries NFO content that points back at its video', () => {
    const row = build([movieVideo()]).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.payload?.kind === 'nfo' && row.payload.videoPath).toBe(`${movieFolder}\\The Matrix (1999).mkv`)
    expect(row?.payload?.kind === 'nfo' && row.payload.content).toContain('<movie>')
  })
})

describe('buildMetadataRows overwrite modes', () => {
  const nfoPath = `${movieFolder}\\The Matrix (1999).nfo`
  const posterPath = `${movieFolder}\\poster.jpg`
  const nfoRowOf = (rows: PlanRow[]) => rows.find((entry) => entry.action === 'WriteNfo')

  test('fill skips an existing own nfo', () => {
    const { rows } = build([movieVideo()], { overwrite: 'none', existing: [nfoPath], environment: { isPlexorgNfo: () => true } })
    expect(nfoRowOf(rows)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('regenerate plans a foreign nfo for overwrite', () => {
    const { rows } = build([movieVideo()], { overwrite: 'all', existing: [nfoPath] })
    expect(nfoRowOf(rows)).toMatchObject({
      status: 'Planned',
      reason: 'Prepíše sa (pôvodný ide do zálohy).',
      payload: { kind: 'nfo', overwrite: 'any' },
    })
  })

  test('own mode refreshes an own nfo and skips a foreign one', () => {
    const own = build([movieVideo()], { overwrite: 'own', existing: [nfoPath], environment: { isPlexorgNfo: () => true } }).rows
    const foreign = build([movieVideo()], { overwrite: 'own', existing: [nfoPath] }).rows
    expect(nfoRowOf(own)).toMatchObject({ status: 'Planned', payload: { overwrite: 'own' } })
    expect(nfoRowOf(foreign)).toMatchObject({ status: 'Skipped', reason: 'Cudzí .nfo; neprepíše sa.' })
  })

  test('fill plans tags only for a video without nfo', () => {
    const tagged = build([movieVideo()], { overwrite: 'none', existing: [nfoPath] }).rows
    const untagged = build([movieVideo()], { overwrite: 'none' }).rows
    expect(tagged.map((row) => row.action)).not.toContain('WriteTags')
    expect(untagged.map((row) => row.action)).toContain('WriteTags')
    expect(build([movieVideo()], { overwrite: 'own', existing: [nfoPath] }).rows.map((row) => row.action)).toContain('WriteTags')
  })

  test('regenerate plans an existing image for overwrite', () => {
    const poster = (overwrite: OverwriteMode) =>
      build([movieVideo()], { overwrite, existing: [posterPath] }).rows.find((row) => row.destination === posterPath)
    expect(poster('all')).toMatchObject({
      status: 'Planned',
      reason: 'Prepíše sa (pôvodný ide do zálohy).',
      payload: { kind: 'artwork', overwrite: true },
    })
    expect(poster('own')).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
    expect(poster('none')).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('keeps the planned-twice conflict in every mode', () => {
    const modes: OverwriteMode[] = ['none', 'own', 'all']
    const statuses = modes.map((overwrite) => nfoRowOf(build([movieVideo()], { overwrite, planned: [nfoPath] }).rows)?.status)
    expect(statuses).toEqual(['Conflict', 'Conflict', 'Conflict'])
  })
})

describe('buildMetadataRows regenerating part of a show', () => {
  const showNfo = `${showFolder}\\tvshow.nfo`
  const showPoster = `${showFolder}\\poster.jpg`
  const seasonPoster = `${showFolder}\\season01-poster.jpg`
  const episodeNfo = `${showFolder}\\Season 01\\Game of Thrones (2011) - S01E01.nfo`
  const existing = [showNfo, showPoster, seasonPoster, episodeNfo]
  const rowAt = (rows: PlanRow[], destination: string) => rows.find((row) => row.destination === destination)
  const regenerate = (wholeNodes: WholeNodes) =>
    build([episodeVideo(1, 1)], { overwrite: 'all', existing, wholeNodes }).rows

  test('one episode keeps the show files and replaces its own nfo', () => {
    const rows = regenerate({ fullShows: new Set(), fullSeasons: new Set() })
    expect(rowAt(rows, showNfo)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
    expect(rowAt(rows, showPoster)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
    expect(rowAt(rows, seasonPoster)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
    expect(rowAt(rows, episodeNfo)).toMatchObject({ status: 'Planned', payload: { overwrite: 'any' } })
  })

  test('one episode still creates a show file that is missing', () => {
    const rows = build([episodeVideo(1, 1)], {
      overwrite: 'all',
      existing: [showPoster],
      wholeNodes: { fullShows: new Set(), fullSeasons: new Set() },
    }).rows
    expect(rowAt(rows, showNfo)).toMatchObject({ status: 'Planned', payload: { overwrite: 'no' } })
  })

  test('a whole season replaces its season poster only', () => {
    const rows = regenerate({ fullShows: new Set(), fullSeasons: new Set([`${showFolder}|1`]) })
    expect(rowAt(rows, seasonPoster)).toMatchObject({ status: 'Planned', payload: { overwrite: true } })
    expect(rowAt(rows, showNfo)).toMatchObject({ status: 'Skipped' })
    expect(rowAt(rows, showPoster)).toMatchObject({ status: 'Skipped' })
  })

  test('a whole show replaces its show files and season posters', () => {
    const rows = regenerate({ fullShows: new Set([showFolder.toUpperCase()]), fullSeasons: new Set([`${showFolder}|1`]) })
    expect(rowAt(rows, showNfo)).toMatchObject({ status: 'Planned', payload: { overwrite: 'any' } })
    expect(rowAt(rows, showPoster)).toMatchObject({ status: 'Planned', payload: { overwrite: true } })
    expect(rowAt(rows, seasonPoster)).toMatchObject({ status: 'Planned', payload: { overwrite: true } })
  })

  test('without a selection the show files are replaced as before', () => {
    const rows = build([episodeVideo(1, 1)], { overwrite: 'all', existing }).rows
    expect(rowAt(rows, showNfo)).toMatchObject({ status: 'Planned', payload: { overwrite: 'any' } })
  })
})

describe('buildMetadataRows Plex artwork', () => {
  const thumb = `${showFolder}\\Season 01\\Game of Thrones (2011) - S01E01.jpg`
  const plexPoster = `${showFolder}\\Season 01\\Season01.jpg`
  const rowAt = (rows: PlanRow[], destination: string) => rows.find((row) => row.destination === destination)

  test('episode thumb planned next to the video', () => {
    const { rows } = build([episodeVideo(1, 1)])
    expect(rowAt(rows, thumb)).toMatchObject({
      action: 'SaveArtwork',
      status: 'Planned',
      videoSources: ['C:\\Inbox\\GoT.S01E01.mkv'],
      payload: { kind: 'artwork', url: 'https://image.tmdb.org/t/p/original/9hGF3WUkBf7cSjMg0cdMDHJkByd.jpg', hidden: false, overwrite: false },
    })
  })

  test('no episode thumb when TMDb has no still or artwork download is off', () => {
    const metadata = thronesEpisodeMetadata(1)
    const noStill = { ...episodeVideo(1, 1), metadata: { ...metadata, episodes: metadata.episodes.map((details) => ({ ...details, stillPath: null })) } }
    expect(rowAt(build([noStill]).rows, thumb)).toBeUndefined()
    expect(rowAt(build([episodeVideo(1, 1)], { config: { downloadArtwork: false } }).rows, thumb)).toBeUndefined()
  })

  test('fill skips an existing thumb', () => {
    const { rows } = build([episodeVideo(1, 1)], { overwrite: 'none', existing: [thumb] })
    expect(rowAt(rows, thumb)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('own mode skips an existing thumb', () => {
    const { rows } = build([episodeVideo(1, 1)], { overwrite: 'own', existing: [thumb] })
    expect(rowAt(rows, thumb)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('regenerate overwrites the thumb of the selected episode', () => {
    const { rows } = build([episodeVideo(1, 1)], {
      overwrite: 'all',
      existing: [thumb],
      wholeNodes: { fullShows: new Set(), fullSeasons: new Set() },
    })
    expect(rowAt(rows, thumb)).toMatchObject({ status: 'Planned', reason: 'Prepíše sa (pôvodný ide do zálohy).', payload: { overwrite: true } })
  })

  test('skips a thumb another row already plans', () => {
    const { rows } = build([episodeVideo(1, 1)], { planned: [thumb] })
    expect(rowAt(rows, thumb)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('Season01.jpg planned in the season folder, none for specials', () => {
    const { rows } = build([episodeVideo(1, 1), episodeVideo(0, 1)])
    expect(rowAt(rows, plexPoster)).toMatchObject({
      action: 'SaveArtwork',
      status: 'Planned',
      videoSources: ['C:\\Inbox\\GoT.S01E01.mkv'],
    })
    const posters = rows.filter((row) => /\\Season\d\d\.jpg$/.test(row.destination))
    expect(posters.map((row) => row.destination)).toEqual([plexPoster])
    expect(rowAt(rows, `${showFolder}\\Season 00\\Season00.jpg`)).toBeUndefined()
  })

  test('Season01.jpg uses the same image as the Kodi season poster', () => {
    const { rows } = build([episodeVideo(1, 1)])
    const urlOf = (destination: string) => {
      const payload = rowAt(rows, destination)?.payload
      return payload?.kind === 'artwork' ? payload.url : null
    }
    expect(urlOf(plexPoster)).not.toBeNull()
    expect(urlOf(plexPoster)).toBe(urlOf(`${showFolder}\\season01-poster.jpg`))
  })

  test('single-episode regenerate keeps an existing Season01.jpg Skipped', () => {
    const { rows } = build([episodeVideo(1, 1)], {
      overwrite: 'all',
      existing: [plexPoster],
      wholeNodes: { fullShows: new Set(), fullSeasons: new Set() },
    })
    expect(rowAt(rows, plexPoster)).toMatchObject({ status: 'Skipped', reason: 'Už existuje.' })
  })

  test('a whole season regenerate overwrites Season01.jpg', () => {
    const { rows } = build([episodeVideo(1, 1)], {
      overwrite: 'all',
      existing: [plexPoster],
      wholeNodes: { fullShows: new Set(), fullSeasons: new Set([`${showFolder}|1`]) },
    })
    expect(rowAt(rows, plexPoster)).toMatchObject({ status: 'Planned', payload: { overwrite: true } })
  })
})

describe('buildMetadataRows for episodes', () => {
  const { rows } = build([episodeVideo(1, 1), episodeVideo(1, 2), episodeVideo(0, 1)])

  test('writes one tvshow.nfo per show with the show folder as source', () => {
    const showRows = rows.filter((row) => row.destination === `${showFolder}\\tvshow.nfo`)
    expect(showRows).toHaveLength(1)
    expect(showRows[0]?.source).toBe(showFolder)
    expect(showRows[0]?.payload?.kind === 'nfo' && showRows[0].payload.videoPath).toBeNull()
    expect(showRows[0]?.payload?.kind === 'nfo' && showRows[0].payload.content).toContain('<tvshow>')
  })

  test('records every episode of the show on its tvshow.nfo and artwork rows', () => {
    const episodes = ['C:\\Inbox\\GoT.S01E01.mkv', 'C:\\Inbox\\GoT.S01E02.mkv', 'C:\\Inbox\\GoT.S00E01.mkv']
    const showWide = rows.filter((row) => row.destination.endsWith('tvshow.nfo') || (row.action === 'SaveArtwork' && row.source === showFolder))
    expect(showWide).toHaveLength(6)
    expect(showWide.map((row) => row.videoSources)).toEqual(showWide.map(() => episodes))
  })

  test('records one episode on its own tags and NFO rows', () => {
    const own = rows.filter((row) => row.action === 'WriteTags' || (row.action === 'WriteNfo' && row.destination.includes('Season')))
    expect(own.map((row) => row.videoSources)).toEqual(own.map((row) => [row.source]))
  })

  test('writes one episode NFO per video', () => {
    expect(rows.filter((row) => row.action === 'WriteNfo' && row.destination.includes('Season'))).toHaveLength(3)
  })

  test('downloads show artwork once, with posters for the seasons present, then Plex posters and thumbs', () => {
    expect(rows.filter((row) => row.action === 'SaveArtwork').map((row) => row.destination)).toEqual([
      `${showFolder}\\poster.jpg`,
      `${showFolder}\\folder.jpg`,
      `${showFolder}\\fanart.jpg`,
      `${showFolder}\\season-specials-poster.jpg`,
      `${showFolder}\\season01-poster.jpg`,
      `${showFolder}\\Season 01\\Season01.jpg`,
      `${showFolder}\\Season 01\\Game of Thrones (2011) - S01E01.jpg`,
      `${showFolder}\\Season 01\\Game of Thrones (2011) - S01E02.jpg`,
      `${showFolder}\\Season 00\\Game of Thrones (2011) - S00E01.jpg`,
    ])
  })

  test('orders tags before NFOs before artwork', () => {
    const actions = rows.map((row) => row.action)
    expect(actions.lastIndexOf('WriteTags')).toBeLessThan(actions.indexOf('WriteNfo'))
    expect(actions.lastIndexOf('WriteNfo')).toBeLessThan(actions.indexOf('SaveArtwork'))
  })

  test('writes only the episode thumb as an image when the show folder is unknown', () => {
    const video = { ...episodeVideo(1, 1), showDirectory: null }
    const destinations = build([video]).rows.map((row) => row.destination)
    expect(destinations.some((destination) => destination.endsWith('tvshow.nfo'))).toBe(false)
    expect(destinations.filter((destination) => destination.endsWith('.jpg'))).toEqual([
      `${showFolder}\\Season 01\\Game of Thrones (2011) - S01E01.jpg`,
    ])
  })
})
