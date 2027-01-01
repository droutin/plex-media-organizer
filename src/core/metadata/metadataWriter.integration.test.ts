import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseConfig } from '../testing/baseConfig.ts'
import { CLUSTER } from '../testing/matroskaBytes.ts'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import type { MatroskaTagsPayload, StepActivity } from '../types.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { fixturePath } from './fixtures/fixtures.ts'
import { rebuildSeekHeadInPlace, type HeaderRebuild } from './matroskaHeader.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'
import type { MediaMetadata } from './mediaMetadata.ts'
import { detectMetadataEnvironment } from './metadataEnvironment.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'
import {
  identify,
  listAttachments,
  embedCover,
  isMkvToolNixAvailable,
  mkvToolNixPaths,
  remuxMatroska,
  remuxOutputPath,
  writeTags,
} from './mkvToolNix.ts'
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
const ignoreActivity = () => undefined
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
    return (await listAttachments(tools, video)).map((attachment) => attachment.file_name)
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

  async function addChapter(video: string, name: string): Promise<void> {
    const chapters = join(dir, `chapters-${copies}.txt`)
    await writeFile(chapters, `CHAPTER01=00:00:00.000\nCHAPTER01NAME=${name}\n`)
    expect((await runProcess(tools.mkvpropedit, [video, '--chapters', chapters])).exitCode).toBe(0)
  }

  // chapters and an attachment sized to fill the padding mkvmerge left before the first Cluster of clip.mkv
  async function copyWithFullHeader(): Promise<string> {
    const video = await copyFixture('clip.mkv')
    await addChapter(video, 'c'.repeat(3900))
    const filler = join(dir, 'filler.bin')
    await writeFile(filler, Buffer.alloc(1050))
    expect((await runProcess(tools.mkvpropedit, [video, '--add-attachment', filler])).exitCode).toBe(0)
    return video
  }

  async function firstClusterOffset(video: string): Promise<number> {
    return (await readFile(video)).indexOf(Buffer.from(CLUSTER))
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-real-media-'))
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
    expect(await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL), ignoreActivity)).toEqual({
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

  test('rewrites an MKV that already has plexmo tags and a cover', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL), ignoreActivity)
    const second = await writer.writeMatroskaTags(video, matroskaPayload({ ...matrixMetadata(), title: 'Second Pass' }, COVER_URL), ignoreActivity)
    expect(second).toEqual({ status: 'Written', reason: '', backupPath: null })
    expect(await attachments(video)).toEqual(['cover.jpg'])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'Second Pass' })
    expect(readMissingSeekHeadTargets(video)).toEqual([])
    expect(existsSync(remuxOutputPath(video))).toBe(false)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('completes the SeekHead in place and keeps tracks, chapters, cover, title, tags and media offsets', async () => {
    const video = await copyFixture('clip.mkv')
    const metadata = matrixMetadata()
    const tagsPath = join(dir, 'in-place-tags.xml')
    await writeFile(tagsPath, buildMatroskaTagsXml(metadata, buildExplorerFields(metadata)), 'utf8')
    await addChapter(video, 'Intro')
    await embedCover(tools, video, fixturePath('cover.jpg'))
    await writeTags(tools, video, 'The Matrix', tagsPath)
    expect(readMissingSeekHeadTargets(video)).not.toEqual([])
    const inspect = async () => ({
      identify: JSON.parse((await runProcess(tools.mkvmerge, ['-J', video])).stdout),
      tags: await extractedTags(video),
      clusterOffset: await firstClusterOffset(video),
      size: (await stat(video)).size,
    })
    const before = await inspect()

    expect(rebuildSeekHeadInPlace(video, join(dir, 'backup'))).toEqual({ kind: 'rebuilt', warning: '' })

    expect(readMissingSeekHeadTargets(video)).toEqual([])
    expect(await inspect()).toEqual(before)
    expect(before.identify).toMatchObject({
      container: { properties: { title: 'The Matrix' } },
      chapters: [{ num_entries: 1 }],
      attachments: [{ file_name: 'cover.jpg' }],
    })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('completes the SeekHead without a remux when the header fits', async () => {
    const video = await copyFixture('clip.mkv')
    // a remux could not write its output here and would surface as a warning
    await mkdir(remuxOutputPath(video))
    expect(await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL), ignoreActivity)).toEqual({
      status: 'Written',
      reason: '',
      backupPath: null,
    })
    expect(readMissingSeekHeadTargets(video)).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('remuxes and reports the percentage when the header does not fit before the first Cluster', async () => {
    const video = await copyWithFullHeader()
    const clusterOffset = await firstClusterOffset(video)
    const { segmentUid } = await identify(tools, video)
    const activities: StepActivity[] = []
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), null), (activity) => activities.push(activity))
    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    expect(activities.at(-1)).toEqual({ kind: 'rewriting', percent: 100 })
    expect(readMissingSeekHeadTargets(video)).toEqual([])
    expect(await firstClusterOffset(video)).not.toBe(clusterOffset)
    expect(segmentUid).not.toBeNull()
    expect((await identify(tools, video)).segmentUid).toBe(segmentUid)
  }, REAL_MEDIA_TIMEOUT_MS)

  async function writeWithRebuild(outcome: HeaderRebuild) {
    const video = await copyFixture('clip.mkv')
    const activities: StepActivity[] = []
    const failing = createMetadataWriter(config, { backupDir: join(dir, 'backup') }, () => outcome)
    try {
      const written = await failing.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL), (activity) => activities.push(activity))
      return { video, written, activities }
    } finally {
      await failing.dispose()
    }
  }

  test('fails and leaves the file alone when the header is damaged beyond restore', async () => {
    const { written, activities } = await writeWithRebuild({ kind: 'damaged', error: 'disk odpojený' })
    expect(written).toEqual({ status: 'Failed', reason: expect.stringContaining('disk odpojený'), backupPath: null })
    expect(activities).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('remuxes after a failed in-place rebuild that put the old header back', async () => {
    const { video, written } = await writeWithRebuild({ kind: 'restored', error: 'chyba zápisu' })
    expect(written).toEqual({ status: 'Written', reason: expect.stringContaining('chyba zápisu'), backupPath: null })
    expect(readMissingSeekHeadTargets(video)).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('keeps the edited MKV and warns when the remux cannot write its output', async () => {
    const video = await copyWithFullHeader()
    await mkdir(remuxOutputPath(video))
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), null), ignoreActivity)
    expect(outcome.status).toBe('Written')
    expect(outcome.reason).toContain('SeekHead sa neopravil')
    expect(await attachments(video)).toEqual(['filler.bin'])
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
      const outcome = await propeditWriter.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), null), ignoreActivity)
      expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
      expect(readMissingSeekHeadTargets(video)).toEqual([])
    } finally {
      await propeditWriter.dispose()
    }
  }, REAL_MEDIA_TIMEOUT_MS)

  test('remux keeps the language of a track that only the older code names', async () => {
    const video = await copyFixture('clip.mkv')
    await runProcess(tools.mkvpropedit, [video, '--disable-language-ietf', '--edit', 'track:1', '--set', 'language=cze', '--set', 'language-ietf=und'])

    const outcome = await remuxMatroska(tools, video, ignoreActivity)

    expect(outcome.ok).toBe(true)
    expect((await identify(tools, video)).tracks[0]?.language).toBe('cs')
  }, REAL_MEDIA_TIMEOUT_MS)

  test('remux keeps the original and removes its output when mkvmerge fails', async () => {
    const video = join(dir, 'not-matroska.mkv')
    await writeFile(video, 'not a matroska file')
    const outcome = await remuxMatroska(tools, video, ignoreActivity)
    expect(outcome.ok).toBe(false)
    expect(outcome.ok ? '' : outcome.error).toContain('mkvmerge zlyhal')
    expect(existsSync(remuxOutputPath(video))).toBe(false)
    expect(await readFile(video, 'utf8')).toBe('not a matroska file')
  }, REAL_MEDIA_TIMEOUT_MS)

  test('writes MKV tags when the cover download fails', async () => {
    const video = await copyFixture('clip.mkv')
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), BROKEN_COVER_URL), ignoreActivity)
    expect(outcome.status).toBe('Written')
    expect(outcome.reason).toContain('cover sa nevložil')
    expect(await attachments(video)).toEqual([])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'The Matrix' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.skipIf(!icarosActive)('Icaros shows the movie Details fields', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL), ignoreActivity)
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
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(thronesEpisodeMetadata(1), null), ignoreActivity)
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
