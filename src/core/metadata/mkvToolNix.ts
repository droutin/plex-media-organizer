import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { runProcess, type ProcessResult } from './runProcess.ts'

export const MKV_COVER_ATTACHMENT_NAME = 'cover.jpg'

export interface MkvToolNixPaths {
  mkvpropedit: string
  mkvmerge: string
}

export type MkvToolOutcome = { ok: true; warning: string } | { ok: false; error: string }

const MKVPROPEDIT_SUCCESS = 0
const MKVPROPEDIT_WARNING = 1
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

export function mkvPropeditOutcome(result: ProcessResult): MkvToolOutcome {
  if (result.exitCode === MKVPROPEDIT_SUCCESS) return { ok: true, warning: '' }
  if (result.exitCode === MKVPROPEDIT_WARNING) {
    return { ok: true, warning: `mkvpropedit varovanie: ${diagnosticLine(result)}` }
  }
  return { ok: false, error: `mkvpropedit zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}` }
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

export async function writeTags(
  paths: MkvToolNixPaths,
  videoPath: string,
  segmentTitle: string,
  tagsXmlPath: string,
): Promise<MkvToolOutcome> {
  return mkvPropeditOutcome(await runProcess(paths.mkvpropedit, tagsArgs(videoPath, segmentTitle, tagsXmlPath)))
}
