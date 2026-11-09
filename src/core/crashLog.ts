import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatWithOptions } from 'node:util'
import { z } from 'zod'

export const CRASH_LOG_FILE = 'plexorg-errors.log'
const UNFINISHED_RUN_FILE = 'plexorg-unfinished-run.json'

export type CrashLogLevel = 'ERROR' | 'WARN' | 'INFO'

/**
 * A run the crash log follows. `kind: 'undo'` is a Vrátiť beh run: its `logPath` is the log it undoes,
 * which does not show what the undo itself already did.
 */
export const crashLogRunSchema = z.object({
  kind: z.enum(['run', 'undo']),
  label: z.string(),
  runId: z.string(),
  total: z.number(),
  logPath: z.string(),
})
export type CrashLogRun = z.infer<typeof crashLogRunSchema>

/** A run that started and never reached its end, read back from its marker file. */
export const unfinishedRunSchema = crashLogRunSchema.extend({ startedAt: z.string() })
export type UnfinishedRun = z.infer<typeof unfinishedRunSchema>

/**
 * Appends errors and run milestones to `plexorg-errors.log`, synchronously, so an entry survives the
 * window closing a moment later. A run leaves a marker file until it finishes; one still there at the
 * next start is a run that never finished. A write that fails goes to `reportWriteFailure` and never
 * throws: the log must not stop the run it describes.
 */
export interface CrashLog {
  /** The errors log file entries go to now. */
  path(): string
  setDir(dir: string): void
  write(level: CrashLogLevel, text: string): void
  runStarted(run: CrashLogRun): void
  runStep(done: number): void
  runFinished(summary: string): void
  runInterrupted(reason: string): void
}

export function createCrashLog(
  initialDir: string,
  now: () => Date,
  reportWriteFailure: (error: unknown) => void,
): CrashLog {
  let dir = initialDir
  let current: { run: CrashLogRun; done: number } | null = null

  function attempt(action: () => void): void {
    try {
      action()
    } catch (error) {
      reportWriteFailure(error)
    }
  }

  function write(level: CrashLogLevel, text: string): void {
    attempt(() => {
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, CRASH_LOG_FILE), `${formatLocalTime(now())} ${level} ${text}\n`, 'utf8')
    })
  }

  return {
    path: () => join(dir, CRASH_LOG_FILE),
    setDir(next) {
      dir = next
    },
    write,
    runStarted(run) {
      current = { run, done: 0 }
      const marker: UnfinishedRun = { ...run, startedAt: now().toISOString() }
      attempt(() => {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, UNFINISHED_RUN_FILE), JSON.stringify(marker), 'utf8')
      })
      write('INFO', `Beh začal: ${run.label}, ${run.total} krokov, log ${run.logPath}`)
    },
    runStep(done) {
      if (current) current.done = done
    },
    runFinished(summary) {
      if (current === null) return
      write('INFO', `Beh skončil: ${current.run.label}. ${summary}`)
      attempt(() => rmSync(join(dir, UNFINISHED_RUN_FILE), { force: true }))
      current = null
    },
    runInterrupted(reason) {
      if (current === null) return
      const { run, done } = current
      write('ERROR', `Beh prerušený (${reason}): ${run.label} na kroku ${done} z ${run.total}. Log behu: ${run.logPath}`)
    },
  }
}

/** Reads the marker of a run that never finished and removes it, so the next start does not report it again. */
export function takeUnfinishedRun(dir: string): UnfinishedRun | null {
  const path = join(dir, UNFINISHED_RUN_FILE)
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
  rmSync(path, { force: true })
  // A marker cut off by a hard kill, or one from another version, says nothing reliable;
  // the errors log still has the run's start.
  const parsed = unfinishedRunSchema.safeParse(parseJson(text))
  return parsed.success ? parsed.data : null
}

/** Keeps `target` printing as before and also appends every error and warning to the crash log. */
export function mirrorConsole(log: CrashLog, target: Pick<Console, 'error' | 'warn'>): void {
  const print = { error: target.error.bind(target), warn: target.warn.bind(target) }
  target.error = (...args: unknown[]) => {
    print.error(...args)
    log.write('ERROR', formatWithOptions({ colors: false }, ...args))
  }
  target.warn = (...args: unknown[]) => {
    print.warn(...args)
    log.write('WARN', formatWithOptions({ colors: false }, ...args))
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function formatLocalTime(date: Date): string {
  const pad = (value: number) => String(Math.abs(value)).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ` +
    `${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`
  )
}
