import { describe, expect, test } from 'bun:test'
import { basename } from 'node:path'
import { matrixFields } from './testing/metadataFakes.ts'
import { buildPlanItemDetail, withPreviousFiles } from './planDetail.ts'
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

function nfo(content: string, overwrite = false): MetadataPayload {
  return { kind: 'nfo', content, videoPath: null, overwrite: overwrite ? 'any' : 'no' }
}

function poster(url: string, hidden = false, overwrite = false): MetadataPayload {
  return { kind: 'artwork', url, previewUrl: `${url}-small`, hidden, overwrite }
}

function episodeRows(show: string, code: string): PlanRow[] {
  const source = `${inbox}\\${code}.mkv`
  const destination = `${show}\\Season 01\\${code}.mkv`
  return [
    row({ mediaType: 'TV', source, destination }),
    row({ action: 'WriteNfo', mediaType: 'TV', source, destination: `${show}\\Season 01\\${code}.nfo`, payload: nfo(`episode ${code}`), videoSources: [source] }),
  ]
}

function showRows(show: string, name: string, videoSources: string[]): PlanRow[] {
  return [
    row({ action: 'WriteNfo', mediaType: 'TV', source: show, destination: `${show}\\tvshow.nfo`, payload: nfo(`tvshow ${name}`), videoSources }),
    row({ action: 'SaveArtwork', mediaType: 'TV', source: show, destination: `${show}\\poster.jpg`, payload: poster(`https://x/${name}-poster`), videoSources }),
    row({ action: 'SaveArtwork', mediaType: 'TV', source: show, destination: `${show}\\season01-poster.jpg`, payload: poster(`https://x/${name}-season1`), videoSources }),
  ]
}

describe('buildPlanItemDetail for a movie', () => {
  const rows: PlanRow[] = [
    row({}),
    row({ action: 'WriteTags', destination: movieTarget, payload: mkvTags, reason: 'Tagy do MKV', videoSources: [movieSource] }),
    row({ action: 'WriteNfo', destination: `${movieFolder}\\Movie (2020).nfo`, payload: nfo('<movie/>'), videoSources: [movieSource] }),
    row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\poster.jpg`, payload: poster('https://x/p'), videoSources: [movieSource] }),
    row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\folder.jpg`, payload: poster('https://x/p', true), videoSources: [movieSource] }),
    row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie.2020.en.srt`, destination: `${movieFolder}\\Movie (2020).en.srt`, videoSources: [movieSource] }),
    row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: 'C:\\Other\\Movie.2020.en.srt', destination: 'C:\\Elsewhere\\x.srt', videoSources: ['C:\\Other\\Movie.2020.mkv'] }),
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
    expect(detail?.nfos).toEqual([
      { destination: `${movieFolder}\\Movie (2020).nfo`, content: '<movie/>', previous: null, status: 'Planned', reason: '' },
    ])
    expect(detail?.artwork).toEqual([
      { itemKey: movieSource, fileName: 'poster.jpg', destination: `${movieFolder}\\poster.jpg`, previewUrl: 'https://x/p-small', previousPath: null, hidden: false, status: 'Planned', reason: '' },
      { itemKey: movieSource, fileName: 'folder.jpg', destination: `${movieFolder}\\folder.jpg`, previewUrl: 'https://x/p-small', previousPath: null, hidden: true, status: 'Planned', reason: '' },
    ])
    expect(detail?.sidecars).toEqual([
      { itemKey: movieSource, source: `${inbox}\\Movie.2020.en.srt`, destination: `${movieFolder}\\Movie (2020).en.srt`, status: 'Planned', reason: '' },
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

  test('opens the full detail of the video from one of its sidecar rows', () => {
    const fromVideo = buildPlanItemDetail(rows, movieSource)
    expect(buildPlanItemDetail(rows, `${inbox}\\Movie.2020.en.srt`)).toEqual(fromVideo)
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
    const ownedByOthers = rows.slice(1).map((entry): PlanRow => ({ ...entry, videoSources: ['C:\\Other\\Movie.2020.mkv'] }))
    const conflict = [row({ status: 'Conflict', reason: 'Cieľ už existuje' }), ...ownedByOthers]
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
    const tags = buildPlanItemDetail([row({}), row({ action: 'WriteTags', payload: mkvTags, videoSources: [movieSource] })], movieSource)?.tags
    expect(tags?.container === 'MKV' && tags.coverUrl).toBe('https://image.tmdb.org/t/p/w500/cover.jpg')
  })

  test('gives an MP4 the expected title and no cover', () => {
    const tags = buildPlanItemDetail([row({}), row({ action: 'WriteTags', payload: mp4Tags, videoSources: [movieSource] })], movieSource)?.tags
    expect(tags?.container).toBe('MP4')
    expect(tags?.title).toBe('The Matrix')
    expect(tags && 'coverUrl' in tags).toBe(false)
  })

  test('ignores rows without the expected payload instead of throwing', () => {
    const detail = buildPlanItemDetail(
      [
        row({}),
        row({ action: 'WriteTags', videoSources: [movieSource] }),
        row({ action: 'WriteNfo', payload: poster('https://x/p'), videoSources: [movieSource] }),
        row({ action: 'SaveArtwork', source: movieFolder, payload: nfo('x'), videoSources: [movieSource] }),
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
      row({ action: 'WriteTags', source: `${inbox}\\Movie.mkv`, destination: `${inbox}\\Movie.mkv`, payload: mkvTags, videoSources: [`${inbox}\\Movie.mkv`] }),
      row({ action: 'SaveArtwork', source: inbox, destination: `${inbox}\\poster.jpg`, payload: poster('https://x/p'), videoSources: [`${inbox}\\Movie.mkv`] }),
      row({ action: 'SaveArtwork', source: movieFolder, destination: `${movieFolder}\\poster.jpg`, payload: poster('https://x/q'), videoSources: ['C:\\Other\\Movie.mkv'] }),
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
    row({ action: 'SaveArtwork', source: inbox, destination: `${inbox}\\poster.jpg`, payload: poster('https://x/p'), videoSources: [`${inbox}\\Real.mkv`] }),
    row({ action: 'WriteNfo', source: inbox, destination: `${inbox}\\Real.nfo`, payload: nfo('<movie/>'), videoSources: [`${inbox}\\Real.mkv`] }),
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
    ...showRows(showA, 'a', [`${inbox}\\A.S01E01.mkv`, `${inbox}\\A.S01E02.mkv`]),
    ...showRows(showB, 'b', [`${inbox}\\B.S01E01.mkv`]),
  ]

  test('gives an episode its own NFO, the tvshow.nfo and artwork of its show only', () => {
    const detail = buildPlanItemDetail(rows, `${inbox}\\A.S01E02.mkv`)
    expect(detail?.nfos.map((entry) => entry.content)).toEqual(['episode A.S01E02', 'tvshow a'])
    expect(detail?.artwork.map((artwork) => artwork.previewUrl)).toEqual(['https://x/a-poster-small', 'https://x/a-season1-small'])
    expect(detail?.artwork.map((artwork) => artwork.fileName)).toEqual(['poster.jpg', 'season01-poster.jpg'])
  })

  test('shows a folder several episodes share with its own files only', () => {
    const detail = buildPlanItemDetail(rows, showA)
    expect(detail).toMatchObject({ name: { to: 'Show A (2011)' }, folder: { to: showA }, tags: null })
    expect(detail?.nfos.map((entry) => entry.content)).toEqual(['tvshow a'])
    expect(detail?.artwork.map((artwork) => artwork.fileName)).toEqual(['poster.jpg', 'season01-poster.jpg'])
  })

  test('opens the only video of a show from its folder row', () => {
    expect(buildPlanItemDetail(rows, showB)?.row.source).toBe(`${inbox}\\B.S01E01.mkv`)
  })
})

describe('buildPlanItemDetail without a video behind the row', () => {
  test('describes the clicked row by name only', () => {
    const sample = row({ action: 'Skip', mediaType: 'Unknown', source: `${inbox}\\sample.mkv`, destination: '', status: 'Skipped', reason: 'Sample' })
    const detail = buildPlanItemDetail([sample, ...showRows(showA, 'a', [])], sample.source)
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
    const rows = showRows(showA, 'a', [])
    const detail = buildPlanItemDetail(rows, showA)
    expect(detail?.row.action).toBe('WriteNfo')
    expect(detail).toMatchObject({ tags: null, nfos: [], artwork: [], sidecars: [] })
  })
})

describe('buildPlanItemDetail sidecars', () => {
  const movie = row({ source: `${inbox}\\Movie.mkv` })
  const rows = [
    movie,
    row({ source: `${inbox}\\Movie 2.mkv`, destination: `${movieFolder}\\Movie 2.mkv`, status: 'Conflict' }),
    row({
      action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie 2.srt`, destination: `${movieFolder}\\Movie 2.srt`,
      videoSources: [`${inbox}\\Movie.mkv`],
    }),
  ]

  test('gives a sidecar to the video that owns it, not to a video with a longer matching name', () => {
    expect(buildPlanItemDetail(rows, `${inbox}\\Movie.mkv`)?.sidecars.map((entry) => basename(entry.source))).toEqual(['Movie 2.srt'])
    expect(buildPlanItemDetail(rows, `${inbox}\\Movie 2.mkv`)?.sidecars).toEqual([])
  })

  test('ignores a sidecar row without an owner', () => {
    const orphan = row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie.srt`, destination: `${movieFolder}\\Movie.srt` })
    expect(buildPlanItemDetail([movie, orphan], `${inbox}\\Movie.mkv`)?.sidecars).toEqual([])
  })
})

describe('buildPlanItemDetail with recorded ownership', () => {
  test('opens the next real video from a folder row whose first video is a Conflict', () => {
    const first = `${inbox}\\A.S01E01.mkv`
    const second = `${inbox}\\A.S01E02.mkv`
    const rows = [
      row({ mediaType: 'TV', source: first, destination: `${showA}\\Season 01\\A.S01E01.mkv`, status: 'Conflict' }),
      ...episodeRows(showA, 'A.S01E02'),
      ...showRows(showA, 'a', [second]),
    ]
    const detail = buildPlanItemDetail(rows, showA)
    expect(detail?.row.source).toBe(second)
    expect(detail?.nfos.map((entry) => entry.content)).toEqual(['episode A.S01E02', 'tvshow a'])
    expect(detail?.artwork.map((artwork) => artwork.fileName)).toEqual(['poster.jpg', 'season01-poster.jpg'])
  })

  test('keeps the artwork of a movie directly in the movies folder away from a movie in a subfolder', () => {
    const moviesPath = 'C:\\Library\\Movies'
    const sourceA = `${inbox}\\A.mkv`
    const sourceB = `${inbox}\\B.mkv`
    const rows = [
      row({ source: sourceA, destination: `${moviesPath}\\A (2020).mkv` }),
      row({ source: sourceB, destination: `${moviesPath}\\B (2021)\\B (2021).mkv` }),
      row({ action: 'SaveArtwork', source: moviesPath, destination: `${moviesPath}\\poster.jpg`, payload: poster('https://x/a'), videoSources: [sourceA] }),
    ]
    expect(buildPlanItemDetail(rows, sourceB)?.artwork).toEqual([])
    expect(buildPlanItemDetail(rows, sourceA)?.artwork.map((artwork) => artwork.destination)).toEqual([`${moviesPath}\\poster.jpg`])
    expect(buildPlanItemDetail(rows, moviesPath)?.row.source).toBe(sourceA)
  })
})

describe('withPreviousFiles', () => {
  const nfoPath = `${movieFolder}\Movie (2020).nfo`
  const posterPath = `${movieFolder}\poster.jpg`
  const files = { readText: (path: string) => (path === nfoPath ? '<movie>old</movie>' : null), exists: (path: string) => path === posterPath }

  function detailOf(overwrite: boolean) {
    const rows = [
      row({}),
      row({ action: 'WriteNfo', destination: nfoPath, payload: nfo('<movie>new</movie>', overwrite), videoSources: [movieSource] }),
      row({ action: 'SaveArtwork', source: movieFolder, destination: posterPath, payload: poster('https://x/p', false, overwrite), videoSources: [movieSource] }),
    ]
    const detail = buildPlanItemDetail(rows, movieSource)
    if (detail === null) throw new Error('expected a detail')
    return withPreviousFiles(detail, rows, files)
  }

  test('regenerate detail includes the old nfo', () => {
    const detail = detailOf(true)
    expect(detail.nfos[0]).toMatchObject({ content: '<movie>new</movie>', previous: '<movie>old</movie>' })
    expect(detail.artwork[0]?.previousPath).toBe(posterPath)
  })

  test('fill detail has no previous', () => {
    const detail = detailOf(false)
    expect(detail.nfos[0]?.previous).toBeNull()
    expect(detail.artwork[0]?.previousPath).toBeNull()
  })

  test('an overwrite whose old file is gone has no previous', () => {
    const rows = [
      row({}),
      row({ action: 'WriteNfo', destination: nfoPath, payload: nfo('<movie/>', true), videoSources: [movieSource] }),
      row({ action: 'SaveArtwork', source: movieFolder, destination: posterPath, payload: poster('https://x/p', false, true), videoSources: [movieSource] }),
    ]
    const detail = buildPlanItemDetail(rows, movieSource)
    if (detail === null) throw new Error('expected a detail')
    const gone = withPreviousFiles(detail, rows, { readText: () => null, exists: () => false })
    expect(gone.nfos[0]?.previous).toBeNull()
    expect(gone.artwork[0]?.previousPath).toBeNull()
  })
})
