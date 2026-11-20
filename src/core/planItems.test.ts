import { describe, expect, test } from 'bun:test'
import { buildPlanItems } from './planItems.ts'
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
      sources: [`${inbox}\\Zradci.S03E01.mkv`],
    })
    expect(items[2]).toMatchObject({ folder: 'Zrádci (2024)', steps: [{ action: 'SaveArtwork', count: 2 }], sources: [show] })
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
    expect(items[0]?.sources).toEqual([source, `${inbox}\\Movie.2020.srt`, folder])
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
        from: 'random.mkv',
        folder: 'D:\\Unmatched',
        status: 'NeedsReview',
        reason: 'Nerozpoznané.',
        notes: [],
        steps: [],
        sources: [`${inbox}\\random.mkv`],
        episode: null,
      },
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
