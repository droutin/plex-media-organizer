import { join } from 'node:path'
import type { CrashLog } from '../crashLog.ts'

/**
 * A crash log that keeps what it was told in `events`, one readable line per call. `dir` is where
 * `path()` points; tests that read the unfinished-run marker pass a real temp folder.
 */
export function fakeCrashLog(dir = 'C:\\nowhere'): CrashLog & { events: string[] } {
  const events: string[] = []
  return {
    events,
    path: () => join(dir, 'plexorg-errors.log'),
    setDir: (dir) => events.push(`dir ${dir}`),
    write: (level, text) => events.push(`${level} ${text}`),
    runStarted: (run) => events.push(`started ${run.kind} ${run.label} ${run.total}`),
    runStep: (done) => events.push(`step ${done}`),
    runFinished: (summary) => events.push(`finished ${summary}`),
    runInterrupted: (reason) => events.push(`interrupted ${reason}`),
  }
}
