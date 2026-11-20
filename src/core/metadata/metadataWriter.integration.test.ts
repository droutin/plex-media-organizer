import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseConfig } from '../testing/baseConfig.ts'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import type { MatroskaTagsPayload } from '../types.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { fixturePath } from './fixtures/fixtures.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'
import type { MediaMetadata } from './mediaMetadata.ts'
import { detectMetadataEnvironment } from './metadataEnvironment.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'
import { attachmentNamesFromIdentify, isMkvToolNixAvailable, mkvToolNixPaths, remuxMatroska } from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'
import {
  mp4PropertyValues,
  openWindowsPropertySession,
  type WindowsPropertySession,
} from './windowsPropertyStore.ts'

const config = baseConfig({ mkvToolNixPath: 'C:\\Program Files\\MKVToolNix' })
const tools = mkvToolNixPaths(config.mkvToolNixPath)
const canRun = process.platform === 'win32' && isMkvToolNixAvailable(tools)
const icarosActive = canRun && (await detectMetadataEnvironment(config)).mkvPropertyHandler === 'icaros'
const COVER_URL = 'https://image.tmdb.org/t/p/w500/cover.jpg'
const BROKEN_COVER_URL = 'https://image.tmdb.org/t/p/w500/broken.jpg'
// PowerShell compiles the C# helper on start; mkvpropedit adds a few hundred ms per call
const REAL_MEDIA_TIMEOUT_MS = 60_000
const originalFetch = globalThis.fetch

function matroskaPayload(metadata: MediaMetadata, coverUrl: string | null): MatroskaTagsPayload {
  const fields = buildExplorerFields(metadata)
  return { kind: 'matroskaTags', segmentTitle: fields.title, tagsXml: buildMatroskaTagsXml(metadata, fields), coverUrl, fields }
}

describe.skipIf(!canRun)('metadata writer on real media files', () => {
  let dir: string
  let writer: MetadataWriter
  let reader: WindowsPropertySession
  let copies = 0

  async function copyFixture(name: 'clip.mkv' | 'clip.mp4'): Promise<string> {
    copies += 1
    const target = join(dir, `${copies}-${name}`)
    await copyFile(fixturePath(name), target)
    return target
  }

  async function attachments(video: string): Promise<string[]> {
    return attachmentNamesFromIdentify((await runProcess(tools.mkvmerge, ['-J', video])).stdout)
  }

  async function trackCodecs(video: string): Promise<string[]> {
    const identify = JSON.parse((await runProcess(tools.mkvmerge, ['-J', video])).stdout) as { tracks: { codec: string }[] }
    return identify.tracks.map((track) => track.codec)
  }

  async function extractedTags(video: string): Promise<string> {
    const output = join(dir, `tags-${copies}.xml`)
    const result = await runProcess(join(config.mkvToolNixPath, 'mkvextract.exe'), [video, 'tags', output])
    expect(result.exitCode).toBe(0)
    return readFile(output, 'utf8')
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-real-media-'))
    writer = createMetadataWriter(config, { backupDir: join(dir, 'backup') })
    reader = await openWindowsPropertySession(dir)
    const coverBytes = await readFile(fixturePath('cover.jpg'))
    globalThis.fetch = (async (url: string) =>
      String(url) === BROKEN_COVER_URL
        ? new Response('fail', { status: 500 })
        : new Response(coverBytes, { status: 200 })) as unknown as typeof fetch
  }, REAL_MEDIA_TIMEOUT_MS)

  afterAll(async () => {
    globalThis.fetch = originalFetch
    await writer.dispose()
    await reader.close()
    await rm(dir, { recursive: true, force: true })
  })

  test('writes MKV tags and a cover, and Explorer reads the title back', async () => {
    const video = await copyFixture('clip.mkv')
    const tracksBefore = await trackCodecs(video)
    expect(await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))).toEqual({
      status: 'Written',
      reason: '',
      backupPath: null,
    })
    expect(await trackCodecs(video)).toEqual(tracksBefore)
    expect(await attachments(video)).toEqual(['cover.jpg'])
    const tags = await extractedTags(video)
    expect(tags).toContain('Lana Wachowski; Lilly Wachowski')
    expect(tags).toContain('movie/603')
    expect(readMissingSeekHeadTargets(video)).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('rewrites an MKV that already has plexorg tags and a cover', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))
    const second = await writer.writeMatroskaTags(video, matroskaPayload({ ...matrixMetadata(), title: 'Second Pass' }, COVER_URL))
    expect(second).toEqual({ status: 'Written', reason: '', backupPath: null })
    expect(await attachments(video)).toEqual(['cover.jpg'])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'Second Pass' })
    expect(readMissingSeekHeadTargets(video)).toEqual([])
    expect(existsSync(`${video}.remux.tmp`)).toBe(false)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('keeps the edited MKV and warns when the remux cannot write its output', async () => {
    const video = await copyFixture('clip.mkv')
    await mkdir(`${video}.remux.tmp`)
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))
    expect(outcome.status).toBe('Written')
    expect(outcome.reason).toContain('SeekHead sa neopravil')
    expect(await attachments(video)).toEqual(['cover.jpg'])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'The Matrix' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('leaves an MKV with a complete SeekHead without remuxing', async () => {
    const video = await copyFixture('clip.mkv')
    // no mkvmerge in this folder: a remux attempt would surface as a warning
    const propeditOnly = join(dir, `propedit-only-${copies}`)
    await mkdir(propeditOnly)
    await copyFile(tools.mkvpropedit, join(propeditOnly, 'mkvpropedit.exe'))
    const propeditWriter = createMetadataWriter(baseConfig({ mkvToolNixPath: propeditOnly }), { backupDir: join(dir, 'backup') })
    try {
      const outcome = await propeditWriter.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), null))
      expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
      expect(readMissingSeekHeadTargets(video)).toEqual([])
    } finally {
      await propeditWriter.dispose()
    }
  }, REAL_MEDIA_TIMEOUT_MS)

  test('remux keeps the original and removes its output when mkvmerge fails', async () => {
    const video = join(dir, 'not-matroska.mkv')
    await writeFile(video, 'not a matroska file')
    const outcome = await remuxMatroska(tools, video)
    expect(outcome.ok).toBe(false)
    expect(outcome.ok ? '' : outcome.error).toContain('mkvmerge zlyhal')
    expect(existsSync(`${video}.remux.tmp`)).toBe(false)
    expect(await readFile(video, 'utf8')).toBe('not a matroska file')
  }, REAL_MEDIA_TIMEOUT_MS)

  test('writes MKV tags when the cover download fails', async () => {
    const video = await copyFixture('clip.mkv')
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), BROKEN_COVER_URL))
    expect(outcome.status).toBe('Written')
    expect(outcome.reason).toContain('cover sa nevložil')
    expect(await attachments(video)).toEqual([])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'The Matrix' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.skipIf(!icarosActive)('Icaros shows the movie Details fields', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))
    expect(
      await reader.read(video, [
        'System.Title',
        'System.Media.SubTitle',
        'System.Media.Year',
        'System.Music.Genre',
        'System.Video.Director',
        'System.Media.Writer',
        'System.ParentalRating',
        'System.Rating',
      ]),
    ).toEqual({
      'System.Title': 'The Matrix',
      'System.Media.SubTitle': 'Welcome to the Real World.',
      'System.Media.Year': '1999',
      'System.Music.Genre': 'Action; Science Fiction',
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Media.Writer': 'Lana Wachowski; Lilly Wachowski',
      'System.ParentalRating': 'R',
      'System.Rating': '75',
    })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.skipIf(!icarosActive)('Icaros shows the episode title with the show name as subtitle', async () => {
    const video = await copyFixture('clip.mkv')
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(thronesEpisodeMetadata(1), null))
    expect(outcome.status).toBe('Written')
    expect(await reader.read(video, ['System.Title', 'System.Media.SubTitle', 'System.Media.Year'])).toEqual({
      'System.Title': 'Winter Is Coming',
      'System.Media.SubTitle': 'Game of Thrones',
      'System.Media.Year': '2011',
    })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('writes MP4 properties through the writer', async () => {
    const video = await copyFixture('clip.mp4')
    const fields = buildExplorerFields(matrixMetadata())
    const outcome = await writer.writeMp4Properties(video, {
      kind: 'mp4Properties',
      values: mp4PropertyValues(fields),
      expectedTitle: fields.title,
      fields,
    })
    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    expect(await reader.read(video, ['System.Video.Director', 'System.Media.PromotionUrl'])).toEqual({
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Media.PromotionUrl': 'https://www.imdb.com/title/tt0133093/',
    })
  }, REAL_MEDIA_TIMEOUT_MS)
})
