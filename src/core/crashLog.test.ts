import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CRASH_LOG_FILE, createCrashLog, mirrorConsole, takeUnfinishedRun } from './crashLog.ts'

let dir: string
const noReport = (message: string) => {
  throw new Error(`unexpected report: ${message}`)
}
const noFailures = (error: unknown) => {
  throw new Error(`unexpected crash log write failure: ${String(error)}`)
}
const clock = () => new Date(2026, 10, 9, 18, 31, 2)
const run = { kind: 'run' as const, label: 'Usporiadať', runId: '20261109-183000', total: 743, logPath: 'D:\\logs\\plex-organizer-20261109-183000-apply.csv' }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'crashlog-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function logText(): string {
  return readFileSync(join(dir, CRASH_LOG_FILE), 'utf8')
}

describe('createCrashLog', () => {
  test('appends each entry on its own line with local time, offset and level', () => {
    const log = createCrashLog(dir, clock, noFailures)
    log.write('ERROR', 'TypeError: boom\n    at x')
    log.write('WARN', 'pozor')
    const lines = logText().trimEnd().split('\n')
    expect(lines[0]).toMatch(/^2026-11-09 18:31:02 [+-]\d{2}:\d{2} ERROR TypeError: boom$/)
    expect(lines[1]).toBe('    at x')
    expect(lines[2]).toMatch(/ WARN pozor$/)
  })

  test('names the file it writes to', () => {
    expect(createCrashLog(dir, clock, noFailures).path()).toBe(join(dir, CRASH_LOG_FILE))
  })

  test('reports a write it cannot do instead of throwing', () => {
    writeFileSync(join(dir, 'blocked'), '')
    const failures: unknown[] = []
    const log = createCrashLog(join(dir, 'blocked'), clock, (error) => failures.push(error))
    log.write('ERROR', 'x')
    expect(failures).toHaveLength(1)
    log.runStarted(run)
    expect(failures).toHaveLength(3)
    log.runFinished('ok')
    expect(failures).toHaveLength(4)
  })

  test('creates the folder when it does not exist yet', () => {
    const nested = join(dir, 'logs')
    createCrashLog(nested, clock, noFailures).write('INFO', 'x')
    expect(existsSync(join(nested, CRASH_LOG_FILE))).toBe(true)
  })

  test('writes to the new folder after setDir', () => {
    const log = createCrashLog(dir, clock, noFailures)
    const other = join(dir, 'other')
    log.setDir(other)
    log.write('INFO', 'tu')
    expect(readFileSync(join(other, CRASH_LOG_FILE), 'utf8')).toContain('INFO tu')
  })

  test('records a finished run and leaves no unfinished marker', () => {
    const log = createCrashLog(dir, clock, noFailures)
    log.runStarted(run)
    log.runFinished('Presunuté: 3.')
    expect(logText()).toContain('INFO Beh začal: Usporiadať, 743 krokov, log D:\\logs\\plex-organizer-20261109-183000-apply.csv')
    expect(logText()).toContain('INFO Beh skončil: Usporiadať. Presunuté: 3.')
    expect(takeUnfinishedRun(dir, noReport)).toBeNull()
  })

  test('names the step an interrupted run reached and keeps it as unfinished', () => {
    const log = createCrashLog(dir, clock, noFailures)
    log.runStarted(run)
    log.runStep(120)
    log.runInterrupted('okno sa zatvorilo')
    expect(logText()).toContain('ERROR Beh prerušený (okno sa zatvorilo): Usporiadať na kroku 120 z 743.')
    expect(takeUnfinishedRun(dir, noReport)).toEqual({ ...run, startedAt: clock().toISOString() })
  })

  test('says nothing on interruption when no run is going on', () => {
    const log = createCrashLog(dir, clock, noFailures)
    log.runInterrupted('okno sa zatvorilo')
    expect(existsSync(join(dir, CRASH_LOG_FILE))).toBe(false)
  })
})

describe('takeUnfinishedRun', () => {
  test('returns a run killed without any signal once, then forgets it', () => {
    createCrashLog(dir, clock, noFailures).runStarted(run)
    expect(takeUnfinishedRun(dir, noReport)?.runId).toBe(run.runId)
    expect(takeUnfinishedRun(dir, noReport)).toBeNull()
  })

  test('reports and drops a marker of another shape', () => {
    writeFileSync(join(dir, 'plexorg-unfinished-run.json'), '{}')
    const reported: string[] = []
    expect(takeUnfinishedRun(dir, (message) => reported.push(message))).toBeNull()
    expect(reported).toHaveLength(1)
    expect(existsSync(join(dir, 'plexorg-unfinished-run.json'))).toBe(false)
  })

  test('reports and drops a marker cut off mid-write', () => {
    writeFileSync(join(dir, 'plexorg-unfinished-run.json'), '{"kind":"ru')
    const reported: string[] = []
    expect(takeUnfinishedRun(dir, (message) => reported.push(message))).toBeNull()
    expect(reported).toHaveLength(1)
  })

  test('reports a marker it cannot read instead of failing the caller', () => {
    mkdirSync(join(dir, 'plexorg-unfinished-run.json'))
    const reported: string[] = []
    expect(takeUnfinishedRun(dir, (message) => reported.push(message))).toBeNull()
    expect(reported).toHaveLength(1)
  })
})

describe('mirrorConsole', () => {
  test('writes console errors and warnings to the log and still prints them', () => {
    const printed: unknown[][] = []
    const target = { error: (...args: unknown[]) => printed.push(args), warn: (...args: unknown[]) => printed.push(args) }
    mirrorConsole(createCrashLog(dir, clock, noFailures), target)
    target.error('Zápis zlyhal:', new Error('disk plný'))
    target.warn('Klient sa odpojil')
    expect(printed).toHaveLength(2)
    expect(logText()).toContain('ERROR Zápis zlyhal: Error: disk plný')
    expect(logText()).toMatch(/WARN Klient sa odpojil\n$/)
  })
})
