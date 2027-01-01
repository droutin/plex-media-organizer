import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chmodSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AudioEdit, AudioTrack } from '../audioTracks.ts'
import { baseConfig } from '../testing/baseConfig.ts'
import { CLUSTER, SEGMENT } from '../testing/matroskaBytes.ts'
import type { StepActivity } from '../types.ts'
import { fixturePath } from './fixtures/fixtures.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'
import { audioTracksOf, embedCover, identify, isMkvToolNixAvailable, mkvToolNixPaths, type MediaTrack } from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'

const config = baseConfig({ mkvToolNixPath: 'C:\\Program Files\\MKVToolNix' })
const tools = mkvToolNixPaths(config.mkvToolNixPath)
const canRun = process.platform === 'win32' && isMkvToolNixAvailable(tools)
const REAL_MEDIA_TIMEOUT_MS = 60_000
const UNKNOWN_SIZE = Buffer.from('01ffffffffffffff', 'hex')
const ORIGINAL_KEPT = 'Pôvodné video ostalo bez zmeny.'
const ignoreActivity = () => undefined

describe.skipIf(!canRun)('audio edit on real media files', () => {
  let dir: string
  let template: string
  let writer: MetadataWriter
  let copies = 0

  async function run(command: string, args: string[]): Promise<void> {
    // the fixture is used three times, so mkvmerge warns about repeated track UIDs
    expect((await runProcess(command, args)).exitCode).toBeLessThan(2)
  }

  /** 11.5 s with one Czech (main), one German and one English audio track, subtitles, chapters and a cover. */
  async function createTemplate(): Promise<string> {
    const clip = fixturePath('clip.mkv')
    const subtitles = join(dir, 'subtitles.srt')
    const chapters = join(dir, 'chapters.txt')
    const short = join(dir, 'short.mkv')
    const long = join(dir, 'long.mkv')
    await writeFile(subtitles, '1\n00:00:00,000 --> 00:00:01,000\nahoj\n')
    await writeFile(chapters, 'CHAPTER01=00:00:00.000\nCHAPTER01NAME=Intro\nCHAPTER02=00:00:05.000\nCHAPTER02NAME=End\n')
    await run(tools.mkvmerge, [
      '-o', short,
      '--language', '1:cze', '--track-name', '1:Dabing', clip,
      '-D', '--language', '1:ger', '--default-track-flag', '1:no', clip,
      '-D', '--language', '1:es-419', '--default-track-flag', '1:no', '--commentary-flag', '1:yes', clip,
      '--language', '0:slo', subtitles,
    ])
    // the picture is behind a sound track, as in some downloaded files
    const order = ['--track-order', '0:1,0:0,0:2,0:3,0:4']
    await run(tools.mkvmerge, ['-o', long, ...order, '--cluster-length', '500ms', short, ...Array.from({ length: 9 }, () => ['+', short]).flat()])
    await run(tools.mkvpropedit, [long, '--chapters', chapters])
    await embedCover(tools, long, fixturePath('cover.jpg'))
    return long
  }

  async function copyTemplate(): Promise<string> {
    copies += 1
    const video = join(dir, `${copies}`, 'video.mkv')
    await mkdir(dirname(video))
    await copyFile(template, video)
    return video
  }

  async function edit(video: string, change: Partial<Pick<AudioEdit, 'mainId' | 'removedIds'>>): Promise<AudioEdit> {
    return { video, tracks: audioTracksOf(await identify(tools, video)), mainId: null, removedIds: [], ...change }
  }

  async function idOf(video: string, language: string): Promise<number> {
    const track = (await identify(tools, video)).tracks.find((candidate) => candidate.type === 'audio' && candidate.language === language)
    if (track === undefined) throw new Error(`no ${language} track in ${video}`)
    return track.id
  }

  const languages = (tracks: readonly AudioTrack[]) => tracks.map((track) => track.language)
  const mainLanguages = (tracks: readonly AudioTrack[]) => languages(tracks.filter((track) => track.isDefault))
  const withoutPlace = (tracks: MediaTrack[]) => tracks.map((track) => ({ ...track, id: 0, number: 0 }))

  /** The files next to the video; a copy left behind would be among them. */
  const filesAround = (video: string) => readdir(dirname(video))

  async function expectUntouched(video: string, before: Buffer): Promise<void> {
    expect((await readFile(video)).equals(before)).toBe(true)
    expect(await filesAround(video)).toEqual([basename(video)])
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-audio-'))
    writer = createMetadataWriter(config, { backupDir: join(dir, 'backup') })
    template = await createTemplate()
  }, REAL_MEDIA_TIMEOUT_MS)

  afterAll(async () => {
    await writer.dispose()
    await rm(dir, { recursive: true, force: true })
  })

  test('sets the main track and changes nothing else', async () => {
    const video = await copyTemplate()
    const before = await identify(tools, video)
    const pictureAndSound = async () => {
      const bytes = await readFile(video)
      return bytes.subarray(bytes.indexOf(Buffer.from(CLUSTER)), bytes.lastIndexOf(Buffer.from(CLUSTER)))
    }
    const mediaBefore = await pictureAndSound()
    const activities: StepActivity[] = []

    const outcome = await writer.editAudio(await edit(video, { mainId: await idOf(video, 'de') }), (activity) => activities.push(activity))

    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    const tracks = before.tracks.map((track) => (track.type === 'audio' ? { ...track, isDefault: track.language === 'de' } : track))
    expect(await identify(tools, video)).toEqual({ ...before, tracks })
    expect((await pictureAndSound()).equals(mediaBefore)).toBe(true)
    expect(readMissingSeekHeadTargets(video)).toEqual([])
    expect(activities).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('removes a track, sets the main one and keeps everything else', async () => {
    const video = await copyTemplate()
    const before = await identify(tools, video)
    const activities: StepActivity[] = []
    const change = await edit(video, { mainId: await idOf(video, 'es-419'), removedIds: [await idOf(video, 'cs')] })

    const outcome = await writer.editAudio(change, (activity) => activities.push(activity))

    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    const after = await identify(tools, video)
    expect(after.tracks.map((track) => track.type)).toEqual(['video', 'audio', 'audio', 'subtitles'])
    expect(languages(audioTracksOf(after))).toEqual(['de', 'es-419'])
    expect(mainLanguages(audioTracksOf(after))).toEqual(['es-419'])
    const others = (tracks: MediaTrack[]) => withoutPlace(tracks.filter((track) => track.type !== 'audio'))
    expect(others(after.tracks)).toEqual(others(before.tracks))
    expect(after.attachments.map((attachment) => attachment.file_name)).toEqual(['cover.jpg'])
    expect(after.chapterEntries).toBe(2)
    expect(after.durationNs).toBe(before.durationNs)
    expect([...new Set(activities.map((activity) => activity.kind))]).toEqual(['rewriting', 'checking', 'replacing'])
    expect(await filesAround(video)).toEqual(['video.mkv'])
  }, REAL_MEDIA_TIMEOUT_MS)

  /** Rewrites bytes of a copy of the template; `clusters` are the offsets of its Clusters. */
  async function damagedVideo(damage: (bytes: Buffer, clusters: number[]) => Buffer): Promise<{ video: string; before: Buffer }> {
    const video = await copyTemplate()
    const bytes = await readFile(video)
    const clusters: number[] = []
    for (let at = bytes.indexOf(Buffer.from(CLUSTER)); at !== -1; at = bytes.indexOf(Buffer.from(CLUSTER), at + 1)) clusters.push(at)
    const before = damage(bytes, clusters)
    await writeFile(video, before)
    return { video, before }
  }

  const joined = (bytes: Buffer, padding: number[]) => Buffer.concat([bytes, Buffer.from(padding), bytes])
  const JOINED_REASON = 'Video je zložené z viacerých častí, stopa sa nezmazala.'
  const cutAtThird = (bytes: Buffer, clusters: number[]) => bytes.subarray(0, clusters[Math.floor(clusters.length / 3)])

  test.each<[string, (bytes: Buffer, clusters: number[]) => Buffer, string]>([
    ['that ends before its Segment does', cutAtThird, 'Video je neúplné, stopa sa nezmazala.'],
    [
      'that is cut and does not say how long its Segment is',
      (bytes, clusters) => {
        UNKNOWN_SIZE.copy(bytes, bytes.indexOf(Buffer.from(SEGMENT)) + SEGMENT.length)
        return cutAtThird(bytes, clusters)
      },
      `Nové video je kratšie ako pôvodné, možno bola zmazaná stopa dlhšia ako obraz. ${ORIGINAL_KEPT}`,
    ],
    ['with another one joined behind it', (bytes) => joined(bytes, []), JOINED_REASON],
    ['with another one joined behind a Void and zeros', (bytes) => joined(bytes, [0xec, 0x82, 1, 2, 0, 0, 0]), JOINED_REASON],
    [
      'that mkvmerge copies only with a warning',
      (bytes, clusters) => bytes.fill(0, clusters[3], (clusters[3] ?? 0) + 60),
      ORIGINAL_KEPT,
    ],
  ])('does not remove a track of a video %s', async (_case, damage, reason) => {
    const { video, before } = await damagedVideo(damage)

    const outcome = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'de')] }), ignoreActivity)

    expect(outcome).toMatchObject({ status: 'Failed', reason: expect.stringContaining(reason) })
    await expectUntouched(video, before)
  }, REAL_MEDIA_TIMEOUT_MS)

  test.each<[string, (bytes: Buffer, clusters: number[]) => Buffer, string]>([
    ['that ends before its Segment does', cutAtThird, 'Video je neúplné, hlavná stopa sa nezmenila.'],
    ['with another one joined behind it', (bytes) => joined(bytes, []), 'Video je zložené z viacerých častí, hlavná stopa sa nezmenila.'],
  ])('does not change the main track of a video %s', async (_case, damage, reason) => {
    const { video, before } = await damagedVideo(damage)

    const outcome = await writer.editAudio(await edit(video, { mainId: await idOf(video, 'de') }), ignoreActivity)

    expect(outcome).toEqual({ status: 'Failed', reason, backupPath: null })
    await expectUntouched(video, before)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('removes a track of a video with padding behind its end', async () => {
    const { video } = await damagedVideo((bytes) => Buffer.concat([bytes, Buffer.from([0xec, 0x82, 1, 2]), Buffer.alloc(100_000)]))

    const outcome = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'de')] }), ignoreActivity)

    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('shows the newer language code and edits tracks that have only one of the two codes', async () => {
    const video = await copyTemplate()
    // the first track says German in the old code and Czech in the new one, the second has only the old code
    await run(tools.mkvmerge, ['-o', video, '--disable-language-ietf', template])
    await run(tools.mkvpropedit, [video, '--disable-language-ietf', '--edit', 'track:a1', '--set', 'language=ger', '--set', 'language-ietf=cs'])
    expect((await runProcess(tools.mkvmerge, ['-J', video])).stdout).toMatch(/"language": "ger",\s+"language_ietf": "cs"/)
    expect(languages(audioTracksOf(await identify(tools, video)))).toEqual(['cs', 'ger', 'spa'])

    const main = await writer.editAudio(await edit(video, { mainId: await idOf(video, 'ger') }), ignoreActivity)
    const removal = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'spa')] }), ignoreActivity)

    expect([main.status, removal]).toEqual(['Written', { status: 'Written', reason: '', backupPath: null }])
    expect(languages(audioTracksOf(await identify(tools, video)))).toEqual(['cs', 'de'])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('a removal keeps the older language code of tracks whose newer one says unknown', async () => {
    const video = await copyTemplate()
    const legacyOnly = (track: string, language: string) => ['--edit', track, '--set', `language=${language}`, '--set', 'language-ietf=und']
    await run(tools.mkvpropedit, [video, '--disable-language-ietf', ...legacyOnly('track:a1', 'cze'), ...legacyOnly('track:a2', 'ger'), ...legacyOnly('track:s1', 'slo')])
    expect((await runProcess(tools.mkvmerge, ['-J', video])).stdout).toMatch(/"language": "ger",\s+"language_ietf": "und"/)

    const outcome = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'ger')] }), ignoreActivity)

    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    const after = (await identify(tools, video)).tracks.filter((track) => track.type !== 'video')
    expect(after.map((track) => track.language)).toEqual(['cs', 'es-419', 'sk'])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('a removal keeps the identifier of the video and its links to others', async () => {
    const video = await copyTemplate()
    const uid = (digit: string) => digit.repeat(32)
    await run(tools.mkvmerge, ['-o', video, '--segment-uid', uid('1'), '--link-to-previous', uid('2'), '--link-to-next', uid('3'), template])

    const outcome = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'de')] }), ignoreActivity)

    expect(outcome.status).toBe('Written')
    expect(await identify(tools, video)).toMatchObject({ segmentUid: uid('1'), previousSegmentUid: uid('2'), nextSegmentUid: uid('3') })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.each([['alone', false], ['with a removal', true]])('a disabled track chosen as the main one is enabled, %s', async (_case, isRemoving) => {
    const video = await copyTemplate()
    await run(tools.mkvpropedit, [video, '--edit', 'track:a2', '--set', 'flag-enabled=0'])
    const change = await edit(video, { mainId: await idOf(video, 'de'), removedIds: isRemoving ? [await idOf(video, 'es-419')] : [] })
    expect(change.tracks.map((track) => track.isEnabled)).toEqual([true, false, true])

    const outcome = await writer.editAudio(change, ignoreActivity)

    expect(outcome).toEqual({ status: 'Written', reason: '', backupPath: null })
    const after = audioTracksOf(await identify(tools, video))
    expect(after.every((track) => track.isEnabled)).toBe(true)
    expect(mainLanguages(after)).toEqual(['de'])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('a removal leaves another disabled track disabled', async () => {
    const video = await copyTemplate()
    await run(tools.mkvpropedit, [video, '--edit', 'track:a2', '--set', 'flag-enabled=0'])

    const outcome = await writer.editAudio(await edit(video, { removedIds: [await idOf(video, 'es-419')] }), ignoreActivity)

    expect(outcome.status).toBe('Written')
    expect(audioTracksOf(await identify(tools, video)).map((track) => track.isEnabled)).toEqual([true, false])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('refuses a removal from a read-only video before it copies anything', async () => {
    const video = await copyTemplate()
    const before = await readFile(video)
    const change = await edit(video, { removedIds: [await idOf(video, 'de')] })
    const activities: StepActivity[] = []
    chmodSync(video, 0o444)
    try {
      expect(await writer.editAudio(change, (activity) => activities.push(activity))).toMatchObject({ status: 'Failed', reason: 'Video je iba na čítanie.' })
    } finally {
      chmodSync(video, 0o666)
    }
    expect(activities).toEqual([])
    await expectUntouched(video, before)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('refuses a removal through a symbolic link', async () => {
    const target = await copyTemplate()
    const link = join(dir, 'link.mkv')
    // a link to a file needs admin rights, a junction does not, and lstat reports both the same
    symlinkSync(dirname(target), link, 'junction')
    const { tracks } = await edit(target, {})

    const outcome = await writer.editAudio({ video: link, tracks, mainId: null, removedIds: [await idOf(target, 'de')] }, ignoreActivity)

    expect(outcome).toMatchObject({ status: 'Failed', reason: 'Video je odkaz na iný súbor, stopa sa nezmazala.' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.each<[string, (video: string) => Promise<Partial<AudioEdit>>]>([
    ['a removal', async (video) => ({ removedIds: [await idOf(video, 'de')] })],
    ['a new main track', async (video) => ({ mainId: await idOf(video, 'de') })],
  ])('refuses %s when the video has other tracks than the user saw', async (_case, change) => {
    const video = await copyTemplate()
    const seen = await edit(video, await change(video))
    await run(tools.mkvpropedit, [video, '--edit', 'track:a3', '--set', 'name=Nová'])
    const before = await readFile(video)

    const outcome = await writer.editAudio(seen, ignoreActivity)

    expect(outcome).toEqual({ status: 'Conflict', reason: 'Stopy vo videu sa medzitým zmenili.', backupPath: null })
    await expectUntouched(video, before)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('keeps a file that replaced the video while the edit waited for it', async () => {
    const video = await copyTemplate()
    const change = await edit(video, { removedIds: [await idOf(video, 'de')] })
    const other = Buffer.from('another program wrote this')

    const outcome = await writer.editAudio(change, ({ kind }) => {
      // Windows refuses to rename over a read-only file, like over one that is in use
      if (kind === 'replacing') chmodSync(video, 0o444)
      if (kind !== 'waitingForFile') return
      chmodSync(video, 0o666)
      writeFileSync(video, other)
    })

    expect(outcome).toEqual({ status: 'Conflict', reason: 'Video medzitým zmenil iný program, nič sa neprepísalo.', backupPath: null })
    await expectUntouched(video, other)
  }, REAL_MEDIA_TIMEOUT_MS)

  test('warns instead of rewriting a video without Cues when only the main track changes', async () => {
    const video = await copyTemplate()
    await run(tools.mkvmerge, ['-o', video, '--no-cues', template])
    const activities: StepActivity[] = []

    const outcome = await writer.editAudio(await edit(video, { mainId: await idOf(video, 'de') }), (activity) => activities.push(activity))

    expect(outcome).toEqual({ status: 'Written', reason: 'SeekHead ostal neúplný, Jellyfin nemusí vedieť pretáčať.', backupPath: null })
    expect(mainLanguages(audioTracksOf(await identify(tools, video)))).toEqual(['de'])
    expect(activities).toEqual([])
  }, REAL_MEDIA_TIMEOUT_MS)

  test('reports a header damaged by a main track change', async () => {
    const video = await copyTemplate()
    await run(tools.mkvmerge, ['-o', video, '--no-cues', template])
    const damaging = createMetadataWriter(config, { backupDir: join(dir, 'backup') }, () => ({ kind: 'damaged', error: 'disk odpojený' }))

    const outcome = await damaging.editAudio(await edit(video, { mainId: await idOf(video, 'de') }), ignoreActivity)

    expect(outcome).toMatchObject({ status: 'Failed', reason: expect.stringContaining('Hlavička videa je poškodená') })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('says that the main track was written when only the check after it fails', async () => {
    const video = await copyTemplate()
    const removing = createMetadataWriter(config, { backupDir: join(dir, 'backup') }, (path) => {
      rmSync(path)
      return { kind: 'rebuilt', warning: '' }
    })
    // without Cues the header is rebuilt after the write
    await run(tools.mkvmerge, ['-o', video, '--no-cues', template])

    const outcome = await removing.editAudio(await edit(video, { mainId: await idOf(video, 'de') }), ignoreActivity)

    expect(outcome).toMatchObject({ status: 'Failed', reason: expect.stringMatching(/^Hlavná stopa sa zapísala, ale kontrola videa zlyhala: /) })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('refuses to remove every audio track', async () => {
    const video = await copyTemplate()
    const before = await readFile(video)
    const { tracks } = await edit(video, {})

    const outcome = await writer.editAudio({ video, tracks, mainId: null, removedIds: tracks.map((track) => track.id) }, ignoreActivity)

    expect(outcome.status).toBe('Failed')
    await expectUntouched(video, before)
  }, REAL_MEDIA_TIMEOUT_MS)
})
