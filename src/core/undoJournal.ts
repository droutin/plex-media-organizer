import { closeSync, openSync, writeSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { RUN_STOPPED_REASON } from './applyRun.ts'
import { hasErrorCode, retryWhileBusy } from './paths.ts'
import { KEPT_FILE_REASON, undoStepKey, type UndoRow } from './undoPlan.ts'

// a starting guess, not measured
const READ_POLL_MS = 50
const UNDONE_STATUSES: ReadonlySet<UndoRow['status']> = new Set(['Moved', 'Deleted', 'Restored'])

/** The steps all undos of a run have finished; the next undo leaves them out. Rejects when the file is there and cannot be read. */
export async function readUndoneSteps(logPath: string): Promise<ReadonlySet<string>> {
  try {
    const text = await retryWhileBusy(() => readFile(journalPath(logPath), 'utf8'), READ_POLL_MS)
    return new Set(text.split('\n').filter(Boolean))
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return new Set()
    throw error
  }
}

/** Runs an undo that records its finished steps next to the run log; rejects before anything is undone when they cannot be written. */
export async function withUndoJournal<T>(logPath: string, undo: (record: (row: UndoRow) => void) => Promise<T>): Promise<T> {
  // kept open, so nothing can lock it between two steps
  const file = openSync(journalPath(logPath), 'a')
  try {
    // ends a line that a killed process left unfinished
    writeSync(file, '\n')
    return await undo((row) => {
      // Synchronous, so the line is on disk before the next step starts and survives the process being killed.
      if (isUndone(row)) writeSync(file, `${undoStepKey(row)}\n`)
    })
  } finally {
    closeSync(file)
  }
}

/** Whether a row needs no other undo: it is put back, or the file the run created is gone already. */
function isUndone({ status, reason }: UndoRow): boolean {
  return UNDONE_STATUSES.has(status) || (status === 'Skipped' && reason !== RUN_STOPPED_REASON && reason !== KEPT_FILE_REASON)
}

function journalPath(logPath: string): string {
  return logPath.replace(/\.csv$/i, '.undone')
}
