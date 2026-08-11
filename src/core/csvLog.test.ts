import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listRunLogs, parseCsvLog, readRunLog, saveRunLog, writeCsvLog } from './csvLog.ts'
import type { PlanRow } from './types.ts'

const sampleRow: PlanRow = {
  runId: '20260101-120000',
  timestamp: '2026-01-01T12:00:00',
  mode: 'Apply',
  action: 'Move',
  mediaType: 'Movie',
  source: 'C:\\Inbox\\Movie, Part "One".mkv',
  destination: 'C:\\Library\\Movies\\Movie (2020)\\Movie (2020).mkv',
  status: 'Moved',
  confidence: 'High',
  reason: '',
}

describe('writeCsvLog / parseCsvLog round trip', () => {
  test('quotes fields containing commas and quotes, and round-trips them', () => {
    const csv = writeCsvLog([sampleRow])
    expect(csv).toContain('"C:\\Inbox\\Movie, Part ""One"".mkv"')
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow).toEqual(sampleRow)
  })

  test('parses an empty log (header only) to an empty array', () => {
    expect(parseCsvLog(writeCsvLog([]))).toEqual([])
  })
})

describe('saveRunLog / readRunLog / listRunLogs', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-csvlog-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('writes a log file under logsPath and reads it back', async () => {
    const fullPath = await saveRunLog(dir, 'plex-organizer-20260101-120000-apply.csv', [sampleRow])
    expect(fullPath).toBe(join(dir, 'plex-organizer-20260101-120000-apply.csv'))
    const rows = await readRunLog(fullPath)
    expect(rows).toEqual([sampleRow])
  })

  test('lists log files newest first', async () => {
    await saveRunLog(dir, 'plex-organizer-20260101-120000-preview.csv', [sampleRow])
    await saveRunLog(dir, 'plex-organizer-20260202-090000-apply.csv', [sampleRow])
    const logs = await listRunLogs(dir)
    expect(logs[0]).toContain('20260202-090000')
    expect(logs[1]).toContain('20260101-120000')
  })
})
