import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, extname, parse } from 'node:path'
import { isPlexmoNfoFile } from './metadata/kodiNfo.ts'
import { moveFileNoClobber, pathExists } from './paths.ts'
import type { PlanAction, PlanRow } from './types.ts'
import { undoRowPath } from './undoRowPath.ts'

/** One reversible step of an undo run: move a file back, delete a file the run created, or put a replaced file back from its backup. */
export type UndoRow =
  | { kind: 'move'; source: string; destination: string; status: UndoStatus; reason: string }
  | { kind: 'delete'; path: string; status: UndoStatus; reason: string }
  | { kind: 'restore'; target: string; backupPath: string; status: UndoStatus; reason: string }

type UndoStatus = 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Deleted' | 'Restored' | 'Failed'

const REVERSIBLE_ACTIONS: ReadonlySet<PlanAction> = new Set(['Move', 'MoveSidecar', 'MoveUnmatched'])
const CREATED_FILE_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteNfo', 'SaveArtwork'])
const NFO_EXTENSION = '.nfo'

/** `undone` holds the keys of the steps earlier undos of this log have finished; those are left out. */
export function buildUndoPlan(logRows: PlanRow[], undone: ReadonlySet<string>): UndoRow[] {
  const createdFiles = logRows
    .filter((row) => row.status === 'Written' && CREATED_FILE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow =>
      row.backupPath === undefined
        ? { kind: 'delete', path: row.destination, status: 'Pending', reason: '' }
        : { kind: 'restore', target: row.destination, backupPath: row.backupPath, status: 'Pending', reason: '' },
    )
  const moves = logRows
    .filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'move', source: row.destination, destination: row.source, status: 'Pending', reason: '' }))
  return [...createdFiles, ...moves].filter((row) => !undone.has(undoStepKey(row)))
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
