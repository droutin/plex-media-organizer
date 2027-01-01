import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { RUN_STOPPED_REASON } from './applyRun.ts'
import { listRunLogs, readRunLog } from './csvLog.ts'
import { logMode } from './logMode.ts'
import { hasErrorCode, retryWhileBusy } from './paths.ts'
import { runRecordSchema, type RunInfo, type RunRecord, type RunStart, type UndoInfo } from './runRecord.ts'
import type { PlanAction, PlanRow, PlanStatus, RunMode } from './types.ts'
import { readUndoneSteps } from './undoJournal.ts'
import { buildUndoPlan, countRetainedTagWrites, isKeptFile } from './undoPlan.ts'
import { isRunLog } from './undoRun.ts'

/** A run as the process list shows it; `legacy` is read from the log of a run that has no record. */
export type ProcessRun =
  | Exclude<RunInfo, { kind: 'running' }>
  | (RunStart & { kind: 'interrupted' })
  | { kind: 'legacy'; endedAt: string; isStopped: boolean; failedSteps: number }

export type ProcessUndo = UndoInfo | { kind: 'interrupted'; startedAt: string }

/** One run of the logs folder; `undoBlock` says why it cannot be undone. */
export interface ProcessEntry {
  logPath: string
  mode: RunMode
  run: ProcessRun
  undo: ProcessUndo | null
  undoBlock: 'undone' | 'tagsOnly' | 'audio' | 'nothing' | 'unreadable' | null
}

export interface ProcessDetail {
  /** Finished steps per action. */
  written: Partial<Record<PlanAction, number>>
  problems: Array<{ file: string; action: PlanAction; reason: string }>
}

/** The logs the program writes to or undoes right now. */
export interface ActiveLogs {
  writing: string | null
  undoing: string | null
}

// a starting guess, not measured
const RENAME_POLL_MS = 50
const WRITTEN_STATUSES: ReadonlySet<PlanStatus> = new Set<PlanStatus>(['Moved', 'Written', 'Removed'])
// a saved plan that never ran holds none of these
const EXECUTED_STATUSES: ReadonlySet<PlanStatus> = new Set<PlanStatus>([...WRITTEN_STATUSES, 'Failed', 'Restored'])
const PROBLEM_STATUSES: ReadonlySet<PlanStatus> = new Set<PlanStatus>(['Failed', 'Conflict'])

/** Writes the record of a run; a failure is only logged, as the record is information for the page. */
export async function writeRunRecord(logPath: string, record: RunRecord): Promise<void> {
  const path = recordPath(logPath)
  try {
    await writeFile(`${path}.tmp`, JSON.stringify(record), 'utf8')
    // the page may be reading the record, and Windows then refuses to replace it
    await retryWhileBusy(() => rename(`${path}.tmp`, path), RENAME_POLL_MS)
  } catch (error) {
    console.error(`Záznam behu sa nepodarilo zapísať: ${path}`, error)
  }
}

/** Sets the undo part of a run's record and keeps what it says about the run. */
export async function writeUndoInfo(logPath: string, undo: UndoInfo): Promise<void> {
  const record = await readRunRecord(logPath)
  await writeRunRecord(logPath, { run: record?.run ?? null, undo })
}

/** What is on record about the last undo of a run. */
export async function readUndoInfo(logPath: string): Promise<UndoInfo | null> {
  return (await readRunRecord(logPath))?.undo ?? null
}

/** The runs of the logs folder from the newest, without the one being written. */
export async function listProcesses(logsPath: string, active: () => ActiveLogs): Promise<ProcessEntry[]> {
  const entries: ProcessEntry[] = []
  for (const logPath of (await listRunLogs(logsPath)).filter(isRunLog)) {
    try {
      const entry = await processEntry(logPath, active)
      if (entry !== null) entries.push(entry)
    } catch (error) {
      console.warn(`Log behu sa nedá prečítať: ${logPath}`, error)
    }
  }
  return entries.sort((a, b) => timeOf(b.run).localeCompare(timeOf(a.run)))
}

export async function processDetail(logPath: string): Promise<ProcessDetail> {
  const written: ProcessDetail['written'] = {}
  const problems: ProcessDetail['problems'] = []
  for (const row of await readRunLog(logPath)) {
    if (WRITTEN_STATUSES.has(row.status)) written[row.action] = (written[row.action] ?? 0) + 1
    if (PROBLEM_STATUSES.has(row.status)) {
      problems.push({ file: row.destination || row.source, action: row.action, reason: row.reason })
    }
  }
  return { written, problems }
}

/** Null for the log being written and for a saved plan that never ran. */
async function processEntry(logPath: string, active: () => ActiveLogs): Promise<ProcessEntry | null> {
  // asked on both sides of the read, so a run that starts or ends meanwhile is not taken for a cut short one
  const before = active()
  const record = await readRunRecord(logPath)
  const after = active()
  if (before.writing === logPath || after.writing === logPath) return null
  const rows = await readRunLog(logPath)
  const run = record?.run ? settledRun(record.run) : await legacyRun(logPath, rows)
  if (run === null) return null
  const isUndoing = before.undoing === logPath || after.undoing === logPath
  const undo = record?.undo ? settledUndo(record.undo, isUndoing) : null
  return { logPath, mode: logMode(logPath), run, undo, undoBlock: await undoBlockOf(logPath, rows) }
}

function settledRun(run: RunInfo): ProcessRun {
  return run.kind === 'running' ? { ...run, kind: 'interrupted' } : run
}

async function legacyRun(logPath: string, rows: PlanRow[]): Promise<ProcessRun | null> {
  const isStopped = rows.some((row) => row.reason === RUN_STOPPED_REASON)
  if (!isStopped && !rows.some((row) => EXECUTED_STATUSES.has(row.status))) return null
  const failedSteps = rows.filter((row) => row.status === 'Failed').length
  return { kind: 'legacy', endedAt: (await stat(logPath)).mtime.toISOString(), isStopped, failedSteps }
}

function settledUndo(undo: UndoInfo, isUndoing: boolean): ProcessUndo {
  return undo.kind === 'running' && !isUndoing ? { kind: 'interrupted', startedAt: undo.startedAt } : undo
}

async function undoBlockOf(logPath: string, rows: PlanRow[]): Promise<ProcessEntry['undoBlock']> {
  if (logMode(logPath) === 'Audio') return 'audio'
  let undoneSteps: ReadonlySet<string>
  try {
    undoneSteps = await readUndoneSteps(logPath)
  } catch (error) {
    console.warn(`Hotové kroky vrátenia sa nedajú prečítať: ${logPath}`, error)
    return 'unreadable'
  }
  for (const step of buildUndoPlan(rows, undoneSteps)) {
    if (!(await isKeptFile(step))) return null
  }
  if (undoneSteps.size > 0) return 'undone'
  return countRetainedTagWrites(rows) > 0 ? 'tagsOnly' : 'nothing'
}

function timeOf(run: ProcessRun): string {
  return run.kind === 'legacy' ? run.endedAt : run.startedAt
}

async function readRunRecord(logPath: string): Promise<RunRecord | null> {
  const path = recordPath(logPath)
  try {
    return runRecordSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) console.warn(`Záznam behu sa nedá prečítať: ${path}`, error)
    return null
  }
}

function recordPath(logPath: string): string {
  return logPath.replace(/\.csv$/i, '.json')
}
