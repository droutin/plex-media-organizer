import { describe, expect, test } from 'bun:test'
import { basename } from 'node:path'
import { matrixFields } from './testing/metadataFakes.ts'
import { buildPlanItemDetail } from './planDetail.ts'
import type { MetadataPayload, PlanRow } from './types.ts'

const inbox = 'C:\\Inbox'
const movieFolder = 'C:\\Library\\Movies\\Movie (2020)'
const movieSource = `${inbox}\\Movie.2020.mkv`
const movieTarget = `${movieFolder}\\Movie (2020).mkv`
const tvRoot = 'C:\\Library\\TV Shows'
const showA = `${tvRoot}\\Show A (2011)`
const showB = `${tvRoot}\\Show B (2012)`

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1',
    timestamp: 't1',
    mode: 'Apply',
    action: 'Move',
    mediaType: 'Movie',
    source: movieSource,
    destination: movieTarget,
    status: 'Planned',
    confidence: 'High',
    reason: '',
    ...overrides,
  }
}

const mkvTags: MetadataPayload = {
  kind: 'matroskaTags',
  segmentTitle: 'The Matrix',
  tagsXml: '<Tags/>',
  coverUrl: 'https://image.tmdb.org/t/p/w500/cover.jpg',
  fields: matrixFields(),
}

const mp4Tags: MetadataPayload = {
  kind: 'mp4Properties',
  values: {},
  expectedTitle: 'The Matrix',
  fields: matrixFields(),
}

function nfo(content: string): MetadataPayload {
  return { kind: 'nfo', content, videoPath: null }
}

function poster(url: string, hidden = false): MetadataPayload {
  return { kind: 'artwork', url, previewUrl: `${url}-small`, hidden }
}

function episodeRows(show: string, code: string): PlanRow[] {
  const source = `${inbox}\\${code}.mkv`
  const destination = `${show}\\Season 01\\${code}.mkv`
  return [
    row({ mediaType: 'TV', source, destination }),
    row({ action: 'WriteNfo', mediaType: 'TV', source, destination: `${show}\\Season 01\\${code}.nfo`, payload: nfo(`episode ${code}`) }),
  ]
}

function showRows(show: string, name: string): PlanRow[] {
  return [
    row({ action: 'WriteNfo', mediaType: 'TV', source: show, destination: `${show}\\tvshow.nfo`, payload: nfo(`tvshow ${name}`) }),
    row({ action: 'SaveArtwork', mediaType: 'TV', source: show, destination: `${show}\\poster.jpg`, payload: poster(`https://x/${name}-poster`) }),
    row({ action: 'SaveArtwork', mediaType: 'TV', source: show, destination: `${show}\\season01-poster.jpg`, payload: poster(`https://x/${name}-season1`) }),
  ]
}

describe('buildPlanItemDetail for a movie', () => {
  const rows: PlanRow[] = [
    row({}),
    row({ action: 'WriteTags', destination: movieTarget, payload: mkvTags, reason: 'Tagy do MKV' }),
    row({ action: 'WriteNfo', destination: `${movieFolder}\\Movie (2020).nfo`, payload: nfo('<movie/>') }),
    row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\poster.jpg`, payload: poster('https://x/p') }),
    row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\folder.jpg`, payload: poster('https://x/p', true) }),
    row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie.2020.en.srt`, destination: `${movieFolder}\\Movie (2020).en.srt`, ownerSource: movieSource }),
    row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: 'C:\\Other\\Movie.2020.en.srt', destination: 'C:\\Elsewhere\\x.srt', ownerSource: 'C:\\Other\\Movie.2020.mkv' }),
  ]

  test('gathers name, folder, tags, NFO, artwork and sidecars of the clicked video', () => {
    const detail = buildPlanItemDetail(rows, movieSource)
    expect(detail?.row).toEqual({
      action: 'Move', mediaType: 'Movie', source: movieSource, destination: movieTarget, status: 'Planned', reason: '',
    })
    expect(detail?.name).toEqual({ from: 'Movie.2020.mkv', to: 'Movie (2020).mkv' })
    expect(detail?.folder).toEqual({ from: inbox, to: movieFolder })
    expect(detail?.tags).toMatchObject({ container: 'MKV', title: 'The Matrix', status: 'Planned', reason: 'Tagy do MKV' })
    expect(detail?.tags?.fields).toContainEqual({ label: 'Title', value: 'The Matrix' })
    expect(detail?.nfos).toEqual([{ destination: `${movieFolder}\\Movie (2020).nfo`, content: '<movie/>', status: 'Planned', reason: '' }])
    expect(detail?.artwork).toEqual([
      { fileName: 'poster.jpg', destination: `${movieFolder}\\poster.jpg`, previewUrl: 'https://x/p-small', hidden: false, status: 'Planned', reason: '' },
      { fileName: 'folder.jpg', destination: `${movieFolder}\\folder.jpg`, previewUrl: 'https://x/p-small', hidden: true, status: 'Planned', reason: '' },
    ])
    expect(detail?.sidecars).toEqual([
      { source: `${inbox}\\Movie.2020.en.srt`, destination: `${movieFolder}\\Movie (2020).en.srt`, status: 'Planned', reason: '' },
    ])
  })

  test('opens the same video from any of its rows and from a folder artwork row', () => {
    const fromTags = buildPlanItemDetail(rows, movieSource)
    expect(buildPlanItemDetail(rows, movieFolder)?.row).toEqual(fromTags?.row)
    expect(buildPlanItemDetail(rows, movieFolder)?.tags).toEqual(fromTags?.tags)
  })

  test('matches the source case-insensitively', () => {
    const detail = buildPlanItemDetail(rows, movieSource.toUpperCase())
    expect(detail?.row.source).toBe(movieSource)
    expect(detail?.tags?.container).toBe('MKV')
  })

  test('returns null for a source no row has', () => {
    expect(buildPlanItemDetail(rows, 'C:\\Nowhere\\x.mkv')).toBeNull()
  })

  test('keeps a Conflict move as the anchor of its video', () => {
    const conflict = [row({ status: 'Conflict', reason: 'Cieľ už existuje' }), ...rows.slice(1)]
    const detail = buildPlanItemDetail(conflict, movieSource)
    expect(detail?.row.status).toBe('Conflict')
    expect(detail?.name.to).toBe('Movie (2020).mkv')
  })

  test('gives a Conflict anchor no tags, NFO, artwork or sidecars', () => {
    const conflict = [row({ status: 'Conflict', reason: 'Cieľ už existuje' }), ...rows.slice(1)]
    expect(buildPlanItemDetail(conflict, movieSource)).toMatchObject({ tags: null, nfos: [], artwork: [], sidecars: [] })
  })

  test('shows an unchanged name with from equal to to', () => {
    const inPlace = row({ action: 'None', status: 'AlreadyCorrect', source: movieTarget, destination: movieTarget })
    const detail = buildPlanItemDetail([inPlace], movieTarget)
    expect(detail?.name.from).toBe(detail?.name.to)
    expect(detail?.folder.from).toBe(detail?.folder.to)
  })
})

describe('buildPlanItemDetail tags', () => {
  test('gives an MKV the cover URL as planned', () => {
    const tags = buildPlanItemDetail([row({}), row({ action: 'WriteTags', payload: mkvTags })], movieSource)?.tags
    expect(tags?.container === 'MKV' && tags.coverUrl).toBe('https://image.tmdb.org/t/p/w500/cover.jpg')
  })

  test('gives an MP4 the expected title and no cover', () => {
    const tags = buildPlanItemDetail([row({}), row({ action: 'WriteTags', payload: mp4Tags })], movieSource)?.tags
    expect(tags?.container).toBe('MP4')
    expect(tags?.title).toBe('The Matrix')
    expect(tags && 'coverUrl' in tags).toBe(false)
  })

  test('ignores rows without the expected payload instead of throwing', () => {
    const detail = buildPlanItemDetail(
      [
        row({}),
        row({ action: 'WriteTags' }),
        row({ action: 'WriteNfo', payload: poster('https://x/p') }),
        row({ action: 'SaveArtwork', source: movieFolder, payload: nfo('x') }),
      ],
      movieSource,
    )
    expect(detail?.tags).toBeNull()
    expect(detail?.nfos).toEqual([])
    expect(detail?.artwork).toEqual([])
  })
})

describe('buildPlanItemDetail for tag in place', () => {
  test('uses the source as the video path of a Review row', () => {
    const rows = [
      row({ action: 'Review', status: 'NeedsReview', source: `${inbox}\\Movie.mkv`, destination: movieTarget }),
      row({ action: 'WriteTags', source: `${inbox}\\Movie.mkv`, destination: `${inbox}\\Movie.mkv`, payload: mkvTags }),
      row({ action: 'SaveArtwork', source: inbox, destination: `${inbox}\\poster.jpg`, payload: poster('https://x/p') }),
      row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\poster.jpg`, payload: poster('https://x/q') }),
    ]
    const detail = buildPlanItemDetail(rows, `${inbox}\\Movie.mkv`)
    expect(detail?.name).toEqual({ from: 'Movie.mkv', to: 'Movie.mkv' })
    expect(detail?.folder).toEqual({ from: inbox, to: inbox })
    expect(detail?.artwork.map((artwork) => artwork.destination)).toEqual([`${inbox}\\poster.jpg`])
  })
})

describe('buildPlanItemDetail for an unmatched file in tag mode', () => {
  const unknown = row({ action: 'Review', mediaType: 'Unknown', status: 'NeedsReview', source: `${inbox}\\Unknown.mkv`, destination: '' })
  const rows = [
    unknown,
    row({ source: `${inbox}\\Real.mkv`, destination: `${inbox}\\Real.mkv`, action: 'Review', status: 'NeedsReview' }),
    row({ action: 'SaveArtwork', source: inbox, destination: `${inbox}\\poster.jpg`, payload: poster('https://x/p') }),
    row({ action: 'WriteNfo', source: inbox, destination: `${inbox}\\Real.nfo`, payload: nfo('<movie/>') }),
  ]

  test('describes the Unknown row without artwork or NFO', () => {
    expect(buildPlanItemDetail(rows, unknown.source)).toMatchObject({ tags: null, nfos: [], artwork: [], sidecars: [] })
  })

  test('opens the real video from a folder row instead of the Unknown row', () => {
    expect(buildPlanItemDetail(rows, inbox)?.row.source).toBe(`${inbox}\\Real.mkv`)
  })
})

describe('buildPlanItemDetail for TV', () => {
  const rows = [
    ...episodeRows(showA, 'A.S01E01'),
    ...episodeRows(showA, 'A.S01E02'),
    ...episodeRows(showB, 'B.S01E01'),
    ...showRows(showA, 'a'),
    ...showRows(showB, 'b'),
  ]

  test('gives an episode its own NFO, the tvshow.nfo and artwork of its show only', () => {
    const detail = buildPlanItemDetail(rows, `${inbox}\\A.S01E02.mkv`)
    expect(detail?.nfos.map((entry) => entry.content)).toEqual(['episode A.S01E02', 'tvshow a'])
    expect(detail?.artwork.map((artwork) => artwork.previewUrl)).toEqual(['https://x/a-poster-small', 'https://x/a-season1-small'])
    expect(detail?.artwork.map((artwork) => artwork.fileName)).toEqual(['poster.jpg', 'season01-poster.jpg'])
  })

  test('opens the first video of the show from a show folder row', () => {
    expect(buildPlanItemDetail(rows, showA)?.row.source).toBe(`${inbox}\\A.S01E01.mkv`)
    expect(buildPlanItemDetail(rows, showB)?.row.source).toBe(`${inbox}\\B.S01E01.mkv`)
  })
})

describe('buildPlanItemDetail without a video behind the row', () => {
  test('describes the clicked row by name only', () => {
    const sample = row({ action: 'Skip', mediaType: 'Unknown', source: `${inbox}\\sample.mkv`, destination: '', status: 'Skipped', reason: 'Sample' })
    const detail = buildPlanItemDetail([sample, ...showRows(showA, 'a')], sample.source)
    expect(detail?.row).toEqual({ action: 'Skip', mediaType: 'Unknown', source: sample.source, destination: '', status: 'Skipped', reason: 'Sample' })
    expect(detail?.name).toEqual({ from: 'sample.mkv', to: 'sample.mkv' })
    expect(detail).toMatchObject({ tags: null, nfos: [], artwork: [], sidecars: [] })
  })

  test('shows the real move of a row that has a destination', () => {
    const moved = row({ action: 'MoveUnmatched', mediaType: 'Unknown', source: `${inbox}\\x.mkv`, destination: 'C:\\Library\\Unmatched\\x.mkv' })
    const detail = buildPlanItemDetail([moved], moved.source)
    expect(detail?.name).toEqual({ from: 'x.mkv', to: 'x.mkv' })
    expect(detail?.folder).toEqual({ from: inbox, to: 'C:\\Library\\Unmatched' })
  })

  test('describes a folder row with no video under it as itself', () => {
    const rows = showRows(showA, 'a')
    const detail = buildPlanItemDetail(rows, showA)
    expect(detail?.row.action).toBe('WriteNfo')
    expect(detail).toMatchObject({ tags: null, nfos: [], artwork: [], sidecars: [] })
  })
})

describe('buildPlanItemDetail sidecars', () => {
  const rows = [
    row({ source: `${inbox}\\Movie.mkv` }),
    row({ source: `${inbox}\\Movie 2.mkv`, destination: `${movieFolder}\\Movie 2.mkv`, status: 'Conflict' }),
    row({
      action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie 2.srt`, destination: `${movieFolder}\\Movie 2.srt`,
      ownerSource: `${inbox}\\Movie.mkv`,
    }),
  ]

  test('gives a sidecar to the video that owns it, not to a video with a longer matching name', () => {
    expect(buildPlanItemDetail(rows, `${inbox}\\Movie.mkv`)?.sidecars.map((entry) => basename(entry.source))).toEqual(['Movie 2.srt'])
    expect(buildPlanItemDetail(rows, `${inbox}\\Movie 2.mkv`)?.sidecars).toEqual([])
  })

  test('ignores a sidecar row without an owner', () => {
    const orphan = row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie.srt`, destination: `${movieFolder}\\Movie.srt` })
    expect(buildPlanItemDetail([rows[0] as PlanRow, orphan], `${inbox}\\Movie.mkv`)?.sidecars).toEqual([])
  })
})
