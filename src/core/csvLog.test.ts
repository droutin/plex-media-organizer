import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listRunLogs, parseCsvLog, readRunLog, saveRunLog, startRunLog, writeCsvLog } from './csvLog.ts'
import { matrixFields } from './testing/metadataFakes.ts'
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

  test('never writes the episode of a TV row', () => {
    const csv = writeCsvLog([{ ...sampleRow, mediaType: 'TV', episode: { show: 'Zvláštny Seriál (2001)', season: 4, episode: 7, episodeEnd: null } }])
    expect(csv).not.toContain('Zvláštny Seriál')
    expect(parseCsvLog(csv)[0]?.episode).toBeUndefined()
  })

  test('parses an empty log (header only) to an empty array', () => {
    expect(parseCsvLog(writeCsvLog([]))).toEqual([])
  })

  test('prevents CSV formula injection by prefixing = with apostrophe', () => {
    const rowWithEq: PlanRow = { ...sampleRow, source: '=SUM(1+1).mkv' }
    const csv = writeCsvLog([rowWithEq])
    expect(csv).toContain("'=SUM(1+1)")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.source).toBe('=SUM(1+1).mkv')
  })

  test('prevents CSV formula injection by prefixing + with apostrophe', () => {
    const rowWithPlus: PlanRow = { ...sampleRow, destination: '+1+1' }
    const csv = writeCsvLog([rowWithPlus])
    expect(csv).toContain("'+1+1")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.destination).toBe('+1+1')
  })

  test('prevents CSV formula injection by prefixing - with apostrophe', () => {
    const rowWithMinus: PlanRow = { ...sampleRow, reason: '-2+5' }
    const csv = writeCsvLog([rowWithMinus])
    expect(csv).toContain("'-2+5")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.reason).toBe('-2+5')
  })

  test('does not modify values starting with apostrophe not followed by formula chars', () => {
    const rowWithApos: PlanRow = { ...sampleRow, source: "'twas a good movie.mkv" }
    const csv = writeCsvLog([rowWithApos])
    expect(csv).toContain("'twas")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.source).toBe("'twas a good movie.mkv")
  })

  test('prevents @-based formula injection', () => {
    const rowWithAt: PlanRow = { ...sampleRow, reason: '@SUM(A1:A10)' }
    const csv = writeCsvLog([rowWithAt])
    expect(csv).toContain("'@SUM")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.reason).toBe('@SUM(A1:A10)')
  })

  test('handles formula injection trigger char combined with comma in field', () => {
    const rowWithTriggerAndComma: PlanRow = { ...sampleRow, source: '=Document, Jan 2026.mkv' }
    const csv = writeCsvLog([rowWithTriggerAndComma])
    // Should have both the formula injection prefix and CSV quoting
    expect(csv).toContain("\"'=Document, Jan 2026.mkv\"")
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow!.source).toBe('=Document, Jan 2026.mkv')
  })

  test('round-trips metadata actions, the Written status and the Tag mode', () => {
    const rows: PlanRow[] = [
      {
        runId: 'r1', timestamp: 't1', mode: 'Tag', action: 'WriteTags', mediaType: 'Movie',
        source: 'C:\\a.mkv', destination: 'C:\\a.mkv', status: 'Written', confidence: 'High',
        reason: 'Explorer tagy nevidí (prečítané: "x, y").',
      },
    ]
    expect(parseCsvLog(writeCsvLog(rows))).toEqual(rows)
  })
})

describe('Backup column', () => {
  test('round-trips a backup path', () => {
    const row: PlanRow = { ...sampleRow, action: 'WriteNfo', status: 'Written', backupPath: 'L:\\logs\\backup\\r1\\D\\TV\\tvshow.nfo' }
    expect(parseCsvLog(writeCsvLog([row]))).toEqual([row])
  })

  test('parses a log written before the Backup column', () => {
    const oldLog =
      'RunId,Timestamp,Mode,Action,MediaType,Source,Destination,Status,Confidence,Reason\r\nr1,t1,Apply,Move,Movie,a,b,Moved,High,ok\r\n'
    const [row] = parseCsvLog(oldLog)
    expect(row?.backupPath).toBeUndefined()
    expect(row?.status).toBe('Moved')
  })
})

describe('writeCsvLog and display-only payload fields', () => {
  test('serializes a row with a payload or an owner exactly like the same row without one', () => {
    const tags: PlanRow = {
      ...sampleRow,
      action: 'WriteTags',
      payload: { kind: 'matroskaTags', segmentTitle: 'T', tagsXml: '<Tags/>', coverUrl: null, fields: matrixFields() },
    }
    const artwork: PlanRow = {
      ...sampleRow,
      action: 'SaveArtwork',
      payload: { kind: 'artwork', url: 'https://x/o.jpg', previewUrl: 'https://x/w342.jpg', hidden: false, overwrite: false },
    }
    const sidecar: PlanRow = { ...sampleRow, action: 'MoveSidecar', videoSources: ['C:\\Inbox\\Movie.mkv'] }
    const bare = [tags, artwork, sidecar].map(({ payload: _payload, videoSources: _videoSources, ...rest }): PlanRow => rest)
    expect(writeCsvLog([tags, artwork, sidecar])).toBe(writeCsvLog(bare))
  })
})

describe('saveRunLog / readRunLog / listRunLogs', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-csvlog-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('keeps every row a journal recorded readable while the run is still going', async () => {
    const journal = await startRunLog(join(dir, 'logs'), 'plex-organizer-20260101-120000-apply.csv')
    journal.record(sampleRow)
    journal.record({ ...sampleRow, source: 'C:\\Inbox\\b.mkv' })
    const rows = await readRunLog(journal.path)
    expect(rows).toEqual([sampleRow, { ...sampleRow, source: 'C:\\Inbox\\b.mkv' }])
  })

  test('lists a journal among the run logs before the run finishes', async () => {
    const journal = await startRunLog(dir, 'plex-organizer-20260101-120000-apply.csv')
    expect(await listRunLogs(dir)).toEqual([journal.path])
  })

  test('never starts a run log over the log of another run', async () => {
    const name = 'plex-organizer-20260101-120000-audio.csv'
    const path = await saveRunLog(dir, name, [sampleRow], 'w')

    await expect(startRunLog(dir, name)).rejects.toMatchObject({ code: 'EEXIST' })

    expect(await readRunLog(path)).toEqual([sampleRow])
  })

  test('writes a log file under logsPath and reads it back', async () => {
    const fullPath = await saveRunLog(dir, 'plex-organizer-20260101-120000-apply.csv', [sampleRow], 'w')
    expect(fullPath).toBe(join(dir, 'plex-organizer-20260101-120000-apply.csv'))
    const rows = await readRunLog(fullPath)
    expect(rows).toEqual([sampleRow])
  })

  test('lists log files newest first', async () => {
    await saveRunLog(dir, 'plex-organizer-20260101-120000-preview.csv', [sampleRow], 'w')
    await saveRunLog(dir, 'plex-organizer-20260202-090000-apply.csv', [sampleRow], 'w')
    const logs = await listRunLogs(dir)
    expect(logs[0]).toContain('20260202-090000')
    expect(logs[1]).toContain('20260101-120000')
  })
})
