import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  applyRows,
  finishApplyRun,
  loadPlan,
  makeRunId,
  runLogName,
  TagNotConfiguredError,
  WriterDisposeError,
} from '../core/applyRun.ts'
import { loadConfig, type ResolvedConfig } from '../core/config.ts'
import { loadConfigDraft, saveConfigDraft } from '../core/configDraft.ts'
import type { ConfigDraft } from '../core/configFields.ts'
import { errorMessages } from '../core/errors.ts'
import { takeUnfinishedRun, type CrashLog, type UnfinishedRun } from '../core/crashLog.ts'
import { listRunLogs, readRunLog, saveRunLog, startRunLog } from '../core/csvLog.ts'
import { MODE_LABELS } from '../core/modeLabels.ts'
import type { MetadataWriter } from '../core/metadata/metadataWriter.ts'
import { buildPlanItemDetail, type PlanItemDetail } from '../core/planDetail.ts'
import type { BuildPlanOptions } from '../core/planBuilder.ts'
import { buildPlanItems } from '../core/planItems.ts'
import { skipExcludedSources, statusCountsText, summarizeStatuses } from '../core/planSummary.ts'
import type { PlanRow, RunMode } from '../core/types.ts'
import { buildUndoPlan, countRetainedTagWrites, type UndoRow } from '../core/undoPlan.ts'
import { countUndoKinds, describeRunLog, isUndoableLog, summarizeUndo, undoRows } from '../core/undoRun.ts'
import {
  toPlanRowView,
  type ApplyEvent,
  type ConfigState,
  type ErrorCode,
  type PlanEvent,
  type RunLogEntry,
  type Status,
  type UndoEvent,
  type UndoPreview,
} from './protocol.ts'

export interface GuiSessionOptions {
  configPath: string
  planOptions: Omit<BuildPlanOptions, 'onProgress'>
  createWriter: (config: ResolvedConfig) => MetadataWriter
  /** Follows apply and undo runs so a run cut short is on record even after the window closes. */
  crashLog: CrashLog
}

/** A request the session cannot serve; `code` is what the client sees. */
export class SessionError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'SessionError'
    this.code = code
  }
}

type ReviewingState = {
  kind: 'reviewing'
  mode: RunMode
  runId: string
  timestamp: string
  rows: PlanRow[]
  config: ResolvedConfig
}
type ClosingState = { kind: 'closing'; plan: ReviewingState }
type ApplyingState = { kind: 'applying'; stopRequested: boolean }
type UndoingState = { kind: 'undoing'; stopRequested: boolean }

type SessionState =
  | { kind: 'idle' }
  | { kind: 'planning'; mode: RunMode }
  | ReviewingState
  | ClosingState
  | ApplyingState
  | { kind: 'undoReview'; logPath: string; rows: UndoRow[] }
  | UndoingState
  | { kind: 'done' }

type StateKind = SessionState['kind']

// An undo preview holds no files or writer, so the user may walk away from it to any other flow.
// A plan under review is left through closePlan, which saves its log first.
const LEAVABLE_STATES: readonly StateKind[] = ['idle', 'done', 'undoReview']

/** Holds one organizer run at a time and drives it through plan, review, apply and undo. */
export class GuiSession {
  private state: SessionState = { kind: 'idle' }
  private idleWaiters: Array<() => void> = []
  // Read when the session starts, before any run of its own can leave a marker.
  private readonly startupUnfinishedRun: UnfinishedRun | null

  constructor(private readonly options: GuiSessionOptions) {
    this.startupUnfinishedRun = takeUnfinishedRun(dirname(options.crashLog.path()), (message, error) =>
      console.warn(message, error),
    )
  }

  get stateKind(): StateKind {
    return this.state.kind
  }

  status(): Status {
    return { errorsLogPath: this.options.crashLog.path(), unfinishedRun: this.startupUnfinishedRun }
  }

  configState(): ConfigState {
    return { exists: configFileExists(this.options.configPath), draft: loadConfigDraft(this.options.configPath) }
  }

  async saveConfig(draft: ConfigDraft): Promise<void> {
    if (this.state.kind === 'reviewing') await this.closePlan()
    this.requireOneOf(LEAVABLE_STATES)
    await saveConfigDraft(this.options.configPath, draft)
    // A changed logs folder is where the next run's marker goes, so the next start looks there.
    // A draft that does not load yet keeps the old folder; the plan reports what is wrong with it.
    try {
      this.options.crashLog.setDir((await loadConfig(this.options.configPath)).logsPath)
    } catch (error) {
      console.warn('Uložený config sa zatiaľ nedá načítať; log chýb ostáva v doterajšom priečinku.', error)
    }
  }

  async buildPlan(mode: RunMode, emit: (event: PlanEvent) => void): Promise<void> {
    if (this.state.kind === 'reviewing') await this.closePlan()
    this.requireOneOf(LEAVABLE_STATES)
    if (!configFileExists(this.options.configPath)) throw configMissing()
    this.setState({ kind: 'planning', mode })
    const send = guarded(emit)

    let reviewing: ReviewingState
    try {
      const config = await loadConfig(this.options.configPath)
      const runId = makeRunId(new Date())
      const timestamp = new Date().toISOString()
      const rows = await loadPlan(config, mode, runId, timestamp, {
        ...this.options.planOptions,
        onProgress: ({ done, total }) => send({ type: 'progress', done, total }),
      })
      reviewing = { kind: 'reviewing', mode, runId, timestamp, rows, config }
    } catch (error) {
      this.setState({ kind: 'idle' })
      if (error instanceof TagNotConfiguredError) {
        throw new SessionError('tag-not-configured', error.message, { cause: error })
      }
      console.error(error)
      send({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
      return
    }

    this.setState(reviewing)
    const { config } = reviewing
    const libraryRoots = [config.moviesPath, config.tvShowsPath, config.unmatchedPath]
    send({ type: 'plan', mode, items: buildPlanItems(reviewing.rows, libraryRoots) })
  }

  async closePlan(): Promise<'saved' | 'nothing-to-save'> {
    const plan = this.state
    // A second close while the first is still saving must not report success before that save is known.
    if (plan.kind === 'closing') throw this.rejection()
    if (plan.kind !== 'reviewing') return 'nothing-to-save'
    const closing: ClosingState = { kind: 'closing', plan }
    this.setState(closing)
    try {
      await saveRunLog(plan.config.logsPath, runLogName(plan.runId, plan.mode), plan.rows)
    } catch (error) {
      if (this.state === closing) this.setState(plan)
      throw error
    }
    this.setState({ kind: 'done' })
    return 'saved'
  }

  planDetail(source: string): PlanItemDetail {
    const detail = buildPlanItemDetail(this.requireReviewing().rows, source)
    if (detail === null) throw new SessionError('unknown-source', `Zdroj nie je v pláne: ${source}`)
    return detail
  }

  async apply(excludedSources: string[], emit: (event: ApplyEvent) => void): Promise<void> {
    const plan = this.requireReviewing()
    if (plan.mode === 'Preview') throw this.rejection()
    const planned = new Set(plan.rows.map((row) => row.source))
    const unknown = excludedSources.filter((source) => !planned.has(source))
    if (unknown.length > 0) {
      throw new SessionError('unknown-source', `Zdroje nie sú v pláne: ${unknown.join(', ')}`)
    }

    const rows = skipExcludedSources(plan.rows, new Set(excludedSources))
    const writer = this.options.createWriter(plan.config)
    const running: ApplyingState = { kind: 'applying', stopRequested: false }
    this.setState(running)
    const send = guarded(emit)
    let writerHandedOff = false
    const { crashLog } = this.options
    const { config, runId, timestamp, mode } = plan
    try {
      const journal = await startRunLog(config.logsPath, runLogName(runId, mode))
      crashLog.setDir(config.logsPath)
      crashLog.runStarted({ kind: 'run', label: MODE_LABELS[mode], runId, total: rows.length, logPath: journal.path })
      const results = await applyRows(rows, writer, {
        onRow: (row, index) => {
          crashLog.runStep(index + 1)
          send({ type: 'row', index, total: rows.length, row: toPlanRowView(row) })
        },
        shouldStop: () => running.stopRequested,
        journal,
      })
      writerHandedOff = true
      let logPath: string
      try {
        logPath = await finishApplyRun({ config, writer, rows: results, runId, timestamp, mode })
      } catch (error) {
        if (!(error instanceof WriterDisposeError)) throw error
        console.warn(error)
        logPath = error.logPath
      }
      crashLog.runFinished(statusCountsText(results))
      send({ type: 'done', logPath, summary: summarizeStatuses(results) })
    } catch (error) {
      console.error(error)
      crashLog.runFinished(`Zlyhal: ${errorMessages(error).join('; ')}`)
      send({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
    } finally {
      // finishApplyRun owns dispose; only a throw before it leaves the PowerShell session open.
      if (!writerHandedOff) await writer.dispose().catch((error: unknown) => console.error(error))
      this.setState({ kind: 'done' })
    }
  }

  async undoLogs(): Promise<RunLogEntry[]> {
    const paths = await this.undoablePaths()
    return paths.map((path) => ({ path, label: describeRunLog(path) }))
  }

  async previewUndo(logPath: string): Promise<UndoPreview> {
    if (this.state.kind === 'reviewing') await this.closePlan()
    this.requireOneOf(LEAVABLE_STATES)
    if (!(await this.undoablePaths()).includes(logPath)) {
      throw new SessionError('unknown-log', `Log nie je medzi logmi na vrátenie: ${logPath}`)
    }
    const logRows = await readRunLog(logPath)
    this.requireOneOf(LEAVABLE_STATES)
    const rows = buildUndoPlan(logRows)
    this.setState({ kind: 'undoReview', logPath, rows })
    return { logPath, rows, ...countUndoKinds(rows), retainedTagWrites: countRetainedTagWrites(logRows) }
  }

  async applyUndo(emit: (event: UndoEvent) => void): Promise<void> {
    const review = this.state
    if (review.kind !== 'undoReview') throw this.rejection()
    const running: UndoingState = { kind: 'undoing', stopRequested: false }
    this.setState(running)
    const send = guarded(emit)
    const { crashLog } = this.options
    const total = review.rows.length
    try {
      crashLog.setDir((await loadConfig(this.options.configPath)).logsPath)
      crashLog.runStarted({ kind: 'undo', label: 'Vrátiť beh', runId: describeRunLog(review.logPath), total, logPath: review.logPath })
      const results = await undoRows(review.rows, {
        onRow: (row, index) => {
          crashLog.runStep(index + 1)
          send({ type: 'row', index, total, row })
        },
        shouldStop: () => running.stopRequested,
      })
      crashLog.runFinished(statusCountsText(results))
      send({ type: 'done', summary: summarizeUndo(results) })
    } catch (error) {
      console.error(error)
      crashLog.runFinished(`Zlyhal: ${errorMessages(error).join('; ')}`)
      send({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
    } finally {
      this.setState({ kind: 'done' })
    }
  }

  async requestQuit(): Promise<void> {
    const current = this.state
    switch (current.kind) {
      case 'applying':
      case 'undoing':
        current.stopRequested = true
        break
      case 'idle':
      case 'planning':
      case 'reviewing':
      case 'closing':
      case 'undoReview':
      case 'done':
        break
    }
    await this.whenIdle()
    // A plan that was still building when quit came in lands in reviewing and still needs its log.
    await this.closePlan()
  }

  whenIdle(): Promise<void> {
    if (!isRunActive(this.state)) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private setState(next: SessionState): void {
    this.state = next
    if (isRunActive(next)) return
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  private requireOneOf(allowed: readonly StateKind[]): void {
    if (!allowed.includes(this.state.kind)) throw this.rejection()
  }

  private requireReviewing(): ReviewingState {
    const current = this.state
    if (current.kind !== 'reviewing') throw this.rejection()
    return current
  }

  private rejection(): SessionError {
    return isRunActive(this.state)
      ? new SessionError('busy', 'Práve beží iná operácia.')
      : new SessionError('wrong-state', `Operácia nie je možná v stave ${this.state.kind}.`)
  }

  private async undoablePaths(): Promise<string[]> {
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const config = await loadConfig(this.options.configPath)
    return (await listRunLogs(config.logsPath)).filter(isUndoableLog)
  }
}

function isRunActive(state: SessionState): boolean {
  switch (state.kind) {
    case 'planning':
    case 'closing':
    case 'applying':
    case 'undoing':
      return true
    case 'idle':
    case 'reviewing':
    case 'undoReview':
    case 'done':
      return false
  }
}

function configFileExists(configPath: string): boolean {
  return statSync(configPath, { throwIfNoEntry: false })?.isFile() ?? false
}

function configMissing(): SessionError {
  return new SessionError('config-missing', 'Konfiguračný súbor neexistuje.')
}

/** Wraps an emit callback so a client that went away cannot abort the run. */
function guarded<T>(emit: (event: T) => void): (event: T) => void {
  let warned = false
  return (event) => {
    try {
      emit(event)
    } catch (error) {
      if (warned) return
      warned = true
      console.warn('Klient sa odpojil, beh pokračuje bez neho.', error)
    }
  }
}
