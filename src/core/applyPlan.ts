import { mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { MetadataWriter, WriteOutcome } from './metadata/metadataWriter.ts'
import { pathExists, samePath } from './paths.ts'
import type { MetadataPayload, PlanAction, PlanRow, RunMode, StepActivity } from './types.ts'

export const VIDEO_NOT_MOVED_REASON = 'Video sa nepresunulo, preto sa tento krok vynechal.'

const METADATA_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteTags', 'WriteNfo', 'SaveArtwork', 'EditAudio'])

function movedVideoPathFor(row: PlanRow, payload: MetadataPayload): string | null {
  switch (payload.kind) {
    case 'matroskaTags':
    case 'mp4Properties':
      return row.destination
    case 'nfo':
      return payload.videoPath
    case 'artwork':
    case 'audio':
      return null
  }
}

async function videoMoveMissed(row: PlanRow, payload: MetadataPayload): Promise<boolean> {
  const videoPath = movedVideoPathFor(row, payload)
  if (videoPath === null || samePath(row.source, videoPath)) return false
  return pathExists(row.source)
}

// null when the writer itself reports a missing video
function requiredPathFor(row: PlanRow, payload: MetadataPayload): string | null {
  switch (payload.kind) {
    case 'matroskaTags':
    case 'mp4Properties':
      return row.destination
    case 'nfo':
      return payload.videoPath ?? dirname(row.destination)
    case 'artwork':
      return dirname(row.destination)
    case 'audio':
      return null
  }
}

async function applyMetadataRow(
  row: PlanRow,
  writer: MetadataWriter,
  onActivity: (activity: StepActivity) => void,
): Promise<PlanRow> {
  const payload = row.payload
  if (!payload) return { ...row, status: 'Failed', reason: 'Chýbajú metadáta pre zápis.' }
  const requiredPath = requiredPathFor(row, payload)
  if ((await videoMoveMissed(row, payload)) || (requiredPath !== null && !(await pathExists(requiredPath)))) {
    return { ...row, status: 'Skipped', reason: VIDEO_NOT_MOVED_REASON }
  }
  const outcome = await (() => {
    switch (payload.kind) {
      case 'matroskaTags':
        return writer.writeMatroskaTags(row.destination, payload, onActivity)
      case 'mp4Properties':
        return writer.writeMp4Properties(row.destination, payload)
      case 'nfo':
        return writer.writeNfo(row.destination, payload)
      case 'artwork':
        return writer.saveArtwork(row.destination, payload)
      case 'audio':
        return writer.editAudio(payload.edit, onActivity)
    }
  })()
  const result: PlanRow = { ...row, status: outcome.status, reason: reasonAfter(row, outcome) }
  return outcome.backupPath === null ? result : { ...result, backupPath: outcome.backupPath }
}

function reasonAfter(row: PlanRow, outcome: WriteOutcome): string {
  if (outcome.reason === '') return row.reason
  // a removed track cannot be put back, so the log keeps its name whatever happened
  return row.action === 'EditAudio' ? `${row.reason} ${outcome.reason}` : outcome.reason
}

export async function applyPlanRow(
  row: PlanRow,
  writer: MetadataWriter,
  onActivity: (activity: StepActivity) => void,
): Promise<PlanRow> {
  if (row.status !== 'Planned') return row
  if (METADATA_ACTIONS.has(row.action)) return applyMetadataRow(row, writer, onActivity)
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Failed', reason: 'Zdroj už neexistuje.' }
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Cieľ vznikol počas behu; nič sa neprepísalo.' }
  }
  try {
    await mkdir(dirname(row.destination), { recursive: true })
    await rename(row.source, row.destination)
    return { ...row, status: 'Moved' }
  } catch (error) {
    return { ...row, status: 'Failed', reason: error instanceof Error ? error.message : String(error) }
  }
}

export async function applyPlan(plan: PlanRow[], writer: MetadataWriter): Promise<PlanRow[]> {
  const result: PlanRow[] = []
  for (const row of plan) {
    result.push(await applyPlanRow(row, writer, () => undefined))
  }
  return result
}

async function listDirectoriesDeepestFirst(sourcePath: string): Promise<string[]> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const directories: string[] = []
  for (const relativePath of relativePaths) {
    const fullPath = join(sourcePath, relativePath)
    const info = await stat(fullPath)
    if (info.isDirectory()) directories.push(fullPath)
  }
  return directories.sort((a, b) => b.length - a.length)
}

export async function removeEmptyFolders(
  sourcePath: string,
  context: { runId: string; timestamp: string; mode: RunMode },
): Promise<PlanRow[]> {
  const rows: PlanRow[] = []
  const directories = await listDirectoriesDeepestFirst(sourcePath)
  for (const directory of directories) {
    const entries = await readdir(directory)
    if (entries.length > 0) continue
    try {
      await rmdir(directory)
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Removed',
        confidence: 'High', reason: 'Prázdny priečinok.',
      })
    } catch (error) {
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Failed',
        confidence: 'High', reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return rows
}
