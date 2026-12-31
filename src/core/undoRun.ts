import type { CrashLog } from './crashLog.ts'
import { MODE_LABELS } from './modeLabels.ts'
import { statusCountsText } from './planSummary.ts'
import type { UndoInfo, UndoProblem, UndoSummary } from './runRecord.ts'
import type { PlanRow, RunMode } from './types.ts'
import { undoRowPath } from './undoRowPath.ts'
import { RUN_STOPPED_REASON } from './applyRun.ts'
import type { Checkpoint } from './runControl.ts'
import { applyUndoRow, type UndoRow } from './undoPlan.ts'

interface UndoHooks {
  onRow: (row: UndoRow, index: number, isLeftOut: boolean) => void
  checkpoint: Checkpoint
}

/** `stopped` is true only when the stop left rows out. */
export interface UndoResult {
  rows: UndoRow[]
  stopped: boolean
}

export function isUndoableLog(path: string): boolean {
  return ['-apply.csv', '-tag.csv', '-assign.csv'].some((ending) => path.includes(ending))
}

/** The log of a run of any mode; one that {@link isUndoableLog} refuses is only shown. */
export function isRunLog(path: string): boolean {
  return isUndoableLog(path) || path.includes('-audio.csv')
}

/** Undoes rows in order; once the checkpoint says stop, that row and all later ones become Skipped. */
export async function undoRows(rows: UndoRow[], hooks: UndoHooks): Promise<UndoResult> {
  const results: UndoRow[] = []
  let stopped = false
  for (const [index, row] of rows.entries()) {
    // each undo row stands alone, so the run may stop before any of them
    stopped ||= (await hooks.checkpoint({ startsVideo: true })) === 'stop'
    const result: UndoRow = stopped
      ? { ...row, status: 'Skipped', reason: RUN_STOPPED_REASON }
      : await applyUndoRow(row)
    results.push(result)
    hooks.onRow(result, index, stopped)
  }
  return { rows: results, stopped }
}

/**
 * Undoes rows like `undoRows` and follows the run in the crash log, so an undo cut short is reported at
 * the next start. A throw leaves the run open in the log; the caller records the failure.
 */
export async function trackedUndo(logPath: string, rows: UndoRow[], crashLog: CrashLog, hooks: UndoHooks): Promise<UndoResult> {
  crashLog.runStarted({ kind: 'undo', label: 'Vrátiť beh', runId: describeRunLog(logPath), total: rows.length, logPath })
  const result = await undoRows(rows, {
    onRow: (row, index, isLeftOut) => {
      // first, so a finished step is on record even when the crash log fails
      hooks.onRow(row, index, isLeftOut)
      crashLog.runStep(index + 1)
    },
    checkpoint: hooks.checkpoint,
  })
  crashLog.runFinished(statusCountsText(result.rows))
  return result
}

/** Short label for a run log: its timestamp and mode, or the file name when it does not follow the naming scheme. */
export function describeRunLog(path: string): string {
  const fileName = path.split(/[\\/]/).pop() ?? path
  const match =
    /^plex-organizer-(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})-(?<time>\d{6})-(?<mode>apply|tag|assign|audio)\.csv$/i.exec(fileName)
  const parts = match?.groups
  if (!parts) return fileName
  const time = parts.time!.replace(/(\d{2})(\d{2})(\d{2})/, '$1:$2:$3')
  return `${Number(parts.day)}. ${Number(parts.month)}. ${parts.year} ${time} · ${MODE_LABELS[logMode(fileName)]}`
}

export function countUndoKinds(rows: UndoRow[]): { moves: number; deletes: number; restores: number } {
  const countOf = (kind: UndoRow['kind']) => rows.filter((row) => row.kind === kind).length
  return { moves: countOf('move'), deletes: countOf('delete'), restores: countOf('restore') }
}

/** Read from the mode word a run log name ends with. */
export function logMode(logPath: string): RunMode {
  const path = logPath.toLowerCase()
  if (path.endsWith('-tag.csv')) return 'Tag'
  if (path.endsWith('-audio.csv')) return 'Audio'
  return path.endsWith('-assign.csv') ? 'Assign' : 'Apply'
}

/** How many videos and subtitles the undo `rows` of this log move back. */
export function countMovedBack(logRows: PlanRow[], rows: UndoRow[]): { videos: number; subtitles: number } {
  const movedBack = new Set(rows.filter((row) => row.kind === 'move').map((row) => row.source))
  const moved = logRows.filter((row) => row.status === 'Moved' && movedBack.has(row.destination))
  return {
    videos: moved.filter((row) => row.action === 'Move' || row.action === 'MoveUnmatched').length,
    subtitles: moved.filter((row) => row.action === 'MoveSidecar').length,
  }
}

/** The rows an undo could not put back, each with the file it is about. */
export function undoProblems(rows: UndoRow[]): UndoProblem[] {
  return rows
    .filter((row) => row.status === 'Failed' || row.status === 'Conflict')
    .map((row) => ({ path: undoRowPath(row), reason: row.reason }))
}

export function summarizeUndo(rows: UndoRow[]): UndoSummary {
  const countOf = (status: UndoRow['status']) => rows.filter((row) => row.status === status).length
  return {
    moved: countOf('Moved'),
    deleted: countOf('Deleted'),
    restored: countOf('Restored'),
    skipped: countOf('Skipped'),
    conflicts: countOf('Conflict'),
  }
}

/** `summary` with what the undo before it put back; what is left out or in conflict was tried again. */
export function totalUndo(before: UndoInfo | null, summary: UndoSummary): UndoSummary {
  if (before?.kind !== 'done') return summary
  const { moved, deleted, restored } = before.summary
  return { ...summary, moved: moved + summary.moved, deleted: deleted + summary.deleted, restored: restored + summary.restored }
}
