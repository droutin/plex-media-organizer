import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ArtworkPayload, NfoPayload } from '../types.ts'
import { backupPathFor } from '../paths.ts'
import { baseConfig } from '../testing/baseConfig.ts'
import { matrixFields, matrixMetadata } from '../testing/metadataFakes.ts'
import { buildMovieNfo } from './kodiNfo.ts'
import { createMetadataWriter, replaceWithBackup, type MetadataWriter } from './metadataWriter.ts'

const originalFetch = globalThis.fetch
let dir: string
let backupDir: string
let writer: MetadataWriter
let fetchedUrls: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-writer-'))
  backupDir = join(dir, 'backup')
  writer = createMetadataWriter(baseConfig({ mkvToolNixPath: join(dir, 'no-mkvtoolnix') }), { backupDir })
  fetchedUrls = []
  globalThis.fetch = (async (url: string) => {
    fetchedUrls.push(String(url))
    return String(url).includes('broken')
      ? new Response('fail', { status: 500 })
      : new Response(new Uint8Array([7, 7, 7]), { status: 200 })
  }) as unknown as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await writer.dispose()
  await rm(dir, { recursive: true, force: true })
})

function nfoPayload(content: string, overwrite: NfoPayload['overwrite'] = 'no'): NfoPayload {
  return { kind: 'nfo', content, videoPath: null, overwrite }
}

function imagePayload(url: string, options: { overwrite?: boolean; hidden?: boolean } = {}): ArtworkPayload {
  return { kind: 'artwork', url, previewUrl: url, hidden: options.hidden ?? false, overwrite: options.overwrite ?? false }
}

describe('writeNfo', () => {
  test('writes a new NFO', async () => {
    const target = join(dir, 'movie.nfo')
    expect(await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata())))).toEqual({ status: 'Written', reason: '', backupPath: null })
    expect(await readFile(target, 'utf8')).toContain('<movie>')
  })

  test('overwrite moves the old nfo into the backup dir and writes the new one', async () => {
    const target = join(dir, 'movie.nfo')
    const oldContent = buildMovieNfo({ ...matrixMetadata(), title: 'Old' })
    await writeFile(target, oldContent, 'utf8')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata()), 'any'))
    const backupPath = backupPathFor(backupDir, target)
    expect(outcome).toEqual({ status: 'Written', reason: 'Prepísané; pôvodný súbor je v záloze.', backupPath })
    expect(await readFile(target, 'utf8')).toContain('<title>The Matrix</title>')
    expect(await readFile(backupPath, 'utf8')).toBe(oldContent)
  })

  test('overwrite false keeps an own nfo and reports a conflict', async () => {
    const target = join(dir, 'movie.nfo')
    const oldContent = buildMovieNfo({ ...matrixMetadata(), title: 'Old' })
    await writeFile(target, oldContent, 'utf8')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata())))
    expect(outcome).toMatchObject({ status: 'Conflict', backupPath: null })
    expect(await readFile(target, 'utf8')).toBe(oldContent)
    expect(existsSync(backupDir)).toBe(false)
  })

  test('leaves the old nfo in place when the backup folder cannot be made', async () => {
    const target = join(dir, 'movie.nfo')
    const oldContent = buildMovieNfo({ ...matrixMetadata(), title: 'Old' })
    await writeFile(target, oldContent, 'utf8')
    // a file where the backup dir should be makes mkdir fail
    await writeFile(backupDir, 'in the way')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata()), 'any'))
    expect(outcome).toMatchObject({ status: 'Failed', backupPath: null })
    expect(await readFile(target, 'utf8')).toBe(oldContent)
  })

  test('refuses to replace a foreign NFO', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'scene release info', 'utf8')
    expect((await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata())))).status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('scene release info')
  })

  test('overwrite replaces a foreign NFO and keeps it in the backup', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'scene release info', 'utf8')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata()), 'any'))
    expect(outcome.status).toBe('Written')
    expect(await readFile(target, 'utf8')).toBe(buildMovieNfo(matrixMetadata()))
    expect(outcome.backupPath).not.toBeNull()
    expect(await readFile(outcome.backupPath ?? '', 'utf8')).toBe('scene release info')
  })

  test('own mode replaces an nfo that plexorg still owns', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, buildMovieNfo({ ...matrixMetadata(), title: 'Old' }), 'utf8')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata()), 'own'))
    expect(outcome.status).toBe('Written')
    expect(await readFile(target, 'utf8')).toContain('<title>The Matrix</title>')
  })

  test('own mode leaves an nfo that plexorg stopped owning while the plan waited', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'scene release info', 'utf8')
    const outcome = await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata()), 'own'))
    expect(outcome).toMatchObject({ status: 'Conflict', backupPath: null })
    expect(await readFile(target, 'utf8')).toBe('scene release info')
    expect(existsSync(backupDir)).toBe(false)
  })

  test('treats an unreadable existing target as foreign', async () => {
    const target = join(dir, 'movie.nfo')
    await mkdir(target)
    expect((await writer.writeNfo(target, nfoPayload(buildMovieNfo(matrixMetadata())))).status).toBe('Conflict')
  })

  test('fails when the folder is gone', async () => {
    const outcome = await writer.writeNfo(join(dir, 'missing', 'movie.nfo'), nfoPayload('x'))
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).not.toBe('')
  })
})

describe('saveArtwork', () => {
  test('downloads an image once per URL within a run', async () => {
    const url = 'https://image.tmdb.org/t/p/original/poster.jpg'
    expect((await writer.saveArtwork(join(dir, 'poster.jpg'), imagePayload(url))).status).toBe('Written')
    expect((await writer.saveArtwork(join(dir, 'other', 'poster.jpg'), imagePayload(url))).status).toBe('Failed')
    expect((await writer.saveArtwork(join(dir, 'fanart.jpg'), imagePayload(url))).status).toBe('Written')
    expect(fetchedUrls).toEqual([url])
    expect([...(await readFile(join(dir, 'fanart.jpg')))]).toEqual([7, 7, 7])
  })

  test('overwrite of an image keeps the old image in the backup', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'old image')
    const outcome = await writer.saveArtwork(target, imagePayload('https://image.tmdb.org/t/p/original/a.jpg', { overwrite: true }))
    const backupPath = backupPathFor(backupDir, target)
    expect(outcome).toEqual({ status: 'Written', reason: 'Prepísané; pôvodný súbor je v záloze.', backupPath })
    expect([...(await readFile(target))]).toEqual([7, 7, 7])
    expect(await readFile(backupPath, 'utf8')).toBe('old image')
  })

  test('a failed write puts the old file back', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'old image')
    // a directory at the temp path saveNewFile writes to makes the new write fail
    await mkdir(`${target}.plexorg-tmp`)
    const outcome = await writer.saveArtwork(target, imagePayload('https://image.tmdb.org/t/p/original/a.jpg', { overwrite: true }))
    expect(outcome).toMatchObject({ status: 'Failed', backupPath: null })
    expect(await readFile(target, 'utf8')).toBe('old image')
    expect(existsSync(backupPathFor(backupDir, target))).toBe(false)
  })

  test('never overwrites an existing image', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'mine')
    const outcome = await writer.saveArtwork(target, imagePayload('https://image.tmdb.org/t/p/original/a.jpg'))
    expect(outcome.status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('mine')
    expect(fetchedUrls).toEqual([])
  })

  test('reports a failed download and retries it on the next row', async () => {
    const url = 'https://image.tmdb.org/t/p/original/broken.jpg'
    expect((await writer.saveArtwork(join(dir, 'a.jpg'), imagePayload(url))).reason).toContain('HTTP 500')
    await writer.saveArtwork(join(dir, 'b.jpg'), imagePayload(url))
    expect(fetchedUrls).toEqual([url, url])
    expect(existsSync(join(dir, 'a.jpg'))).toBe(false)
  })

  test.skipIf(process.platform !== 'win32')('hides folder.jpg', async () => {
    const target = join(dir, 'folder.jpg')
    const outcome = await writer.saveArtwork(target, imagePayload('https://image.tmdb.org/t/p/original/p.jpg', { hidden: true }))
    expect(outcome.status).toBe('Written')
    expect(await readdir(dir)).toContain('folder.jpg')
  })
})

describe('writeMatroskaTags', () => {
  test('fails with a reason when MKVToolNix cannot run', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'not really a video')
    const outcome = await writer.writeMatroskaTags(video, {
      kind: 'matroskaTags',
      segmentTitle: 'The Matrix',
      tagsXml: '<Tags></Tags>',
      coverUrl: null,
      fields: matrixFields(),
    }, () => undefined)
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).not.toBe('')
  })

  test('still writes the tags when the cover download fails', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'not really a video')
    const coverUrl = 'https://image.tmdb.org/t/p/w500/broken.jpg'
    const outcome = await writer.writeMatroskaTags(video, {
      kind: 'matroskaTags',
      segmentTitle: 'The Matrix',
      tagsXml: '<Tags></Tags>',
      coverUrl,
      fields: matrixFields(),
    }, () => undefined)
    expect(fetchedUrls).toEqual([coverUrl])
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).toContain('Zápis MKV tagov zlyhal')
    expect(outcome.reason).not.toContain('HTTP 500')
  })
})

describe('replaceWithBackup', () => {
  test('a create that leaves a partial file and throws gives the old file back', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'old content')
    const outcome = await replaceWithBackup(backupDir, target, async () => {
      await writeFile(target, 'partial', { flag: 'wx' })
      throw new Error('disk full')
    })
    expect(outcome).toMatchObject({ status: 'Failed', reason: 'disk full', backupPath: null })
    expect(await readFile(target, 'utf8')).toBe('old content')
    expect(existsSync(backupPathFor(backupDir, target))).toBe(false)
  })
})

describe('dispose', () => {
  test('is safe when nothing was written', async () => {
    const unused = createMetadataWriter(baseConfig(), { backupDir })
    await expect(unused.dispose()).resolves.toBeUndefined()
  })
})
