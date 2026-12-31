import { mkdir, readdir, rename, rm } from 'node:fs/promises'
import { dirname, extname, join, parse } from 'node:path'
import { isPlexmoNfoFile } from './metadata/kodiNfo.ts'
import { hasErrorCode, moveFileNoClobber, pathExists } from './paths.ts'
import type { PlanAction, PlanRow } from './types.ts'
import { undoRowPath } from './undoRowPath.ts'
import { VIDEO_EXTENSIONS } from './videoFiles.ts'

/**
 * One reversible step of an undo run: move a file back, delete a file the run created, or put a replaced file back
 * from its backup. `folder` is set on a file that serves its whole folder, which stays while a video is there.
 */
export type UndoRow =
  | { kind: 'move'; source: string; destination: string; status: UndoStatus; reason: string }
  | { kind: 'delete'; path: string; status: UndoStatus; reason: string; folder?: string }
  | { kind: 'restore'; target: string; backupPath: string; status: UndoStatus; reason: string }

type UndoStatus = 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Deleted' | 'Restored' | 'Failed'

const REVERSIBLE_ACTIONS: ReadonlySet<PlanAction> = new Set(['Move', 'MoveSidecar', 'MoveUnmatched'])
const CREATED_FILE_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteNfo', 'SaveArtwork'])
const NFO_EXTENSION = '.nfo'

/** `undone` holds the keys of the steps earlier undos of this log have finished; those are left out. */
export function buildUndoPlan(logRows: PlanRow[], undone: ReadonlySet<string>): UndoRow[] {
  const videoNames = new Set(logRows.filter((row) => !CREATED_FILE_ACTIONS.has(row.action)).map((row) => withoutExtension(row.destination)))
  // a metadata run moves no video, so its files would never go
  const isOfFolder = (row: PlanRow) => row.mode !== 'Tag' && !videoNames.has(withoutExtension(row.destination))
  const createdFiles = logRows
    .filter((row) => row.status === 'Written' && CREATED_FILE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow =>
      row.backupPath === undefined
        ? { kind: 'delete', path: row.destination, status: 'Pending', reason: '', ...(isOfFolder(row) ? { folder: dirname(row.destination) } : {}) }
        : { kind: 'restore', target: row.destination, backupPath: row.backupPath, status: 'Pending', reason: '' },
    )
  const moves = logRows
    .filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'move', source: row.destination, destination: row.source, status: 'Pending', reason: '' }))
  const [ofVideos, ofFolders] = [createdFiles.filter((row) => !hasFolder(row)), createdFiles.filter(hasFolder)]
  // the folder files wait for the moves, as only then it is known which videos stay
  return [...ofVideos, ...moves, ...ofFolders].filter((row) => !undone.has(undoStepKey(row)))
}

/** The rows without the files that stay because their folder keeps a video none of the rows moves back. */
export async function withoutKeptFiles(rows: UndoRow[]): Promise<UndoRow[]> {
  const movedBack = new Set(rows.filter((row) => row.kind === 'move').map((row) => row.source.toLowerCase()))
  const carriedOut: UndoRow[] = []
  for (const row of rows) {
    const videos = hasFolder(row) ? await videosIn(row.folder) : []
    if (videos.every((video) => movedBack.has(video.toLowerCase()))) carriedOut.push(row)
  }
  return carriedOut
}

/** Names a step of one run log, the same in every undo of it. */
export function undoStepKey(row: UndoRow): string {
  return `${row.kind}:${undoRowPath(row)}`
}

export function countRetainedTagWrites(logRows: PlanRow[]): number {
  return logRows.filter((row) => row.action === 'WriteTags' && row.status === 'Written').length
}

export async function checkUndoRow(row: UndoRow): Promise<UndoRow> {
  switch (row.kind) {
    case 'delete':
      if (hasFolder(row) && (await videosIn(row.folder)).length > 0) {
        return { ...row, status: 'Skipped', reason: 'Ostáva, v priečinku je ďalšie video.' }
      }
      if (!(await pathExists(row.path))) {
        // on a drive that is not there the file only looks deleted
        const { root } = parse(row.path)
        if (!(await pathExists(root))) return { ...row, status: 'Failed', reason: `Disk nie je pripojený: ${root}` }
        return { ...row, status: 'Skipped', reason: 'Súbor už neexistuje.' }
      }
      if (extname(row.path).toLowerCase() === NFO_EXTENSION && !isPlexmoNfoFile(row.path)) {
        return { ...row, status: 'Conflict', reason: 'Súbor nevytvoril plexmo; nezmaže sa.' }
      }
      return row
    case 'restore':
      if (!(await pathExists(row.backupPath))) return { ...row, status: 'Conflict', reason: `Záloha chýba: ${row.backupPath}` }
      return row
    case 'move':
      if (!(await pathExists(row.source))) return { ...row, status: 'Conflict', reason: 'Súbor tu už nie je alebo disk nie je pripojený.' }
      if (await pathExists(row.destination)) return { ...row, status: 'Conflict', reason: 'Pôvodná cesta už existuje.' }
      return row
  }
}

export async function applyUndoRow(row: UndoRow): Promise<UndoRow> {
  try {
    const checked = await checkUndoRow(row)
    if (checked.status !== 'Pending') return checked
    switch (checked.kind) {
      case 'delete':
        await rm(checked.path)
        return { ...checked, status: 'Deleted' }
      case 'restore':
        return await restoreFromBackup(checked)
      case 'move':
        await mkdir(dirname(checked.destination), { recursive: true })
        await rename(checked.source, checked.destination)
        return { ...checked, status: 'Moved' }
    }
  } catch (error) {
    return { ...row, status: 'Failed', reason: errorText(error) }
  }
}

function hasFolder(row: UndoRow): row is Extract<UndoRow, { kind: 'delete' }> & { folder: string } {
  return row.kind === 'delete' && row.folder !== undefined
}

function withoutExtension(path: string): string {
  return path.slice(0, path.length - extname(path).length).toLowerCase()
}

async function videosIn(folder: string): Promise<string[]> {
  try {
    const names = await readdir(folder, { recursive: true })
    return names.filter((name) => VIDEO_EXTENSIONS.has(extname(name).toLowerCase())).map((name) => join(folder, name))
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return []
    throw error
  }
}

async function restoreFromBackup(row: Extract<UndoRow, { kind: 'restore' }>): Promise<UndoRow> {
  const replacedPath = (await pathExists(row.target)) ? `${row.backupPath}.undone-${Date.now()}` : null
  if (replacedPath !== null) await moveFileNoClobber(row.target, replacedPath)
  try {
    await moveFileNoClobber(row.backupPath, row.target)
  } catch (error) {
    return { ...row, status: 'Failed', reason: await failedRestoreReason(row, replacedPath, error) }
  }
  const reason = replacedPath === null ? '' : `Obnovené zo zálohy; súbor z behu je odložený v ${replacedPath}.`
  return { ...row, status: 'Restored', reason }
}

async function failedRestoreReason(
  row: Extract<UndoRow, { kind: 'restore' }>,
  replacedPath: string | null,
  error: unknown,
): Promise<string> {
  const base = `Pôvodný súbor ostal v zálohe ${row.backupPath}: ${errorText(error)}`
  if (replacedPath === null) return base
  try {
    await moveFileNoClobber(replacedPath, row.target)
    return base
  } catch (putBackError) {
    return `${base}; aktuálny súbor ostal v ${replacedPath} (návrat zlyhal: ${errorText(putBackError)})`
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
