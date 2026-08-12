import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyUndoRow, buildUndoPlan, checkUndoRow } from './undoPlan.ts'
import type { PlanRow } from './types.ts'

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv', status: 'Moved',
    confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('buildUndoPlan', () => {
  test('reverses source/destination and skips non-Moved rows', () => {
    const rows = [
      row({ source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv' }),
      row({ status: 'Failed' }),
      row({ source: 'C:\\Inbox\\a.srt', destination: 'C:\\Library\\a.srt', action: 'MoveSidecar' }),
    ]
    const undoRows = buildUndoPlan(rows)
    expect(undoRows).toHaveLength(2)
    expect(undoRows[0]).toEqual({ source: 'C:\\Library\\a.srt', destination: 'C:\\Inbox\\a.srt', status: 'Pending', reason: '' })
    expect(undoRows[1]).toEqual({ source: 'C:\\Library\\a.mkv', destination: 'C:\\Inbox\\a.mkv', status: 'Pending', reason: '' })
  })

  test('excludes rows whose action is not reversible', () => {
    const rows = [row({ action: 'RemoveDirectory', status: 'Removed' })]
    expect(buildUndoPlan(rows)).toHaveLength(0)
  })
})

describe('checkUndoRow / applyUndoRow', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-undo-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('marks Skipped when the current file no longer exists', async () => {
    const result = await checkUndoRow({
      source: join(dir, 'missing.mkv'), destination: join(dir, 'orig.mkv'), status: 'Pending', reason: '',
    })
    expect(result.status).toBe('Skipped')
  })

  test('marks Conflict when the original path already exists', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'orig.mkv')
    await writeFile(current, 'x')
    await writeFile(original, 'y')
    const result = await checkUndoRow({ source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Conflict')
  })

  test('applyUndoRow moves the file back and marks Moved', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'nested', 'orig.mkv')
    await writeFile(current, 'x')
    const result = await applyUndoRow({ source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Moved')
    // Verify file was moved by checking it exists
    expect(await access(original).then(() => true).catch(() => false)).toBe(true)
  })
})
