import { existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { z } from 'zod'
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
// mkvmerge -J: 0 = identified, 1 = identified with warnings
const MKVMERGE_IDENTIFIED_CODES = new Set([0, 1])
// a whole line that is a label and a percentage; '%' in a file name on another line does not match
const PROGRESS_LINE_PATTERN = /^\D*(\d{1,3})%$/
export const FILE_IN_USE_CODES = ['EPERM', 'EACCES', 'EBUSY']
// 60 s in total: Plex background analysis of one file took 30-32 s in its log
const RENAME_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]
const DIAGNOSTIC_LINE_PATTERN = /^(Error|Warning):/

const IdentifySchema = z.object({
  attachments: z
    .array(z.object({ id: z.number(), file_name: z.string() }))
    .nullish()
    .transform((value) => value ?? []),
})

export function mkvToolNixPaths(directory: string): MkvToolNixPaths {
  return { mkvpropedit: join(directory, 'mkvpropedit.exe'), mkvmerge: join(directory, 'mkvmerge.exe'), mkvextract: join(directory, 'mkvextract.exe') }
}

export function isMkvToolNixAvailable(paths: MkvToolNixPaths): boolean {
  return existsSync(paths.mkvpropedit) && existsSync(paths.mkvmerge)
}

export function attachmentNamesFromIdentify(json: string): string[] {
  return attachmentsFromIdentify(json).map((attachment) => attachment.file_name)
}

function attachmentsFromIdentify(json: string) {
  return IdentifySchema.parse(JSON.parse(json)).attachments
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

export function remuxOutputPath(videoPath: string): string {
  return `${videoPath}${REMUX_SUFFIX}`
}

export function remuxArgs(videoPath: string, outputPath: string): string[] {
  return ['-o', outputPath, videoPath]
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

// mkvpropedit and mkvmerge share exit codes: 0 = success, 1 = success with warnings, 2 = error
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

export async function listAttachments(paths: MkvToolNixPaths, videoPath: string, signal?: AbortSignal) {
  const result = await runProcess(paths.mkvmerge, ['-J', videoPath], undefined, signal)
  if (!MKVMERGE_IDENTIFIED_CODES.has(result.exitCode)) {
    throw new Error(`mkvmerge -J zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}`)
  }
  return attachmentsFromIdentify(result.stdout)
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

// rewrites the file so its first SeekHead lists Info, Tracks and Cues; the original stays on any failure
export async function remuxMatroska(
  paths: MkvToolNixPaths,
  videoPath: string,
  onActivity: (activity: StepActivity) => void,
): Promise<MkvToolOutcome> {
  const outputPath = remuxOutputPath(videoPath)
  try {
    const outcome = mkvMergeOutcome(
      await runProcess(
        paths.mkvmerge,
        remuxArgs(videoPath, outputPath),
        progressReader((percent) => onActivity({ kind: 'rewriting', percent })),
      ),
    )
    if (!outcome.ok) return outcome
    const missing = readMissingSeekHeadTargets(outputPath)
    if (missing === 'unknown') return { ok: false, error: 'SeekHead výstupu mkvmerge sa nedal prečítať.' }
    if (missing.length > 0) {
      return { ok: false, error: `mkvmerge nevytvoril úplný SeekHead (chýba: ${missing.join(', ')}).` }
    }
    await renameWhenFree(outputPath, videoPath, () => onActivity({ kind: 'waitingForFile' }), sleep)
    return outcome
  } finally {
    await rm(outputPath, { force: true })
  }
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

/** Renames over `to`; while another program holds the file it waits and tries again. `onWaiting` is called once. */
export async function renameWhenFree(
  from: string,
  to: string,
  onWaiting: () => void,
  wait: (ms: number) => Promise<void>,
): Promise<void> {
  for (const [attempt, delay] of RENAME_RETRY_DELAYS_MS.entries()) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (!isFileInUse(error)) throw error
    }
    if (attempt === 0) onWaiting()
    await wait(delay)
  }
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
