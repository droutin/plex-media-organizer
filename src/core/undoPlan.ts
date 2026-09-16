import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { isPlexorgNfoFile } from './metadata/kodiNfo.ts'
import { pathExists } from './paths.ts'
import type { PlanAction, PlanRow } from './types.ts'

export interface UndoRow {
  kind: 'move' | 'delete'
  source: string
  destination: string
  status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Deleted' | 'Failed'
  reason: string
}

const REVERSIBLE_ACTIONS: ReadonlySet<PlanAction> = new Set(['Move', 'MoveSidecar', 'MoveUnmatched'])
const CREATED_FILE_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteNfo', 'SaveArtwork'])
const NFO_EXTENSION = '.nfo'

export function buildUndoPlan(logRows: PlanRow[]): UndoRow[] {
  const deletes = logRows
    .filter((row) => row.status === 'Written' && CREATED_FILE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'delete', source: row.destination, destination: '', status: 'Pending', reason: '' }))
  const moves = logRows
    .filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'move', source: row.destination, destination: row.source, status: 'Pending', reason: '' }))
  return [...deletes, ...moves]
}

export function countRetainedTagWrites(logRows: PlanRow[]): number {
  return logRows.filter((row) => row.action === 'WriteTags' && row.status === 'Written').length
}

export async function checkUndoRow(row: UndoRow): Promise<UndoRow> {
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Skipped', reason: row.kind === 'delete' ? 'Súbor už neexistuje.' : 'Cieľ už neexistuje.' }
  }
  if (row.kind === 'delete') {
    if (extname(row.source).toLowerCase() === NFO_EXTENSION && !isPlexorgNfoFile(row.source)) {
      return { ...row, status: 'Conflict', reason: 'Súbor nevytvoril plexorg; nezmaže sa.' }
    }
    return row
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Pôvodná cesta už existuje.' }
  }
  return row
}

export async function applyUndoRow(row: UndoRow): Promise<UndoRow> {
  try {
    const checked = await checkUndoRow(row)
    if (checked.status !== 'Pending') return checked
    if (checked.kind === 'delete') {
      await rm(checked.source)
      return { ...checked, status: 'Deleted' }
    }
    await mkdir(dirname(checked.destination), { recursive: true })
    await rename(checked.source, checked.destination)
    return { ...checked, status: 'Moved' }
  } catch (error) {
    return { ...row, status: 'Failed', reason: error instanceof Error ? error.message : String(error) }
  }
}
