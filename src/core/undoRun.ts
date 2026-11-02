import { RUN_STOPPED_REASON } from './applyRun.ts'
import { applyUndoRow, type UndoRow } from './undoPlan.ts'

interface UndoHooks {
  onRow: (row: UndoRow, index: number) => void
  shouldStop: () => boolean
}

export function isUndoableLog(path: string): boolean {
  return path.includes('-apply.csv') || path.includes('-tag.csv')
}

/** Undoes rows in order; once `shouldStop` is true, the current and all later rows become Skipped. */
export async function undoRows(rows: UndoRow[], hooks: UndoHooks): Promise<UndoRow[]> {
  const results: UndoRow[] = []
  let stopped = false
  for (const [index, row] of rows.entries()) {
    stopped ||= hooks.shouldStop()
    const result: UndoRow = stopped
      ? { ...row, status: 'Skipped', reason: RUN_STOPPED_REASON }
      : await applyUndoRow(row)
    results.push(result)
    hooks.onRow(result, index)
  }
  return results
}

/** Short label for a run log: its timestamp and mode, or the file name when it does not follow the naming scheme. */
export function describeRunLog(path: string): string {
  const fileName = path.split(/[\\/]/).pop() ?? path
  const match = /^plex-organizer-(\d{8}-\d{6})-(preview|apply|tag)\.csv$/i.exec(fileName)
  if (!match) return fileName
  return `${match[1]} (${match[2]})`
}

export function countUndoKinds(rows: UndoRow[]): { moves: number; deletes: number } {
  const moves = rows.filter((row) => row.kind === 'move').length
  return { moves, deletes: rows.length - moves }
}

export function summarizeUndo(rows: UndoRow[]): { moved: number; deleted: number; skipped: number; conflicts: number } {
  const countOf = (status: UndoRow['status']) => rows.filter((row) => row.status === status).length
  return { moved: countOf('Moved'), deleted: countOf('Deleted'), skipped: countOf('Skipped'), conflicts: countOf('Conflict') }
}
