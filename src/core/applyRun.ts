import { join } from 'node:path'
import { applyPlanRow, removeEmptyFolders } from './applyPlan.ts'
import { metadataOutputsEnabled, type ResolvedConfig } from './config.ts'
import { saveRunLog, type RunJournal } from './csvLog.ts'
import { errorMessage } from './errors.ts'
import type { MetadataWriter } from './metadata/metadataWriter.ts'
import { buildPlan, buildTagPlan, type BuildPlanOptions } from './planBuilder.ts'
import type { Checkpoint } from './runControl.ts'
import type { PlanRow, RunMode, StepActivity } from './types.ts'

/** Reason set on rows a stopped run never processed. */
export const RUN_STOPPED_REASON = 'Nespracované: beh bol ukončený.'

const TAG_NOT_CONFIGURED_MESSAGE =
  'plexorg tag potrebuje enableOnlineLookup, tmdbApiKey a aspoň jedno z writeFileTags/writeNfo/downloadArtwork (plexorg config).'

/** Raised when Tag mode is requested but no metadata output can be written. */
export class TagNotConfiguredError extends Error {
  constructor() {
    super(TAG_NOT_CONFIGURED_MESSAGE)
    this.name = 'TagNotConfiguredError'
  }
}

interface ApplyHooks {
  /** Called before a row is processed; not for rows a stopped run leaves out. */
  onStart: (row: PlanRow, index: number) => void
  /** Belongs to the row of the last `onStart`. */
  onActivity: (activity: StepActivity) => void
  onRow: (row: PlanRow, index: number) => void
  checkpoint: Checkpoint
  /** Gets every finished row before `onRow`, so the run log on disk is never behind the screen. */
  journal: Pick<RunJournal, 'record'>
}

interface ApplyRunFinish {
  config: ResolvedConfig
  writer: MetadataWriter
  rows: PlanRow[]
  runId: string
  timestamp: string
  mode: RunMode
}

export function makeRunId(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

export function backupDirFor(config: ResolvedConfig, runId: string): string {
  return join(config.logsPath, 'backup', runId)
}

export function runLogName(runId: string, mode: RunMode): string {
  return `plex-organizer-${runId}-${mode.toLowerCase()}.csv`
}

export function usesOnlineLookup(config: ResolvedConfig): boolean {
  return config.enableOnlineLookup && config.tmdbApiKey !== ''
}

export function assertTagConfigured(config: ResolvedConfig): void {
  if (!metadataOutputsEnabled(config)) throw new TagNotConfiguredError()
}

export async function loadPlan(
  config: ResolvedConfig,
  mode: RunMode,
  runId: string,
  timestamp: string,
  options: BuildPlanOptions,
  refresh: boolean,
): Promise<PlanRow[]> {
  if (mode === 'Tag') {
    assertTagConfigured(config)
    return buildTagPlan(config, runId, timestamp, { ...options, overwrite: 'own', refresh: false })
  }
  return buildPlan(config, runId, timestamp, mode, { ...options, refresh })
}

/** Applies the rows of each video in order; once the checkpoint says stop, that row and all later ones become Skipped. */
export async function applyRows(videos: PlanRow[][], writer: MetadataWriter, hooks: ApplyHooks): Promise<PlanRow[]> {
  const steps = videos.flatMap((rows) => rows.map((row, position) => ({ row, startsVideo: position === 0 })))
  const results: PlanRow[] = []
  let stopped = false
  let journalFailed = false
  for (const [index, { row, startsVideo }] of steps.entries()) {
    stopped ||= (await hooks.checkpoint({ startsVideo })) === 'stop'
    if (!stopped) hooks.onStart(row, index)
    const result: PlanRow = stopped
      ? { ...row, status: 'Skipped', reason: RUN_STOPPED_REASON }
      : await applyRow(row, writer, hooks.onActivity)
    results.push(result)
    journalFailed = recordRow(hooks.journal, result, journalFailed)
    hooks.onRow(result, index)
  }
  return results
}

/** Only the writer cleanup failed; the run log was saved at `logPath`. */
export class WriterDisposeError extends Error {
  readonly logPath: string

  constructor(error: unknown, logPath: string) {
    super(`Upratanie dočasných súborov zlyhalo: ${errorMessage(error)}`, { cause: error })
    this.name = 'WriterDisposeError'
    this.logPath = logPath
  }
}

/** False when the run did its work and only the temp cleanup failed. */
export function isFatalRunFailure(error: unknown): boolean {
  return !(error instanceof WriterDisposeError)
}

/** Removes empty folders on Apply, saves the run log and always disposes the writer. Returns the log path. */
export async function finishApplyRun(run: ApplyRunFinish): Promise<string> {
  const { config, writer, runId, timestamp, mode } = run
  let logPath: string | null = null
  let saveError: unknown = null
  try {
    const removed =
      mode === 'Apply' && config.removeEmptyFolders
        ? await removeEmptyFolders(config.sourcePath, { runId, timestamp, mode })
        : []
    logPath = await saveRunLog(config.logsPath, runLogName(runId, mode), [...run.rows, ...removed])
  } catch (error) {
    saveError = error
  }

  let disposeError: unknown = null
  let disposeFailed = false
  try {
    await writer.dispose()
  } catch (error) {
    disposeError = error
    disposeFailed = true
  }

  if (logPath === null) {
    if (!disposeFailed) throw saveError
    throw new AggregateError([saveError, disposeError], 'Uloženie logu aj upratanie dočasných súborov zlyhalo.')
  }
  if (disposeFailed) throw new WriterDisposeError(disposeError, logPath)
  return logPath
}

async function applyRow(row: PlanRow, writer: MetadataWriter, onActivity: ApplyHooks['onActivity']): Promise<PlanRow> {
  try {
    return await applyPlanRow(row, writer, onActivity)
  } catch (error) {
    return { ...row, status: 'Failed', reason: errorMessage(error) }
  }
}

// The run goes on without its journal: the complete log is still written at the end. Reported once.
function recordRow(journal: ApplyHooks['journal'], row: PlanRow, alreadyFailed: boolean): boolean {
  try {
    journal.record(row)
    return alreadyFailed
  } catch (error) {
    if (!alreadyFailed) console.error('Priebežný zápis logu behu zlyhal; úplný log sa zapíše na konci.', error)
    return true
  }
}
