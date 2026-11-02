import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matrixMetadata, thronesEpisodeMetadata, thronesShowMetadata } from '../testing/metadataFakes.ts'
import {
  ArtworkExistsError,
  coverImageUrl,
  downloadImage,
  hideFile,
  movieArtworkTargets,
  saveNewFile,
  seasonPosterFileName,
  showArtworkTargets,
} from './artwork.ts'
import { runProcess } from './runProcess.ts'

const originalFetch = globalThis.fetch
const ORIGINAL = 'https://image.tmdb.org/t/p/original'
const PREVIEW = 'https://image.tmdb.org/t/p/w342'

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('artwork targets', () => {
  test('gives a movie folder a poster, a hidden folder image and fanart', () => {
    expect(movieArtworkTargets(matrixMetadata())).toEqual([
      { fileName: 'poster.jpg', url: `${ORIGINAL}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, previewUrl: `${PREVIEW}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, hidden: false },
      { fileName: 'folder.jpg', url: `${ORIGINAL}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, previewUrl: `${PREVIEW}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, hidden: true },
      { fileName: 'fanart.jpg', url: `${ORIGINAL}/ncEsesgOJDNrTUED89hYbA117wo.jpg`, previewUrl: `${PREVIEW}/ncEsesgOJDNrTUED89hYbA117wo.jpg`, hidden: false },
    ])
  })

  test('gives every target a w342 preview of the same image, season posters included', () => {
    const targets = showArtworkTargets(thronesShowMetadata(), [1])
    const season = targets.find((target) => target.fileName === 'season01-poster.jpg')
    expect(season?.previewUrl).toBe('https://image.tmdb.org/t/p/w342/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg')
    expect(targets.every((target) => target.previewUrl === target.url.replace('/original/', '/w342/'))).toBe(true)
  })

  test('skips images TMDb does not have', () => {
    expect(movieArtworkTargets({ ...matrixMetadata(), posterPath: null, backdropPath: null })).toEqual([])
  })

  test('adds season posters for the seasons present, once each, in order', () => {
    const names = showArtworkTargets(thronesShowMetadata(), [1, 2, 1, 0]).map((target) => target.fileName)
    expect(names).toEqual(['poster.jpg', 'folder.jpg', 'fanart.jpg', 'season-specials-poster.jpg', 'season01-poster.jpg'])
  })

  test('names season posters Plex and Kodi understand', () => {
    expect(seasonPosterFileName(0)).toBe('season-specials-poster.jpg')
    expect(seasonPosterFileName(3)).toBe('season03-poster.jpg')
    expect(seasonPosterFileName(12)).toBe('season12-poster.jpg')
  })
})

describe('coverImageUrl', () => {
  test('uses the w500 movie poster', () => {
    expect(coverImageUrl(matrixMetadata())).toBe('https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg')
  })

  test('prefers the season poster for an episode', () => {
    expect(coverImageUrl(thronesEpisodeMetadata(1))).toBe(
      'https://image.tmdb.org/t/p/w500/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
    )
  })

  test('falls back to the show poster, then to nothing', () => {
    const episode = thronesEpisodeMetadata(1)
    const noSeasonPoster = { ...episode, show: { ...episode.show, seasonPosterPaths: {} } }
    expect(coverImageUrl(noSeasonPoster)).toBe('https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg')
    expect(coverImageUrl({ ...noSeasonPoster, show: { ...noSeasonPoster.show, posterPath: null } })).toBeNull()
  })
})

describe('file operations', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-artwork-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('downloads image bytes', async () => {
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch
    expect([...(await downloadImage(`${ORIGINAL}/x.jpg`))]).toEqual([1, 2, 3])
  })

  test('reports a failed download with the HTTP status', async () => {
    globalThis.fetch = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    await expect(downloadImage(`${ORIGINAL}/x.jpg`)).rejects.toThrow('HTTP 404')
  })

  test('reports a network failure', async () => {
    globalThis.fetch = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await expect(downloadImage(`${ORIGINAL}/x.jpg`)).rejects.toThrow('offline')
  })

  test('saves a new file and leaves no temporary file behind', async () => {
    const target = join(dir, 'poster.jpg')
    await saveNewFile(target, new Uint8Array([9]))
    expect([...(await readFile(target))]).toEqual([9])
    expect(await readdir(dir)).toEqual(['poster.jpg'])
  })

  test('never overwrites an existing file', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'original')
    await expect(saveNewFile(target, new Uint8Array([9]))).rejects.toBeInstanceOf(ArtworkExistsError)
    expect(await readFile(target, 'utf8')).toBe('original')
    expect(await readdir(dir)).toEqual(['poster.jpg'])
  })

  test.skipIf(process.platform !== 'win32')('hides a file', async () => {
    const target = join(dir, 'folder.jpg')
    await writeFile(target, 'x')
    await hideFile(target)
    const listing = await runProcess('attrib', [target])
    expect(listing.stdout.slice(0, listing.stdout.indexOf(target))).toContain('H')
    expect(existsSync(target)).toBe(true)
  })
})
