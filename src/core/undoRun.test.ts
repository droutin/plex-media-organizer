import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RUN_STOPPED_REASON } from './applyRun.ts'
import type { Checkpoint } from './runControl.ts'
import type { UndoRow } from './undoPlan.ts'
import { fakeCrashLog } from './testing/crashLogFakes.ts'
import { countUndoKinds, describeRunLog, isUndoableLog, summarizeUndo, trackedUndo, undoRows } from './undoRun.ts'

const goOn: Checkpoint = async () => 'continue'
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-undo-run-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function deleteRow(path: string, status: UndoRow['status'] = 'Pending'): UndoRow {
  return { kind: 'delete', path, status, reason: '' }
}

function moveRow(status: UndoRow['status'] = 'Pending'): UndoRow {
  return { kind: 'move', source: '', destination: '', status, reason: '' }
}

function restoreRow(status: UndoRow['status'] = 'Pending'): UndoRow {
  return { kind: 'restore', target: '', backupPath: '', status, reason: '' }
}

describe('describeRunLog', () => {
  test('labels a run log with its timestamp and mode', () => {
    expect(describeRunLog('C:\\logs\\plex-organizer-20260101-120000-apply.csv')).toBe('1. 1. 2026 12:00:00 · Usporiadať')
    expect(describeRunLog('logs/plex-organizer-20260101-120000-assign.csv')).toBe('1. 1. 2026 12:00:00 · Priradiť video')
    expect(describeRunLog('logs/plex-organizer-20260101-120000-audio.csv')).toBe('1. 1. 2026 12:00:00 · Zmeniť zvukové stopy')
  })

  test('falls back to the file name for an unknown name', () => {
    expect(describeRunLog('logs/notes.csv')).toBe('notes.csv')
  })
})

describe('isUndoableLog', () => {
  test('accepts the logs of runs that change files only', () => {
    expect(isUndoableLog('logs/plex-organizer-20260101-000000-apply.csv')).toBe(true)
    expect(isUndoableLog('logs/plex-organizer-20260101-000000-tag.csv')).toBe(true)
    expect(isUndoableLog('logs/plex-organizer-20260101-000000-assign.csv')).toBe(true)
    expect(isUndoableLog('logs/plex-organizer-20260101-000000-preview.csv')).toBe(false)
    expect(isUndoableLog('logs/plex-organizer-20260101-000000-audio.csv')).toBe(false)
  })
})

describe('trackedUndo', () => {
  test('records the undo in the crash log from start through each step to its result', async () => {
    const crashLog = fakeCrashLog()
    const rows = [deleteRow(join(dir, 'missing-a.nfo')), deleteRow(join(dir, 'missing-b.nfo'))]
    const reported: number[] = []
    await trackedUndo('C:\logs\plex-organizer-20260101-120000-apply.csv', rows, crashLog, {
      onRow: (_row, index) => reported.push(index),
      checkpoint: goOn,
    })
    expect(reported).toEqual([0, 1])
    expect(crashLog.events).toEqual(['started undo Vrátiť beh 2', 'step 1', 'step 2', expect.stringMatching(/^finished /)])
  })
})

describe('undoRows', () => {
  test('runs every row and reports each one', async () => {
    const file = join(dir, 'created.jpg')
    await writeFile(file, 'x')
    const reported: number[] = []

    const { rows: results } = await undoRows([deleteRow(file)], {
      onRow: (_row, index) => reported.push(index),
      checkpoint: goOn,
    })

    expect(results.map((result) => result.status)).toEqual(['Deleted'])
    expect(reported).toEqual([0])
    await expect(readFile(file)).rejects.toThrow()
  })

  test('stopping after the first row skips the rest and still reports every row', async () => {
    const first = join(dir, 'a.jpg')
    const second = join(dir, 'b.jpg')
    await writeFile(first, 'x')
    await writeFile(second, 'x')
    const reported: Array<[number, string]> = []
    let stop = false

    const { rows: results } = await undoRows([deleteRow(first), deleteRow(second)], {
      onRow: (row, index) => {
        reported.push([index, row.status])
        stop = true
      },
      checkpoint: async () => (stop ? 'stop' : 'continue'),
    })

    expect(results.map((result) => result.status)).toEqual(['Deleted', 'Skipped'])
    expect(results[1]?.reason).toBe(RUN_STOPPED_REASON)
    expect(reported).toEqual([[0, 'Deleted'], [1, 'Skipped']])
    expect(await readFile(second, 'utf8')).toBe('x')
  })
})

describe('undo counts', () => {
  test('countUndoKinds splits moves from deletes', () => {
    const rows = [moveRow(), deleteRow(''), deleteRow('')]
    expect(countUndoKinds(rows)).toEqual({ moves: 1, deletes: 2, restores: 0 })
    expect(countUndoKinds([])).toEqual({ moves: 0, deletes: 0, restores: 0 })
  })

  test('counts restore rows', () => {
    const rows = [moveRow(), deleteRow(''), restoreRow(), restoreRow()]
    expect(countUndoKinds(rows)).toEqual({ moves: 1, deletes: 1, restores: 2 })
  })

  test('summarizeUndo counts final statuses', () => {
    const rows = [
      moveRow('Moved'), moveRow('Moved'), deleteRow('', 'Deleted'), restoreRow('Restored'),
      moveRow('Skipped'), moveRow('Conflict'), moveRow('Failed'),
    ]
    expect(summarizeUndo(rows)).toEqual({ moved: 2, deleted: 1, restored: 1, skipped: 1, conflicts: 1 })
  })
})
