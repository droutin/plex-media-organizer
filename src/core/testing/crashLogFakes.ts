import type { CrashLog } from '../crashLog.ts'

/** A crash log that keeps what it was told in `events`, one readable line per call. */
export function fakeCrashLog(): CrashLog & { events: string[] } {
  const events: string[] = []
  return {
    events,
    setDir: (dir) => events.push(`dir ${dir}`),
    write: (level, text) => events.push(`${level} ${text}`),
    runStarted: (run) => events.push(`started ${run.label} ${run.total}`),
    runStep: (done) => events.push(`step ${done}`),
    runFinished: (summary) => events.push(`finished ${summary}`),
    runInterrupted: (reason) => events.push(`interrupted ${reason}`),
  }
}
