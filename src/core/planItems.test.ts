import { describe, expect, test } from 'bun:test'
import { buildPlanItems, itemKeyResolver } from './planItems.ts'
import type { PlanRow } from './types.ts'

const inbox = 'C:\\Inbox'
const tvRoot = 'C:\\Library\\TV Shows'
const moviesRoot = 'C:\\Library\\Movies'
const show = `${tvRoot}\\Zrádci (2024)`
const roots = [moviesRoot, tvRoot]

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1',
    timestamp: 't1',
    mode: 'Apply',
    action: 'Move',
    mediaType: 'TV',
    source: `${inbox}\\Zradci.S03E01.mkv`,
    destination: `${show}\\Season 03\\Zrádci (2024) - S03E01.mkv`,
    status: 'Planned',
    confidence: 'High',
    reason: '',
    ...overrides,
  }
}

function episode(code: string): PlanRow[] {
  const source = `${inbox}\\Zradci.${code}.mkv`
  const target = `${show}\\Season 03\\Zrádci (2024) - ${code}`
  return [
    row({ source, destination: `${target}.mkv`, reason: 'TMDb: názov doplnený online.' }),
    row({ action: 'WriteTags', source, destination: `${target}.mkv`, videoSources: [source] }),
    row({ action: 'WriteNfo', source, destination: `${target}.nfo`, videoSources: [source] }),
  ]
}

function showFolderRows(owners: string[]): PlanRow[] {
  return ['poster.jpg', 'fanart.jpg'].map((file) =>
    row({ action: 'SaveArtwork', source: show, destination: `${show}\\${file}`, videoSources: owners }),
  )
}

describe('buildPlanItems', () => {
  test('makes one item per episode and one for the artwork the episodes share', () => {
    const rows = [...episode('S03E01'), ...episode('S03E02'), ...showFolderRows([`${inbox}\\Zradci.S03E01.mkv`, `${inbox}\\Zradci.S03E02.mkv`])]
    const items = buildPlanItems(rows, roots)
    expect(items.map((item) => [item.kind, item.name])).toEqual([
      ['video', 'Zrádci (2024) - S03E01.mkv'],
      ['video', 'Zrádci (2024) - S03E02.mkv'],
      ['folder', 'Zrádci (2024)'],
    ])
    expect(items[0]).toMatchObject({
      from: 'Zradci.S03E01.mkv',
      folder: 'Zrádci (2024)\\Season 03',
      status: 'Planned',
      reason: 'TMDb: názov doplnený online.',
      steps: [
        { action: 'Move', count: 1 },
        { action: 'WriteTags', count: 1 },
        { action: 'WriteNfo', count: 1 },
      ],
    })
    expect(items[2]).toMatchObject({ folder: 'Zrádci (2024)', steps: [{ action: 'SaveArtwork', count: 2 }] })
  })

  test('puts a subtitle and the artwork of a single video into that video item', () => {
    const source = `${inbox}\\Movie.2020.mkv`
    const folder = `${moviesRoot}\\Movie (2020)`
    const rows = [
      row({ mediaType: 'Movie', source, destination: `${folder}\\Movie (2020).mkv` }),
      row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: `${inbox}\\Movie.2020.srt`, destination: `${folder}\\Movie (2020).srt`, videoSources: [source] }),
      row({ action: 'SaveArtwork', mediaType: 'Movie', source: folder, destination: `${folder}\\poster.jpg`, videoSources: [source] }),
    ]
    const items = buildPlanItems(rows, roots)
    expect(items).toHaveLength(1)
    expect(items[0]?.steps.map((step) => step.action)).toEqual(['Move', 'MoveSidecar', 'SaveArtwork'])
  })

  test('shows the most serious status of its rows and that row reason', () => {
    const rows = episode('S03E01')
    rows[1] = { ...rows[1]!, status: 'Conflict', reason: 'Cieľ už existuje.' }
    const [item] = buildPlanItems(rows, roots)
    expect(item).toMatchObject({ status: 'Conflict', reason: 'Cieľ už existuje.', notes: [] })
    expect(item?.steps).toEqual([
      { action: 'Move', count: 1 },
      { action: 'WriteNfo', count: 1 },
    ])
  })

  test('shows a video already in place as such when its other steps are only skipped', () => {
    const source = `${show}\\Season 03\\Zrádci (2024) - S03E01.mkv`
    const rows = [
      row({ mode: 'Tag', action: 'None', source, destination: source, status: 'AlreadyCorrect', reason: 'Už je na mieste.' }),
      row({ mode: 'Tag', action: 'WriteNfo', source, destination: source.replace('.mkv', '.nfo'), status: 'Skipped', reason: 'Už existuje.', videoSources: [source] }),
    ]
    expect(buildPlanItems(rows, roots)[0]).toMatchObject({ status: 'AlreadyCorrect', reason: 'Už je na mieste.', notes: ['Už existuje.'] })
  })

  test('a TV episode item carries show, season and episode; a movie item has none', () => {
    const tv = row({ episode: { show: 'Zrádci (2024)', season: 3, episode: 1, episodeEnd: null } })
    const movie = row({ mediaType: 'Movie', source: `${inbox}\Heat.1995.mkv`, destination: `${moviesRoot}\Heat (1995)\Heat (1995).mkv` })
    const [tvItem, movieItem] = buildPlanItems([tv, movie], roots)
    expect(tvItem?.episode).toEqual({ show: 'Zrádci (2024)', season: 3, episode: 1, episodeEnd: null })
    expect(movieItem?.episode).toBeNull()
  })

  test('keeps the reason of a planned item to its video row and leaves artwork notes out', () => {
    const owners = [`${inbox}\a.mkv`, `${inbox}\b.mkv`]
    const rows = [...episode('S03E01'), ...showFolderRows(owners).map((artwork) => ({ ...artwork, reason: 'Obrázok z TMDb.' }))]
    expect(buildPlanItems(rows, roots).map((item) => item.reason)).toEqual(['TMDb: názov doplnený online.', ''])
  })

  test('keeps a file with no video of its own as a standalone item with the full target folder', () => {
    const rows = [
      row({ action: 'Review', mediaType: 'Unknown', source: `${inbox}\\random.mkv`, destination: 'D:\\Unmatched\\random.mkv', status: 'NeedsReview', reason: 'Nerozpoznané.' }),
    ]
    expect(buildPlanItems(rows, roots)).toEqual([
      {
        key: `${inbox}\\random.mkv`,
        kind: 'other',
        name: 'random.mkv',
        title: 'random',
        posterUrl: null,
        from: 'random.mkv',
        folder: 'D:\\Unmatched',
        status: 'NeedsReview',
        reason: 'Nerozpoznané.',
        notes: [],
        steps: [],
        episode: null,
      },
    ])
  })

  test('finds the item of every row, also of a copy the run changed, for videos that share a folder', () => {
    const owners = ['S03E01', 'S03E02'].map((code) => `${inbox}\\Zradci.${code}.mkv`)
    const rows = [...episode('S03E01'), ...episode('S03E02'), ...showFolderRows(owners)]
    const keyFor = itemKeyResolver(rows)
    const keys = rows.map((planned) => keyFor({ ...planned, status: 'Skipped' }))
    expect(keys).toEqual([owners[0]!, owners[0]!, owners[0]!, owners[1]!, owners[1]!, owners[1]!, show, show])
    expect(buildPlanItems(rows, roots).map((item) => item.key)).toEqual([...new Set(keys)])
  })

  test.each([
    ['an episode by its title', 'TV', `${show}\\Season 03\\Zrádci (2024) - S03E01 - Začiatok.mkv`, 'Začiatok'],
    ['an episode without a title by its file name', 'TV', `${show}\\Season 03\\Zrádci (2024) - S03E01.mkv`, 'Zrádci (2024) - S03E01'],
    ['a movie by its file name', 'Movie', `${moviesRoot}\\Heat (1995)\\Heat (1995).mkv`, 'Heat (1995)'],
    ['a movie by its folder when the file adds to the name', 'Movie', `${moviesRoot}\\The Matrix (1999)\\The Matrix (1999) [1080p].mkv`, 'The Matrix (1999)'],
  ] as const)('titles %s', (_case, mediaType, destination, title) => {
    expect(buildPlanItems([row({ mediaType, destination })], roots)[0]?.title).toBe(title)
  })

  test('titles two versions of one movie by their files', () => {
    const versions = ['1080p', '2160p'].map((tag) => row({ mediaType: 'Movie', source: `C:\\Inbox\\${tag}.mkv`, destination: `${roots[0]}\\Dune (2021)\\Dune (2021) - ${tag}.mkv` }))
    expect(buildPlanItems(versions, roots).map((item) => item.title)).toEqual(['Dune (2021) - 1080p', 'Dune (2021) - 2160p'])
  })

  test('takes the poster of an item from its own planned poster, not from a season poster', () => {
    const owners = ['S03E01', 'S03E02'].map((code) => `${inbox}\\Zradci.${code}.mkv`)
    const image = (file: string) =>
      row({
        action: 'SaveArtwork', source: show, destination: `${show}\\${file}`, videoSources: owners,
        payload: { kind: 'artwork', url: file, previewUrl: `preview/${file}`, hidden: false, overwrite: false },
      })
    const rows = [...episode('S03E01'), ...episode('S03E02'), image('season03-poster.jpg'), image('poster.jpg')]
    expect(buildPlanItems(rows, roots).map((item) => [item.title, item.posterUrl])).toEqual([
      ['Zrádci (2024) - S03E01', null],
      ['Zrádci (2024) - S03E02', null],
      ['Zrádci (2024)', 'preview/poster.jpg'],
    ])
  })

  test('names a video tagged in place by where it already is', () => {
    const source = `${show}\\Season 03\\Zrádci (2024) - S03E01.mkv`
    const rows = [
      row({ mode: 'Tag', action: 'None', source, destination: source, status: 'AlreadyCorrect' }),
      row({ mode: 'Tag', action: 'WriteTags', source, destination: source, videoSources: [source] }),
    ]
    const [item] = buildPlanItems(rows, roots)
    expect(item).toMatchObject({ kind: 'video', name: 'Zrádci (2024) - S03E01.mkv', status: 'Planned', steps: [{ action: 'WriteTags', count: 1 }] })
  })
})
