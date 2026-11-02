import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseConfig } from '../testing/baseConfig.ts'
import { matrixFields, matrixMetadata } from '../testing/metadataFakes.ts'
import { buildMovieNfo } from './kodiNfo.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'

const originalFetch = globalThis.fetch
let dir: string
let writer: MetadataWriter
let fetchedUrls: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-writer-'))
  writer = createMetadataWriter(baseConfig({ mkvToolNixPath: join(dir, 'no-mkvtoolnix') }))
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

describe('writeNfo', () => {
  test('writes a new NFO', async () => {
    const target = join(dir, 'movie.nfo')
    expect(await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).toEqual({ status: 'Written', reason: '' })
    expect(await readFile(target, 'utf8')).toContain('<movie>')
  })

  test('replaces an NFO plexorg wrote earlier', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, buildMovieNfo({ ...matrixMetadata(), title: 'Old' }), 'utf8')
    expect((await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).status).toBe('Written')
    expect(await readFile(target, 'utf8')).toContain('<title>The Matrix</title>')
  })

  test('refuses to replace a foreign NFO', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'scene release info', 'utf8')
    expect((await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('scene release info')
  })

  test('treats an unreadable existing target as foreign', async () => {
    const target = join(dir, 'movie.nfo')
    await mkdir(target)
    expect((await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).status).toBe('Conflict')
  })

  test('fails when the folder is gone', async () => {
    const outcome = await writer.writeNfo(join(dir, 'missing', 'movie.nfo'), 'x')
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).not.toBe('')
  })
})

describe('saveArtwork', () => {
  test('downloads an image once per URL within a run', async () => {
    const url = 'https://image.tmdb.org/t/p/original/poster.jpg'
    expect((await writer.saveArtwork(join(dir, 'poster.jpg'), { kind: 'artwork', url, previewUrl: url, hidden: false })).status).toBe('Written')
    expect((await writer.saveArtwork(join(dir, 'other', 'poster.jpg'), { kind: 'artwork', url, previewUrl: url, hidden: false })).status).toBe('Failed')
    expect((await writer.saveArtwork(join(dir, 'fanart.jpg'), { kind: 'artwork', url, previewUrl: url, hidden: false })).status).toBe('Written')
    expect(fetchedUrls).toEqual([url])
    expect([...(await readFile(join(dir, 'fanart.jpg')))]).toEqual([7, 7, 7])
  })

  test('never overwrites an existing image', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'mine')
    const outcome = await writer.saveArtwork(target, { kind: 'artwork', url: 'https://image.tmdb.org/t/p/original/a.jpg', previewUrl: 'https://image.tmdb.org/t/p/w342/a.jpg', hidden: false })
    expect(outcome.status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('mine')
    expect(fetchedUrls).toEqual([])
  })

  test('reports a failed download and retries it on the next row', async () => {
    const url = 'https://image.tmdb.org/t/p/original/broken.jpg'
    expect((await writer.saveArtwork(join(dir, 'a.jpg'), { kind: 'artwork', url, previewUrl: url, hidden: false })).reason).toContain('HTTP 500')
    await writer.saveArtwork(join(dir, 'b.jpg'), { kind: 'artwork', url, previewUrl: url, hidden: false })
    expect(fetchedUrls).toEqual([url, url])
    expect(existsSync(join(dir, 'a.jpg'))).toBe(false)
  })

  test.skipIf(process.platform !== 'win32')('hides folder.jpg', async () => {
    const target = join(dir, 'folder.jpg')
    const outcome = await writer.saveArtwork(target, { kind: 'artwork', url: 'https://image.tmdb.org/t/p/original/p.jpg', previewUrl: 'https://image.tmdb.org/t/p/w342/p.jpg', hidden: true })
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
    })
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
    })
    expect(fetchedUrls).toEqual([coverUrl])
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).toContain('Zápis MKV tagov zlyhal')
    expect(outcome.reason).not.toContain('HTTP 500')
  })
})

describe('dispose', () => {
  test('is safe when nothing was written', async () => {
    const unused = createMetadataWriter(baseConfig())
    await expect(unused.dispose()).resolves.toBeUndefined()
  })
})
