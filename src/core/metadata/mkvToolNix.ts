import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
import type { AudioTrack } from '../audioTracks.ts'
import { errorMessage } from '../errors.ts'
import { hasErrorCode } from '../paths.ts'
import type { StepActivity } from '../types.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { runProcess, type ProcessResult } from './runProcess.ts'

export const MKV_COVER_ATTACHMENT_NAME = 'cover.jpg'

export interface MkvToolNixPaths {
  mkvpropedit: string
  mkvmerge: string
  /** Only reading needs it; writing works without. */
  mkvextract: string
}

export type MkvToolOutcome = { ok: true; warning: string } | { ok: false; error: string }

const MKVTOOL_SUCCESS = 0
const MKVTOOL_WARNING = 1
const REMUX_SUFFIX = '.remux.tmp'
// a character is at most 2 of the 255 units Windows allows in a name, so the hash and the suffix always fit
const REMUX_NAME_CHARACTERS = 60
// mkvmerge -J: 0 = identified, 1 = identified with warnings
const MKVMERGE_IDENTIFIED_CODES = new Set([0, 1])
// a whole line that is a label and a percentage; '%' in a file name on another line does not match
const PROGRESS_LINE_PATTERN = /^\D*(\d{1,3})%$/
export const FILE_IN_USE_CODES = ['EPERM', 'EACCES', 'EBUSY']
// 60 s in total: Plex background analysis of one file took 30-32 s in its log
const RENAME_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]
const DIAGNOSTIC_LINE_PATTERN = /^(Error|Warning):/

/** One track of any type as mkvmerge lists it. */
export interface MediaTrack extends AudioTrack {
  type: string
}

/** What `mkvmerge -J` says about a video. */
export interface MediaInfo {
  /** False when mkvmerge does not know the format; everything else is empty then. */
  isRecognized: boolean
  attachments: Array<{ id: number; file_name: string }>
  tracks: MediaTrack[]
  /** Tracks whose older language code names a language while the newer one says it is unknown. */
  legacyLanguages: Array<{ trackId: number; language: string }>
  chapterEntries: number
  /** Null when the header of the video names none. */
  durationNs: number | null
  /** Tells this video from others; the next two name the videos it continues and is continued by. */
  segmentUid: string | null
  previousSegmentUid: string | null
  nextSegmentUid: string | null
}

const IdentifySchema = z.object({
  attachments: z.array(z.object({ id: z.number(), file_name: z.string() })).nullish(),
  chapters: z.array(z.object({ num_entries: z.number() })).nullish(),
  container: z
    .object({
      recognized: z.boolean().nullish(),
      properties: z
        .object({
          duration: z.number().nullish(),
          segment_uid: z.string().nullish(),
          previous_segment_uid: z.string().nullish(),
          next_segment_uid: z.string().nullish(),
        })
        .nullish(),
    })
    .nullish(),
  tracks: z
    .array(
      z.object({
        id: z.number(),
        type: z.string(),
        codec: z.string(),
        properties: z.object({
          number: z.number(),
          language: z.string().nullish(),
          language_ietf: z.string().nullish(),
          track_name: z.string().nullish(),
          audio_channels: z.number().nullish(),
          default_track: z.boolean().nullish(),
          enabled_track: z.boolean().nullish(),
          flag_commentary: z.boolean().nullish(),
          flag_visual_impaired: z.boolean().nullish(),
        }),
      }),
    )
    .nullish(),
})

export function mkvToolNixPaths(directory: string): MkvToolNixPaths {
  return { mkvpropedit: join(directory, 'mkvpropedit.exe'), mkvmerge: join(directory, 'mkvmerge.exe'), mkvextract: join(directory, 'mkvextract.exe') }
}

export function isMkvToolNixAvailable(paths: MkvToolNixPaths): boolean {
  return existsSync(paths.mkvpropedit) && existsSync(paths.mkvmerge)
}

export function mediaInfoFromIdentify(json: string): MediaInfo {
  const { attachments, chapters, container, tracks } = IdentifySchema.parse(JSON.parse(json))
  return {
    isRecognized: container?.recognized ?? false,
    attachments: attachments ?? [],
    tracks: (tracks ?? []).map(({ id, type, codec, properties }) => ({
      type,
      id,
      number: properties.number,
      language: (properties.language_ietf === 'und' ? null : properties.language_ietf) ?? properties.language ?? '',
      codec,
      channels: properties.audio_channels ?? null,
      name: properties.track_name ?? '',
      isDefault: properties.default_track ?? false,
      isEnabled: properties.enabled_track ?? true,
      isCommentary: properties.flag_commentary ?? false,
      isDescribed: properties.flag_visual_impaired ?? false,
    })),
    legacyLanguages: (tracks ?? []).flatMap(({ id, properties: { language, language_ietf } }) =>
      language_ietf === 'und' && language && language !== 'und' ? [{ trackId: id, language }] : [],
    ),
    chapterEntries: (chapters ?? []).reduce((sum, chapter) => sum + chapter.num_entries, 0),
    durationNs: container?.properties?.duration ?? null,
    segmentUid: container?.properties?.segment_uid ?? null,
    previousSegmentUid: container?.properties?.previous_segment_uid ?? null,
    nextSegmentUid: container?.properties?.next_segment_uid ?? null,
  }
}

export function audioTracksOf({ tracks }: MediaInfo): AudioTrack[] {
  return tracks.filter((track) => track.type === 'audio').map(({ type: _type, ...track }) => track)
}

export function coverAttachmentArgs(videoPath: string, coverPath: string, replaceExisting: boolean): string[] {
  return [
    videoPath,
    ...(replaceExisting ? ['--delete-attachment', `name:${MKV_COVER_ATTACHMENT_NAME}`] : []),
    '--attachment-name',
    MKV_COVER_ATTACHMENT_NAME,
    '--attachment-mime-type',
    'image/jpeg',
    '--add-attachment',
    coverPath,
  ]
}

/** The same for every edit of a video, so the next one replaces what a killed program left behind. */
export function remuxOutputPath(videoPath: string): string {
  const name = basename(videoPath)
  const start = [...name].slice(0, REMUX_NAME_CHARACTERS).join('')
  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8)
  return join(dirname(videoPath), `${start}.${hash}${REMUX_SUFFIX}`)
}

export function remuxArgs(videoPath: string, outputPath: string, media: SegmentIdentity & Pick<MediaInfo, 'legacyLanguages'>): string[] {
  return ['-o', outputPath, ...segmentArgs(media), ...languageArgs(media.legacyLanguages), videoPath]
}

type SegmentIdentity = Pick<MediaInfo, 'segmentUid' | 'previousSegmentUid' | 'nextSegmentUid'>

// mkvmerge copies only the newer code, which would leave these tracks without a language
function languageArgs(languages: MediaInfo['legacyLanguages']): string[] {
  return languages.flatMap(({ trackId, language }) => ['--language', `${trackId}:${language}`])
}

// mkvmerge gives its output a new identifier and drops the links unless it is told them
function segmentArgs({ segmentUid, previousSegmentUid, nextSegmentUid }: SegmentIdentity): string[] {
  return [
    ...(segmentUid === null ? [] : ['--segment-uid', segmentUid]),
    ...(previousSegmentUid === null ? [] : ['--link-to-previous', previousSegmentUid]),
    ...(nextSegmentUid === null ? [] : ['--link-to-next', nextSegmentUid]),
  ]
}

export function tagsArgs(videoPath: string, segmentTitle: string, tagsXmlPath: string): string[] {
  return [videoPath, '--edit', 'info', '--set', `title=${segmentTitle}`, '--tags', `global:${tagsXmlPath}`]
}

function diagnosticLine(result: ProcessResult): string {
  const lines = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  return lines.find((line) => DIAGNOSTIC_LINE_PATTERN.test(line)) ?? lines[lines.length - 1] ?? ''
}

// mkvpropedit, mkvmerge and mkvextract share exit codes: 0 = success, 1 = success with warnings, 2 = error
function toolOutcome(tool: 'mkvpropedit' | 'mkvmerge' | 'mkvextract', result: ProcessResult): MkvToolOutcome {
  if (result.exitCode === MKVTOOL_SUCCESS) return { ok: true, warning: '' }
  if (result.exitCode === MKVTOOL_WARNING) {
    return { ok: true, warning: `${tool} varovanie: ${diagnosticLine(result)}` }
  }
  return { ok: false, error: `${tool} zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}` }
}

export function mkvPropeditOutcome(result: ProcessResult): MkvToolOutcome {
  return toolOutcome('mkvpropedit', result)
}

export function mkvMergeOutcome(result: ProcessResult): MkvToolOutcome {
  return toolOutcome('mkvmerge', result)
}

export async function identify(paths: MkvToolNixPaths, videoPath: string, signal?: AbortSignal): Promise<MediaInfo> {
  const result = await runProcess(paths.mkvmerge, ['-J', videoPath], undefined, signal)
  if (!MKVMERGE_IDENTIFIED_CODES.has(result.exitCode)) {
    throw new Error(`mkvmerge -J zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}`)
  }
  return mediaInfoFromIdentify(result.stdout)
}

export async function listAttachments(paths: MkvToolNixPaths, videoPath: string, signal?: AbortSignal) {
  return (await identify(paths, videoPath, signal)).attachments
}

/** The tags XML of an MKV; empty when the file has no tags. */
export async function extractTagsXml(paths: MkvToolNixPaths, videoPath: string, signal: AbortSignal): Promise<string> {
  return (await mkvextract(paths, [videoPath, 'tags'], signal)).stdout
}

export async function extractAttachment(
  paths: MkvToolNixPaths,
  videoPath: string,
  id: number,
  outputPath: string,
  signal: AbortSignal,
): Promise<void> {
  await mkvextract(paths, [videoPath, 'attachments', `${id}:${outputPath}`], signal)
}

async function mkvextract(paths: MkvToolNixPaths, args: string[], signal: AbortSignal): Promise<ProcessResult> {
  const result = await runProcess(paths.mkvextract, args, undefined, signal)
  const outcome = toolOutcome('mkvextract', result)
  if (!outcome.ok) throw new Error(outcome.error)
  return result
}

export async function embedCover(paths: MkvToolNixPaths, videoPath: string, coverPath: string): Promise<MkvToolOutcome> {
  const replaceExisting = (await listAttachments(paths, videoPath)).some((attachment) => attachment.file_name === MKV_COVER_ATTACHMENT_NAME)
  return mkvPropeditOutcome(
    await runProcess(paths.mkvpropedit, coverAttachmentArgs(videoPath, coverPath, replaceExisting)),
  )
}

/** Gives every track in `tracks` the default and enabled flag it carries, in place. */
export async function editAudioFlags(paths: MkvToolNixPaths, videoPath: string, tracks: readonly AudioTrack[]): Promise<MkvToolOutcome> {
  const flags = tracks.flatMap(({ number, isDefault, isEnabled }) => [
    '--edit',
    `track:@${number}`,
    '--set',
    `flag-default=${isDefault ? 1 : 0}`,
    '--set',
    `flag-enabled=${isEnabled ? 1 : 0}`,
  ])
  return mkvPropeditOutcome(await runProcess(paths.mkvpropedit, [videoPath, ...flags]))
}

/** Copies the video without the audio tracks `removedIds`; the audio tracks `kept` get the default and enabled flag they carry. */
export async function removeAudioTracks(
  paths: MkvToolNixPaths,
  files: { videoPath: string; outputPath: string; media: MediaInfo },
  tracks: { removedIds: readonly number[]; kept: readonly AudioTrack[] },
  onPercent: (percent: number) => void,
): Promise<MkvToolOutcome> {
  const args = [
    '--flush-on-close',
    '-o',
    files.outputPath,
    ...segmentArgs(files.media),
    '--audio-tracks',
    `!${tracks.removedIds.join(',')}`,
    ...tracks.kept.flatMap(({ id, isDefault, isEnabled }) => [
      '--default-track-flag',
      `${id}:${isDefault ? 'yes' : 'no'}`,
      '--track-enabled-flag',
      `${id}:${isEnabled ? 'yes' : 'no'}`,
    ]),
    ...languageArgs(files.media.legacyLanguages.filter(({ trackId }) => !tracks.removedIds.includes(trackId))),
    files.videoPath,
  ]
  return mkvMergeOutcome(await runProcess(paths.mkvmerge, args, progressReader(onPercent)))
}

// rewrites the file so its first SeekHead lists Info, Tracks and Cues; the original stays on any failure
export async function remuxMatroska(
  paths: MkvToolNixPaths,
  videoPath: string,
  onActivity: (activity: StepActivity) => void,
): Promise<MkvToolOutcome> {
  const outputPath = remuxOutputPath(videoPath)
  try {
    const media = await identify(paths, videoPath)
    const outcome = mkvMergeOutcome(
      await runProcess(
        paths.mkvmerge,
        remuxArgs(videoPath, outputPath, media),
        progressReader((percent) => onActivity({ kind: 'rewriting', percent })),
      ),
    )
    if (!outcome.ok) return outcome
    const problem = outputSeekHeadProblem(outputPath)
    if (problem !== null) return { ok: false, error: problem }
    await renameWhenFree(outputPath, videoPath, {
      beforeAttempt: async () => undefined,
      onWaiting: () => onActivity({ kind: 'waitingForFile' }),
      wait: sleep,
    })
    return outcome
  } finally {
    await rm(outputPath, { force: true })
  }
}

/** Why players could not seek in a file mkvmerge wrote; null when they can. */
export function outputSeekHeadProblem(outputPath: string): string | null {
  const missing = readMissingSeekHeadTargets(outputPath)
  if (missing === 'unknown') return 'SeekHead výstupu mkvmerge sa nedal prečítať.'
  return missing.length > 0 ? `mkvmerge nevytvoril úplný SeekHead (chýba: ${missing.join(', ')}).` : null
}

/** Turns pieces of mkvmerge output into percentages; each change is reported once. */
export function progressReader(onPercent: (percent: number) => void): (text: string) => void {
  let pending = ''
  let last: number | null = null
  return (text) => {
    const lines = (pending + text).split(/[\r\n]/)
    pending = lines.pop() ?? ''
    for (const line of lines) {
      const match = PROGRESS_LINE_PATTERN.exec(line)
      if (!match) continue
      const percent = Number(match[1])
      if (percent === last) continue
      last = percent
      onPercent(percent)
    }
  }
}

interface RenameHooks {
  /** Runs right before every try; a rejection ends the waiting and leaves `to` as it is. */
  beforeAttempt: () => Promise<void>
  /** Called once. */
  onWaiting: () => void
  wait: (ms: number) => Promise<void>
}

/** Renames over `to`; while another program holds the file it waits and tries again. */
export async function renameWhenFree(from: string, to: string, { beforeAttempt, onWaiting, wait }: RenameHooks): Promise<void> {
  for (const [attempt, delay] of RENAME_RETRY_DELAYS_MS.entries()) {
    await beforeAttempt()
    try {
      return await rename(from, to)
    } catch (error) {
      if (!isFileInUse(error)) throw error
    }
    if (attempt === 0) onWaiting()
    await wait(delay)
  }
  await beforeAttempt()
  try {
    await rename(from, to)
  } catch (error) {
    if (!isFileInUse(error)) throw error
    throw new Error(`Súbor drží iný program: ${errorMessage(error)}`, { cause: error })
  }
}

function isFileInUse(error: unknown): boolean {
  return FILE_IN_USE_CODES.some((code) => hasErrorCode(error, code))
}

export async function writeTags(
  paths: MkvToolNixPaths,
  videoPath: string,
  segmentTitle: string,
  tagsXmlPath: string,
): Promise<MkvToolOutcome> {
  return mkvPropeditOutcome(await runProcess(paths.mkvpropedit, tagsArgs(videoPath, segmentTitle, tagsXmlPath)))
}
