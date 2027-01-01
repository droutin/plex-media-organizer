import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildExplorerFields } from '../metadata/explorerFields.ts'
import { fixturePath } from '../metadata/fixtures/fixtures.ts'
import { buildMatroskaTagsXml } from '../metadata/matroskaTags.ts'
import * as mkvToolNix from '../metadata/mkvToolNix.ts'
import { embedCover, isMkvToolNixAvailable, mediaInfoFromIdentify, mkvToolNixPaths, writeTags } from '../metadata/mkvToolNix.ts'
import { mp4PropertyValues, openWindowsPropertySession } from '../metadata/windowsPropertyStore.ts'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { createVideoReader, matroskaVideoTags, mp4AudioOf } from './videoTags.ts'

const tag = (targets: string, ...simples: string[]) => `<Tag><Targets>${targets}</Targets>${simples.join('')}</Tag>`
const simple = (name: string, value: string, nested = '') => `<Simple><Name>${name}</Name><String>${value}</String>${nested}</Simple>`
const level = (value: number) => `<TargetTypeValue>${value}</TargetTypeValue>`
const tags = (...groups: string[]) => `<?xml version="1.0"?>\n<!-- <!DOCTYPE Tags SYSTEM "matroskatags.dtd"> -->\n<Tags>${groups.join('')}</Tags>`
const TRACK_TAG = tag('<TrackUID>1</TrackUID>', simple('BPS', '1000'), simple('DURATION', '00:01'))

describe('matroskaVideoTags', () => {
  test('splits an episode into known fields and the rest, without repeating the show level', () => {
    const xml = tags(
      TRACK_TAG,
      tag(level(70), simple('TITLE', 'Show'), simple('DATE_RELEASED', '2011'), simple('GENRE', 'Drama'), simple('TMDB', 'tv/1')),
      tag(level(60), simple('PART_NUMBER', '2')),
      tag(
        level(50),
        simple('TITLE', 'Pilot &amp; more'),
        simple('SUBTITLE', 'Show'),
        simple('GENRE', 'Drama'),
        simple('DATE_RELEASED', '2011-04-17'),
        simple('PART_NUMBER', '3'),
        simple('ACTOR', 'Ann', simple('CHARACTER', 'Arya')),
        simple('ACTOR', 'Bob'),
        simple('ENCODER', 'x'),
      ),
    )

    expect(matroskaVideoTags(xml, true)).toEqual({
      fields: [
        { label: 'Názov', value: 'Pilot & more' },
        { label: 'Seriál', value: 'Show' },
        { label: 'Rok', value: '2011' },
        { label: 'Dátum vydania', value: '2011-04-17' },
        { label: 'Žáner', value: 'Drama' },
        { label: 'Séria', value: '2' },
        { label: 'Epizóda', value: '3' },
      ],
      other: [
        { name: 'TMDB', value: 'tv/1' },
        { name: 'ACTOR', value: 'Ann (Arya); Bob' },
      ],
    })
  })

  test('reports no tags for a file with only technical ones', () => {
    const remuxed = tag('', simple('ENCODER', 'libebml'), simple('MAJOR_BRAND', 'isom'), simple('MINOR_VERSION', '512'), simple('COMPATIBLE_BRANDS', 'isomiso2'))
    expect(matroskaVideoTags(tags(TRACK_TAG, remuxed), false)).toEqual({ fields: [], other: [] })
    expect(matroskaVideoTags('', false)).toEqual({ fields: [], other: [] })
  })
})

test('the enabled track of an MP4 is the main one and the disabled ones stay usable', () => {
  const track = (id: number, language: string, isEnabled: boolean) => ({
    id,
    type: 'audio',
    codec: 'AAC',
    properties: { number: id, language, enabled_track: isEnabled },
  })
  const media = mediaInfoFromIdentify(JSON.stringify({ container: { recognized: true }, tracks: [track(1, 'cze', true), track(2, 'eng', false)] }))
  expect(mp4AudioOf(media)).toMatchObject([
    { language: 'cze', isDefault: true, isEnabled: true },
    { language: 'eng', isDefault: false, isEnabled: true },
  ])
})

describe('video reader without the helper programs', () => {
  const reader = createVideoReader()
  const signal = new AbortController().signal
  const missing = mkvToolNixPaths('C:\\nowhere')
  // any existing file passes the presence check; no process starts under an aborted signal
  const present = { mkvpropedit: process.execPath, mkvmerge: process.execPath, mkvextract: process.execPath }

  test('reports a container it cannot read as unsupported', async () => {
    expect(await reader.tags(missing, 'movie.avi', false, signal)).toEqual({ kind: 'unsupported' })
  })

  test('reports missing MKVToolNix for an MKV', async () => {
    expect(await reader.tags(missing, 'movie.mkv', false, signal)).toEqual({ kind: 'toolMissing' })
  })

  test('says that a read which ran out of time took too long', async () => {
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('timed out', 'TimeoutError')))
    try {
      expect(await reader.tags(present, 'movie.mkv', false, signal)).toEqual({ kind: 'failed', reason: 'Čítanie trvalo príliš dlho.' })
    } finally {
      timeout.mockRestore()
    }
  })
})

const tools = mkvToolNixPaths('C:\\Program Files\\MKVToolNix')
// PowerShell compiles the C# helper on start
const REAL_MEDIA_TIMEOUT_MS = 60_000

describe.skipIf(process.platform !== 'win32' || !isMkvToolNixAvailable(tools))('video reader on real media files', () => {
  let dir: string
  const reader = createVideoReader()
  const signal = new AbortController().signal
  const coverFolders = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('plexmo-cover-'))

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-tags-'))
  })

  afterAll(async () => {
    await reader.close()
    await rm(dir, { recursive: true, force: true })
  })

  test('reads the tags and the cover written into an MKV and leaves no temporary folder', async () => {
    const video = join(dir, 'episode.mkv')
    await copyFile(fixturePath('clip.mkv'), video)
    const metadata = thronesEpisodeMetadata(1)
    const xmlPath = join(dir, 'tags.xml')
    await writeFile(xmlPath, buildMatroskaTagsXml(metadata, buildExplorerFields(metadata)), 'utf8')
    await writeTags(tools, video, 'Winter Is Coming', xmlPath)
    await embedCover(tools, video, fixturePath('cover.jpg'))
    const before = await coverFolders()

    const read = await reader.tags(tools, video, true, signal)
    const cover = await reader.cover(tools, video, signal)

    expect(read).toMatchObject({ kind: 'ok', container: 'MKV', hasCover: true })
    expect(read.kind === 'ok' ? read.fields : []).toContainEqual({ label: 'Seriál', value: 'Game of Thrones' })
    expect(read.kind === 'ok' ? read.audio : null).toEqual([
      { id: 1, number: 2, language: 'und', codec: 'AAC', channels: 1, name: '', isDefault: true, isCommentary: false, isDescribed: false, isEnabled: true },
    ])
    expect(cover?.contentType).toBe('image/jpeg')
    expect(Buffer.from(cover?.bytes ?? [])).toEqual(await readFile(fixturePath('cover.jpg')))
    expect(await coverFolders()).toEqual(before)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('still reads the tags when mkvmerge cannot read the tracks and does not claim that the cover is missing', async () => {
    const video = join(dir, 'tracks-unreadable.mkv')
    await copyFile(fixturePath('clip.mkv'), video)
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      // mkvextract takes no -J, so it fails like an mkvmerge that cannot read the file
      expect(await reader.tags({ ...tools, mkvmerge: tools.mkvextract }, video, false, signal)).toMatchObject({ kind: 'ok', hasCover: null, audio: null })
    } finally {
      warned.mockRestore()
    }
  }, REAL_MEDIA_TIMEOUT_MS)

  test('warns about a video whose format mkvmerge does not know', async () => {
    const video = join(dir, 'unknown.mkv')
    await copyFile(fixturePath('clip.mkv'), video)
    // mkvextract refuses every file that mkvmerge really does not know
    const identified = spyOn(mkvToolNix, 'identify').mockResolvedValue(mediaInfoFromIdentify('{"container":{"recognized":false}}'))
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(await reader.tags(tools, video, false, signal)).toMatchObject({ kind: 'ok', hasCover: null, audio: null })
      expect(warned.mock.calls).toEqual([[`Zvukové stopy sa nedajú prečítať: ${video}`]])
    } finally {
      identified.mockRestore()
      warned.mockRestore()
    }
  }, REAL_MEDIA_TIMEOUT_MS)

  test('says that the tracks of an MP4 need MKVToolNix when it is missing', async () => {
    const video = join(dir, 'no-tool.mp4')
    await copyFile(fixturePath('clip.mp4'), video)
    expect(await reader.tags(mkvToolNixPaths('C:\\nowhere'), video, false, signal)).toMatchObject({ kind: 'ok', container: 'MP4', audio: 'toolMissing' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('reads the known properties of an MP4', async () => {
    const video = join(dir, 'movie.mp4')
    await copyFile(fixturePath('clip.mp4'), video)
    const session = await openWindowsPropertySession(dir)
    await session.write(video, mp4PropertyValues(buildExplorerFields(matrixMetadata())))
    await session.close()

    const read = await reader.tags(tools, video, false, signal)

    expect(read).toMatchObject({ kind: 'ok', container: 'MP4', other: [], hasCover: false, audio: [{ codec: 'AAC', isDefault: true, isEnabled: true }] })
    const fields = read.kind === 'ok' ? read.fields : []
    expect(fields).toContainEqual({ label: 'Názov', value: 'The Matrix' })
    expect(fields).toContainEqual({ label: 'Hodnotenie', value: '4/5' })
  }, REAL_MEDIA_TIMEOUT_MS)
})
