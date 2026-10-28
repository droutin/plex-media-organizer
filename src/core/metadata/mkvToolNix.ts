import { existsSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { runProcess, type ProcessResult } from './runProcess.ts'

export const MKV_COVER_ATTACHMENT_NAME = 'cover.jpg'

export interface MkvToolNixPaths {
  mkvpropedit: string
  mkvmerge: string
}

export type MkvToolOutcome = { ok: true; warning: string } | { ok: false; error: string }

const MKVTOOL_SUCCESS = 0
const MKVTOOL_WARNING = 1
const REMUX_SUFFIX = '.remux.tmp'
// mkvmerge -J: 0 = identified, 1 = identified with warnings
const MKVMERGE_IDENTIFIED_CODES = new Set([0, 1])
const DIAGNOSTIC_LINE_PATTERN = /^(Error|Warning):/

const IdentifySchema = z.object({
  attachments: z
    .array(z.object({ file_name: z.string() }))
    .nullish()
    .transform((value) => value ?? []),
})

export function mkvToolNixPaths(directory: string): MkvToolNixPaths {
  return { mkvpropedit: join(directory, 'mkvpropedit.exe'), mkvmerge: join(directory, 'mkvmerge.exe') }
}

export function isMkvToolNixAvailable(paths: MkvToolNixPaths): boolean {
  return existsSync(paths.mkvpropedit) && existsSync(paths.mkvmerge)
}

export function attachmentNamesFromIdentify(json: string): string[] {
  return IdentifySchema.parse(JSON.parse(json)).attachments.map((attachment) => attachment.file_name)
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
function toolOutcome(tool: 'mkvpropedit' | 'mkvmerge', result: ProcessResult): MkvToolOutcome {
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

async function listAttachmentNames(paths: MkvToolNixPaths, videoPath: string): Promise<string[]> {
  const result = await runProcess(paths.mkvmerge, ['-J', videoPath])
  if (!MKVMERGE_IDENTIFIED_CODES.has(result.exitCode)) {
    throw new Error(`mkvmerge -J zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}`)
  }
  return attachmentNamesFromIdentify(result.stdout)
}

export async function embedCover(paths: MkvToolNixPaths, videoPath: string, coverPath: string): Promise<MkvToolOutcome> {
  const replaceExisting = (await listAttachmentNames(paths, videoPath)).includes(MKV_COVER_ATTACHMENT_NAME)
  return mkvPropeditOutcome(
    await runProcess(paths.mkvpropedit, coverAttachmentArgs(videoPath, coverPath, replaceExisting)),
  )
}

// rewrites the file so its first SeekHead lists Info, Tracks and Cues; the original stays on any failure
export async function remuxMatroska(paths: MkvToolNixPaths, videoPath: string): Promise<MkvToolOutcome> {
  const outputPath = remuxOutputPath(videoPath)
  try {
    const outcome = mkvMergeOutcome(await runProcess(paths.mkvmerge, remuxArgs(videoPath, outputPath)))
    if (!outcome.ok) return outcome
    const missing = readMissingSeekHeadTargets(outputPath)
    if (missing === 'unknown') return { ok: false, error: 'SeekHead výstupu mkvmerge sa nedal prečítať.' }
    if (missing.length > 0) {
      return { ok: false, error: `mkvmerge nevytvoril úplný SeekHead (chýba: ${missing.join(', ')}).` }
    }
    await rename(outputPath, videoPath)
    return outcome
  } finally {
    await rm(outputPath, { force: true })
  }
}

export async function writeTags(
  paths: MkvToolNixPaths,
  videoPath: string,
  segmentTitle: string,
  tagsXmlPath: string,
): Promise<MkvToolOutcome> {
  return mkvPropeditOutcome(await runProcess(paths.mkvpropedit, tagsArgs(videoPath, segmentTitle, tagsXmlPath)))
}
