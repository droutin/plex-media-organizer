import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LibraryScanResult } from './libraryTypes.ts'
import { scanMovies, scanShows, scanUnmatched } from './libraryScan.ts'

const SHOW_NFO = '<tvshow><title>Hra o trony</title><year>2011</year></tvshow>'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'plexmo-library-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function touch(...segments: string[]): Promise<void> {
  const path = join(root, ...segments)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, '')
}

function okNodes<T>(result: LibraryScanResult<T>): T[] {
  if (result.kind !== 'ok') throw new Error(`scan failed: ${result.reason}`)
  return result.nodes
}

describe('scanShows', () => {
  test('orders seasons ascending with specials last and episodes by number', async () => {
    const show = 'Show (2020)'
    await touch(show, 'Season 02', `${show} - S02E01 - Dva.mkv`)
    await touch(show, 'Season 00', `${show} - S00E01 - Special.mkv`)
    await touch(show, 'Season 01', `${show} - S01E10 - Desiata.mkv`)
    await touch(show, 'Season 01', `${show} - S01E02 - Druha.mkv`)

    const [node] = okNodes(await scanShows(root, false))

    expect(node?.seasons.map((season) => season.season)).toEqual([1, 2, 0])
    expect(node?.seasons[0]?.episodes.map((episode) => episode.episode)).toEqual([2, 10])
    expect(node?.seasons[0]?.id).toBe(`${join(root, show)}|1`)
  })

  test('reads show name from tvshow.nfo and falls back to the folder name', async () => {
    await touch('Zeta (2019)', 'Season 01', 'Zeta (2019) - S01E01 - Pilot.mkv')
    await touch('Alfa (2011)', 'Season 01', 'Alfa (2011) - S01E01 - Pilot.mkv')
    await writeFile(join(root, 'Alfa (2011)', 'tvshow.nfo'), SHOW_NFO)

    const nodes = okNodes(await scanShows(root, false))

    expect(nodes.map((node) => node.name)).toEqual(['Hra o trony', 'Zeta'])
    expect(nodes.map((node) => node.year)).toEqual([2011, 2019])
    expect(nodes[0]?.nfo.kind).toBe('read')
    expect(nodes[1]?.nfo.kind).toBe('missing')
  })

  test('an episode without nfo is labelled by the title after its code', async () => {
    await touch('Zeta (2019)', 'Season 01', 'Zeta (2019) - S01E02 - The Kingsroad.mkv')

    const nodes = okNodes(await scanShows(root, false))

    expect(nodes[0]?.seasons[0]?.episodes[0]?.label).toBe('The Kingsroad')
  })

  test('marks missing images and season posters', async () => {
    const show = 'Show (2020)'
    await touch(show, 'Season 01', `${show} - S01E01 - Pilot.mkv`)
    await touch(show, 'Season 00', `${show} - S00E01 - Special.mkv`)
    await touch(show, 'poster.jpg')
    await touch(show, 'season01-poster.jpg')

    const [node] = okNodes(await scanShows(root, false))

    expect(node?.images.map((image) => [image.fileName, image.present])).toEqual([
      ['poster.jpg', true],
      ['fanart.jpg', false],
      ['folder.jpg', false],
    ])
    expect(node?.seasons[0]?.poster).toEqual({
      fileName: 'season01-poster.jpg',
      path: join(root, show, 'season01-poster.jpg'),
      present: true,
    })
    expect(node?.seasons[1]?.poster.fileName).toBe('season-specials-poster.jpg')
    expect(node?.seasons[1]?.poster.present).toBe(false)
  })

  test('episode thumb and Plex season poster state', async () => {
    const show = 'Show (2020)'
    await touch(show, 'Season 01', `${show} - S01E01 - Pilot.mkv`)
    await touch(show, 'Season 01', `${show} - S01E01 - Pilot.jpg`)
    await touch(show, 'Season 01', `${show} - S01E02 - Druha.mkv`)
    await touch(show, 'Season 01', 'Season01.jpg')
    await touch(show, 'Season 00', `${show} - S00E01 - Special.mkv`)

    const [node] = okNodes(await scanShows(root, false))
    const [first, second] = node?.seasons[0]?.episodes ?? []

    expect(first?.thumb).toEqual({
      fileName: `${show} - S01E01 - Pilot.jpg`,
      path: join(root, show, 'Season 01', `${show} - S01E01 - Pilot.jpg`),
      present: true,
    })
    expect(second?.thumb.present).toBe(false)
    expect(node?.seasons[0]?.plexPoster).toEqual({
      fileName: 'Season01.jpg',
      path: join(root, show, 'Season 01', 'Season01.jpg'),
      present: true,
    })
    expect(node?.seasons[1]?.plexPoster).toBeNull()
  })

  test('an unparsable episode becomes a warning', async () => {
    await touch('Show (2020)', 'Season 01', 'Show (2020) - S01E01 - Pilot.mkv')
    await touch('Show (2020)', 'bonus-video.mkv')

    const result = await scanShows(root, false)

    if (result.kind !== 'ok') throw new Error(result.reason)
    expect(result.nodes[0]?.seasons[0]?.episodes).toHaveLength(1)
    expect(result.warnings).toEqual([
      { path: join(root, 'Show (2020)', 'bonus-video.mkv'), reason: 'Epizóda sa nedá rozpoznať z názvu' },
    ])
  })

  test('missing root is an error result', async () => {
    const result = await scanShows(join(root, 'missing'), false)

    expect(result.kind).toBe('error')
  })
})

describe('scanMovies', () => {
  test('movie folder lists extras apart from the main video', async () => {
    const folder = 'Inception (2010)'
    await touch(folder, `${folder}.mkv`)
    await touch(folder, 'Making of-behindthescenes.mkv')
    await touch(folder, `${folder}.nfo`)
    await touch(folder, 'poster.jpg')
    await touch('Stray (2001).mkv')

    const result = await scanMovies(root, false)

    if (result.kind !== 'ok') throw new Error(result.reason)
    const [node] = result.nodes
    expect(node?.videos.map((video) => video.path)).toEqual([join(root, folder, `${folder}.mkv`)])
    expect(node?.extras).toEqual([join(root, folder, 'Making of-behindthescenes.mkv')])
    expect(node?.images.map((image) => image.present)).toEqual([true, false, false])
    expect(result.warnings).toEqual([{ path: join(root, 'Stray (2001).mkv'), reason: 'Film mimo vlastného priečinka' }])
  })
})

describe('scanUnmatched', () => {
  test('lists every video flat, sorted by path', async () => {
    await touch('b', 'two.mkv')
    await touch('a.mp4')
    await touch('b', 'notes.txt')

    const nodes = okNodes(await scanUnmatched(root, 'Auto'))

    expect(nodes.map((node) => node.path)).toEqual([join(root, 'a.mp4'), join(root, 'b', 'two.mkv')])
  })

  test.each([
    ['VTS_01_1.mkv', 'Auto', 'noPattern'],
    ['Heat.1995.mkv', 'Auto', 'recognized'],
    ['Heat.1995.mkv', 'TV', 'otherType'],
    ['Show.S01E02.mkv', 'TV', 'recognized'],
    ['Show.S01E02.mkv', 'Movies', 'otherType'],
  ] as const)('says why %s was left when the settings organize %s', async (name, contentType, reason) => {
    await touch('Unmatched', name)
    expect(okNodes(await scanUnmatched(root, contentType)).map((node) => node.reason)).toEqual([reason])
  })

  test('guesses the title from the file name', async () => {
    await touch('pulp_fiction.mkv')
    expect(okNodes(await scanUnmatched(root, 'Auto')).map((node) => node.titleGuess)).toEqual(['pulp fiction'])
  })
})
