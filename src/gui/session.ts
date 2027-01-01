import { existsSync, readFileSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import {
  applyRows,
  assertTagConfigured,
  finishApplyRun,
  loadPlan,
  backupDirFor,
  makeRunId,
  runLogName,
  TagNotConfiguredError,
  WriterDisposeError,
} from '../core/applyRun.ts'
import { buildAssignPlan, searchTmdbTitles, type Assignment, type TmdbTitle } from '../core/assignPlan.ts'
import { buildAudioPlan, type AudioPlanVideo } from '../core/audioPlan.ts'
import { audioEditProblem } from '../core/audioTracks.ts'
import { loadConfig, onlineLookupEnabled, type ResolvedConfig } from '../core/config.ts'
import { checkConfigDraft } from '../core/configCheck.ts'
import { loadConfigDraft, saveConfigDraft } from '../core/configDraft.ts'
import type { ConfigDraft } from '../core/configFields.ts'
import { errorMessages } from '../core/errors.ts'
import { takeUnfinishedRun, type CrashLog, type UnfinishedRun } from '../core/crashLog.ts'
import { listRunLogs, readRunLog, saveRunLog, startRunLog } from '../core/csvLog.ts'
import { scanMovies, scanShows, scanUnmatched } from '../core/library/libraryScan.ts'
import type { EpisodeNode, LibraryScanResult, MovieNode, NfoState, ShowNode, UnmatchedNode } from '../core/library/libraryTypes.ts'
import { readNfo } from '../core/library/nfoReader.ts'
import { createVideoReader, type VideoCover, type VideoReader, type VideoTags } from '../core/library/videoTags.ts'
import { logMode } from '../core/logMode.ts'
import { MODE_LABELS } from '../core/modeLabels.ts'
import { MATROSKA_EXTENSIONS } from '../core/metadata/containers.ts'
import { TVSHOW_NFO_FILE } from '../core/metadata/kodiNfo.ts'
import type { WholeNodes } from '../core/metadata/metadataRows.ts'
import type { MetadataWriter } from '../core/metadata/metadataWriter.ts'
import { mkvToolNixPaths, type MkvToolNixPaths } from '../core/metadata/mkvToolNix.ts'
import { hasErrorCode, isUnderPath, samePath } from '../core/paths.ts'
import { buildPlanItemDetail, isPlannedOverwrite, withPreviousFiles, type PlanItemDetail } from '../core/planDetail.ts'
import { buildTagPlan, metadataEnvironmentFor, type BuildPlanOptions, type TagSelection } from '../core/planBuilder.ts'
import { buildPlanItems, itemKeyResolver } from '../core/planItems.ts'
import { revalidatePlanRows } from '../core/planRevalidate.ts'
import { canExclude, countVideos, isVideoItem, skipExcludedItems, statusCountsText, summarizeStatuses } from '../core/planSummary.ts'
import { RunControl } from '../core/runControl.ts'
import {
  listProcesses,
  processDetail,
  readUndoInfo,
  writeRunRecord,
  writeUndoInfo,
  type ActiveLogs,
  type ProcessDetail,
  type ProcessEntry,
} from '../core/runHistory.ts'
import type { RunStart } from '../core/runRecord.ts'
import { deleteTmdbCacheFiles, openTmdbCache, type TmdbCache } from '../core/tmdbCache.ts'
import { createTmdbClient, TmdbNetworkError, type TmdbClient } from '../core/tmdbClient.ts'
import type { EpisodeRef, PlanRow, RunMode } from '../core/types.ts'
import { readUndoneSteps, withUndoJournal } from '../core/undoJournal.ts'
import { buildUndoPlan, countRetainedTagWrites, isKeptFile, type UndoRow } from '../core/undoPlan.ts'
import {
  countMovedBack,
  countUndoKinds,
  isRunLog,
  isUndoableLog,
  summarizeUndo,
  trackedUndo,
  totalUndo,
  undoProblems,
} from '../core/undoRun.ts'
import { groupRowsByVideo } from '../core/videoOrder.ts'
import { RunFeed } from './runFeed.ts'
import {
  ASSIGN_TABS,
  PLAN_SLOTS,
  toPlanRowView,
  type ActiveRun,
  type ApplyEvent,
  type AssignPreview,
  type AudioApplyRequest,
  type ConfigSaveResult,
  type ConfigState,
  type ErrorCode,
  type LibraryPlanRequest,
  type LibraryScan,
  type LibraryTab,
  type PlanEvent,
  type PlanItems,
  type PlanPlace,
  type PlanSlot,
  type PreparedPlace,
  type PreparedSlot,
  type RunEvent,
  type Status,
  type UndoEvent,
  type UndoPreview,
} from './protocol.ts'

export interface GuiSessionOptions {
  configPath: string
  planOptions: Omit<BuildPlanOptions, 'onProgress' | 'signal' | 'checkpoint'>
  createWriter: (config: ResolvedConfig, run: { backupDir: string }) => MetadataWriter
  /** Follows apply and undo runs so a run cut short is on record even when the process is killed. */
  crashLog: CrashLog
  /** Reads tags and covers of library videos; tests put their own in place of the helper programs. */
  videoReader?: VideoReader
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

/** A plan held for review together with the config it was built from. */
type Plan = {
  place: PlanPlace
  mode: RunMode
  runId: string
  timestamp: string
  rows: PlanRow[]
  config: ResolvedConfig
}

type AssignedPlan = Plan & { previewId: string }

/** The one thing the session is doing; `place` names the plan it works on. */
type Run =
  | { kind: 'idle' }
  | { kind: 'planning'; place: PreparedPlace; abort: AbortController; control: RunControl; feed: RunFeed<PlanEvent> }
  | { kind: 'closing'; slot: PreparedSlot }
  | { kind: 'applying'; place: PlanPlace; logPath: string; control: RunControl; feed: RunFeed<ApplyEvent> }
  | { kind: 'undoing'; logPath: string; control: RunControl; feed: RunFeed<UndoEvent> }

// a starting guess: a killed helper program ends at once, so this long means Windows cannot end it
const STOP_READS_LIMIT_MS = 10_000

/** Content type by the extensions the library image endpoint may serve. */
const IMAGE_CONTENT_TYPES: ReadonlyMap<string, string> = new Map([
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
])

/** Holds an inbox plan and a library plan for review and the previewed plan of one assigned video, one run at a time, and drives apply and undo. */
export class GuiSession {
  private plans: Record<PreparedSlot, Plan | null> & { unmatched: AssignedPlan | null } = { inbox: null, library: null, unmatched: null }
  /** Counts what makes the preview of an assigned video out of date; one that ends under another number is dropped. */
  private previewRound = 0
  /** Set while settings are saved, from the cancel of a plan in preparation on; nothing starts meanwhile. */
  private isSaving = false
  /** The previewed undo; `steps` also holds the files the preview leaves out because they stay. */
  private undoReview: { preview: UndoPreview; steps: UndoRow[] } | null = null
  private run: Run = { kind: 'idle' }
  private lastScans: {
    movies: LibraryScanResult<MovieNode> | null
    shows: LibraryScanResult<ShowNode> | null
    unmatched: LibraryScanResult<UnmatchedNode> | null
  } = { movies: null, shows: null, unmatched: null }
  private readonly videoReader: VideoReader
  /** Video reads in progress; a run stops them before it writes, as a held file makes the write fail. */
  private reads = new Set<{ abort: AbortController; done: Promise<unknown> }>()
  private idleWaiters: Array<() => void> = []
  /** Set from the first quit on; nothing new starts after that. */
  private quitting: Promise<void> | null = null
  // Read when the session starts, before any run of its own can leave a marker.
  private readonly startupUnfinishedRun: UnfinishedRun | null

  constructor(private readonly options: GuiSessionOptions) {
    this.videoReader = options.videoReader ?? createVideoReader()
    this.startupUnfinishedRun = takeUnfinishedRun(dirname(options.crashLog.path()), (message, error) =>
      console.warn(message, error),
    )
  }

  status(): Status {
    return {
      errorsLogPath: this.options.crashLog.path(),
      unfinishedRun: this.startupUnfinishedRun,
      activeRun: this.activeRun(),
      quitting: this.quitting !== null,
    }
  }

  private activeRun(): ActiveRun | null {
    const { run } = this
    switch (run.kind) {
      case 'planning':
        return { kind: 'planning', ...run.place }
      case 'applying':
        return { kind: 'applying', ...run.place }
      case 'undoing':
        return { kind: 'undoing' }
      case 'idle':
      case 'closing':
        return null
    }
  }

  /** Whether quitting now would cut work short: a plan, apply or undo that is not paused. */
  isBusy(): boolean {
    const { run } = this
    switch (run.kind) {
      case 'planning':
      case 'applying':
      case 'undoing':
        return !run.control.isPaused
      case 'idle':
      case 'closing':
        return false
    }
  }

  /** Follows the active run from its first event; resolves when the run ends or the client is gone. */
  followRun(emit: (event: RunEvent) => void, gone?: AbortSignal): Promise<void> {
    const { run } = this
    switch (run.kind) {
      case 'planning':
      case 'applying':
      case 'undoing':
        return run.feed.follow(emit, gone)
      case 'idle':
      case 'closing':
        throw this.wrongState('Žiadny beh neprebieha.')
    }
  }

  pauseRun(): void {
    const { control, feed } = this.requirePausableRun()
    if (!control.pause()) throw this.wrongState('Beh sa už ukončuje.')
    feed.publish({ type: 'control', state: 'paused' })
  }

  resumeRun(): void {
    const { control, feed } = this.requirePausableRun()
    if (!control.resume()) throw this.wrongState('Beh sa už ukončuje.')
    feed.publish({ type: 'control', state: 'running' })
  }

  cancelRun(): void {
    const { run } = this
    switch (run.kind) {
      case 'planning':
        run.feed.publish({ type: 'control', state: 'cancelling' })
        run.abort.abort()
        // releases a paused plan, which would never end otherwise
        run.control.cancel()
        break
      case 'applying':
      case 'undoing':
        run.control.cancel()
        run.feed.publish({ type: 'control', state: 'cancelling' })
        break
      case 'idle':
      case 'closing':
        throw this.wrongState('Žiadny beh neprebieha.')
    }
  }

  async configState(): Promise<ConfigState> {
    const exists = configFileExists(this.options.configPath)
    return { exists, draft: loadConfigDraft(this.options.configPath), tmdbCacheFile: exists ? await this.resolvedCacheFile() : null }
  }

  /** Writes a draft that has no problem; a plan in preparation is cancelled first, as it is made of the old settings. */
  async saveConfig(draft: ConfigDraft): Promise<ConfigSaveResult> {
    const { run } = this
    if (run.kind !== 'planning' || this.quitting !== null || this.isSaving) this.requireIdle()
    const errors = checkConfigDraft(draft, this.options.configPath)
    if (errors.length > 0) return { kind: 'invalid', errors }
    this.isSaving = true
    this.previewRound += 1
    try {
      if (run.kind === 'planning') {
        const ended = run.feed.follow(() => undefined)
        this.cancelRun()
        await ended
      }
      for (const slot of PLAN_SLOTS) {
        // Checked before each close: a quit saves the other slot itself.
        this.requireNotQuitting()
        await this.closeSlot(slot)
      }
      this.requireNotQuitting()
      await saveConfigDraft(this.options.configPath, draft)
      // A changed logs folder is where the next run's marker goes, so the next start looks there.
      this.options.crashLog.setDir((await loadConfig(this.options.configPath)).logsPath)
      return { kind: 'saved' }
    } finally {
      this.isSaving = false
      this.previewRound += 1
      this.releaseIdleWaiters()
    }
  }

  async buildInboxPlan(request: { refresh: boolean }, emit: (event: PlanEvent) => void, gone?: AbortSignal): Promise<void> {
    await this.buildPlan(
      { slot: 'inbox' },
      'Apply',
      (saved) => saved,
      (config, runId, timestamp, progress) =>
        loadPlan(config, runId, timestamp, { ...this.options.planOptions, ...progress }, request.refresh),
      emit,
      gone,
    )
  }

  async buildLibraryPlan(request: LibraryPlanRequest, emit: (event: PlanEvent) => void, gone?: AbortSignal): Promise<void> {
    this.requireIdle()
    const selection = this.narrowSelection(request.videos)
    await this.buildPlan(
      { slot: 'library', tab: request.tab, overwrite: request.overwrite },
      'Tag',
      (saved) => ({
        ...saved,
        writeNfo: saved.writeNfo && request.outputs.nfo,
        downloadArtwork: saved.downloadArtwork && request.outputs.artwork,
        writeFileTags: saved.writeFileTags && request.outputs.tags,
      }),
      async (config, runId, timestamp, progress) => {
        assertTagConfigured(config)
        return buildTagPlan(config, runId, timestamp, {
          ...this.options.planOptions,
          ...progress,
          overwrite: request.overwrite,
          refresh: request.refresh,
          selection,
        })
      },
      emit,
      gone,
    )
  }

  async closePlan(slot: PlanSlot): Promise<'saved' | 'nothing-to-save'> {
    // A second close while the first is still saving must not report success before that save is known.
    this.requireIdle()
    return this.closeSlot(slot)
  }

  planItems(slot: PreparedSlot): PlanItems {
    return planItemsOf(this.requirePlan(slot))
  }

  planDetail(slot: PreparedSlot, source: string): PlanItemDetail {
    const { rows } = this.requirePlan(slot)
    const detail = buildPlanItemDetail(rows, source)
    if (detail === null) throw new SessionError('unknown-source', `Zdroj nie je v pláne: ${source}`)
    return withPreviousFiles(detail, rows, { readText: readTextOrNull, exists: existsSync })
  }

  async apply(slot: PreparedSlot, excludedKeys: string[], emit: (event: ApplyEvent) => void, gone?: AbortSignal): Promise<void> {
    this.requireIdle()
    await this.applyPlan(this.requirePlan(slot), excludedKeys, emit, gone)
  }

  async searchTmdb(kind: Assignment['media']['kind'], query: string): Promise<TmdbTitle[]> {
    const { client } = await this.tmdbAccess()
    return askTmdb(() => searchTmdbTitles(kind, query, client))
  }

  /** Plans the move of an unrecognized video and holds the plan for {@link applyAssign}; writes nothing, so it answers while a run is going on. */
  async previewAssign({ video, media }: Assignment): Promise<AssignPreview> {
    const round = ++this.previewRound
    this.plans.unmatched = null
    const { config, client } = await this.tmdbAccess()
    const source = this.scannedUnmatched(video, config)
    const runId = makeRunId(new Date())
    const timestamp = new Date().toISOString()
    const lookup = {
      client,
      metadataEnvironment: await metadataEnvironmentFor(config, this.options.planOptions),
      showFolder: media.kind === 'episode' ? await this.knownShowFolder(media.tmdbId, config.tvShowsPath) : null,
    }
    const built = await askTmdb(() => buildAssignPlan(config, runId, timestamp, { video: source, media }, lookup))
    if (round !== this.previewRound) throw this.wrongState('Náhľad už neplatí, medzitým sa niečo zmenilo.')
    if (built.kind !== 'plan') return built
    const { rows, episodeCount, episodeName } = built
    const [videoRow] = rows
    if (videoRow === undefined) throw new SessionError('unknown-source', `Video už v priečinku nerozpoznaných nie je: ${source}`)
    const previewId = crypto.randomUUID()
    this.plans.unmatched = { previewId, place: { slot: 'unmatched', tab: ASSIGN_TABS[media.kind] }, mode: 'Assign', runId, timestamp, rows, config }
    const companions = rows.filter((row) => row.action === 'MoveSidecar')
    return {
      kind: 'ready',
      previewId,
      source,
      destination: videoRow.destination,
      conflicts: [videoRow, ...companions].filter((row) => row.status === 'Conflict').map((row) => row.destination),
      companions: companions.filter((row) => row.status === 'Planned').length,
      episodeCount,
      episodeName,
    }
  }

  async applyAssign(previewId: string, emit: (event: ApplyEvent) => void, gone?: AbortSignal): Promise<void> {
    this.requireIdle()
    const plan = this.plans.unmatched
    if (plan?.previewId !== previewId) throw this.wrongState('Náhľad priradenia už neplatí.')
    await this.applyPlan(plan, [], emit, gone)
  }

  /** Changes audio tracks of scanned videos in a run of its own; no plan is held, as the page has already asked the user. */
  async applyAudio({ tab, edits }: AudioApplyRequest, emit: (event: ApplyEvent) => void, gone?: AbortSignal): Promise<void> {
    this.requireIdle()
    const videos = this.audioVideos(tab, edits)
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const config = await loadConfig(this.options.configPath)
    // another request may have started a run meanwhile
    this.requireIdle()
    const runId = makeRunId(new Date())
    const timestamp = new Date().toISOString()
    const rows = buildAudioPlan(videos, { runId, timestamp })
    await this.applyPlan({ place: { slot: 'audio', tab }, mode: 'Audio', runId, timestamp, rows, config }, [], emit, gone)
  }

  private async applyPlan(plan: Plan, excludedKeys: string[], emit: (event: ApplyEvent) => void, gone: AbortSignal | undefined): Promise<void> {
    const { items } = planItemsOf(plan)
    const planned = new Set(items.map((item) => item.key))
    const unknown = excludedKeys.filter((key) => !planned.has(key))
    if (unknown.length > 0) {
      throw new SessionError('unknown-source', `Zdroje nie sú v pláne: ${unknown.join(', ')}`)
    }

    const videos = groupRowsByVideo(skipExcludedItems(plan.rows, new Set(excludedKeys)))
    const total = videos.flat().length
    const writer = this.options.createWriter(plan.config, { backupDir: backupDirFor(plan.config, plan.runId) })
    const excluded = new Set(excludedKeys)
    const taken = items.filter((item) => canExclude(item) && !excluded.has(item.key))
    const takenVideos = new Set(taken.filter(isVideoItem).map((item) => item.key))
    const { leftOut, review } = countVideos(items, new Set(taken.map((item) => item.key)))
    const finishedKeys = new Set<string>()
    const runStart: RunStart = {
      startedAt: new Date().toISOString(),
      videosTotal: takenVideos.size,
      leftOut,
      review,
    }
    const control = new RunControl()
    const feed = new RunFeed<ApplyEvent>()
    void feed.follow(emit, gone)
    const runLogPath = join(plan.config.logsPath, runLogName(plan.runId, plan.mode))
    this.setRun({ kind: 'applying', place: plan.place, logPath: runLogPath, control, feed })
    feed.publish({ type: 'started', startedAt: runStart.startedAt, items, excludedKeys })
    // from the whole plan: an excluded row still belongs to its item
    const itemKeyOf = itemKeyResolver(plan.rows)
    let writerHandedOff = false
    // the log of this run once it exists, so the run has something to keep a record next to
    let startedLog: string | null = null
    const { crashLog } = this.options
    const { config, runId, timestamp, mode } = plan
    try {
      await this.stopReads()
      const journal = await startRunLog(config.logsPath, runLogName(runId, mode))
      startedLog = journal.path
      await writeRunRecord(startedLog, { run: { kind: 'running', ...runStart }, undo: null })
      crashLog.setDir(config.logsPath)
      crashLog.runStarted({ kind: 'run', label: MODE_LABELS[mode], runId, total, logPath: journal.path })
      const { rows: results, stopped, finishedVideos, remainingVideos } = await applyRows(videos, writer, {
        onStart: (row, index) => feed.publish({ type: 'step', index, total, itemKey: itemKeyOf(row), row: toPlanRowView(row) }),
        onActivity: (activity) => feed.publish({ type: 'activity', activity }),
        onRow: (row, index, isLeftOut) => {
          crashLog.runStep(index + 1)
          const itemKey = itemKeyOf(row)
          if (!isLeftOut) finishedKeys.add(itemKey)
          feed.publish({ type: 'row', index, total, itemKey, row: toPlanRowView(row), isLeftOut })
        },
        checkpoint: control.checkpoint,
        journal,
      })
      writerHandedOff = true
      feed.publish({ type: 'finishing' })
      let logPath: string
      try {
        logPath = await finishApplyRun({ config, writer, rows: results, runId, timestamp, mode })
      } catch (error) {
        if (!(error instanceof WriterDisposeError)) throw error
        console.warn(error)
        logPath = error.logPath
      }
      crashLog.runFinished(statusCountsText(results))
      const endedAt = new Date().toISOString()
      const failedSteps = results.filter((row) => row.status === 'Failed').length
      const kind = stopped ? 'stopped' : 'done'
      await writeRunRecord(logPath, {
        run: { kind, ...runStart, endedAt, videosFinished: takenVideos.intersection(finishedKeys).size, failedSteps },
        undo: null,
      })
      feed.publish({
        type: 'done',
        endedAt,
        logPath,
        summary: summarizeStatuses(results),
        cancelled: stopped,
        finishedVideos,
        remainingVideos,
      })
    } catch (error) {
      console.error(error)
      crashLog.runFinished(`Zlyhal: ${errorMessages(error).join('; ')}`)
      if (startedLog !== null) {
        const failure = { kind: 'crashed', ...runStart, endedAt: new Date().toISOString(), error: errorMessages(error).join('; ') } as const
        await writeRunRecord(startedLog, { run: failure, undo: null })
      }
      feed.publish({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
    } finally {
      // finishApplyRun owns dispose; only a throw before it leaves the PowerShell session open.
      if (!writerHandedOff) await writer.dispose().catch((error: unknown) => console.error(error))
      const { slot } = plan.place
      if (slot !== 'audio') this.plans[slot] = null
      this.finishRun()
      feed.close()
    }
  }

  async processes(): Promise<ProcessEntry[]> {
    return listProcesses(await this.logsPath(), () => this.activeLogs())
  }

  async processDetail(logPath: string): Promise<ProcessDetail> {
    if (!(await this.logPaths(isRunLog)).includes(logPath)) throw new SessionError('unknown-log', `Log nie je medzi logmi behov: ${logPath}`)
    return processDetail(logPath)
  }

  async previewUndo(logPath: string): Promise<UndoPreview> {
    this.requireIdle()
    await this.requireUndoableLog(logPath)
    const logRows = await readRunLog(logPath)
    const undone = await readUndoneSteps(logPath)
    const steps = buildUndoPlan(logRows, undone)
    const rows: UndoRow[] = []
    for (const step of steps) if (!(await isKeptFile(step))) rows.push(step)
    this.requireIdle()
    if (rows.length === 0 && undone.size > 0) throw this.wrongState('Beh je už vrátený.')
    const counts = { ...countUndoKinds(rows), ...countMovedBack(logRows, rows), retainedTagWrites: countRetainedTagWrites(logRows) }
    const preview = { logPath, mode: logMode(logPath), rows, counts }
    this.undoReview = { preview, steps }
    return preview
  }

  async applyUndo(logPath: string, emit: (event: UndoEvent) => void, gone?: AbortSignal): Promise<void> {
    this.requireIdle()
    const review = this.undoReview
    if (review === null) throw this.wrongState('Nie je pripravený náhľad vrátenia.')
    // of two previews asked for at once, the last one to finish is kept
    const { preview, steps } = review
    if (preview.logPath !== logPath) throw this.wrongState('Pripravený je náhľad iného behu. Vyber beh znova.')
    const control = new RunControl()
    const feed = new RunFeed<UndoEvent>()
    void feed.follow(emit, gone)
    this.setRun({ kind: 'undoing', logPath, control, feed })
    const startedAt = new Date().toISOString()
    feed.publish({ type: 'started', startedAt, mode: preview.mode, logPath, counts: preview.counts })
    let isRecorded = false
    const { crashLog } = this.options
    const total = steps.length
    try {
      await this.stopReads()
      const before = await readUndoInfo(logPath)
      await writeUndoInfo(logPath, { kind: 'running', startedAt })
      isRecorded = true
      const { rows: results, stopped } = await withUndoJournal(logPath, (record) =>
        trackedUndo(logPath, steps, crashLog, {
          onRow: (row, index, isLeftOut) => {
            record(row)
            feed.publish({ type: 'row', index, total, row, isLeftOut })
          },
          checkpoint: control.checkpoint,
        }),
      )
      const endedAt = new Date().toISOString()
      const summary = summarizeUndo(results)
      const summaryOfAll = totalUndo(before, summary)
      await writeUndoInfo(logPath, { kind: 'done', startedAt, endedAt, isStopped: stopped, summary: summaryOfAll, problems: undoProblems(results) })
      feed.publish({ type: 'done', endedAt, summary, cancelled: stopped })
    } catch (error) {
      console.error(error)
      crashLog.runFinished(`Zlyhal: ${errorMessages(error).join('; ')}`)
      if (isRecorded) {
        const failure = { kind: 'crashed', startedAt, endedAt: new Date().toISOString(), error: errorMessages(error).join('; ') } as const
        await writeUndoInfo(logPath, failure)
      }
      feed.publish({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
    } finally {
      this.undoReview = null
      this.finishRun()
      feed.close()
    }
  }

  /** Scans one library folder from disk; read-only, so it answers while a run is going on. */
  async scanLibrary(tab: LibraryTab): Promise<LibraryScan> {
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const config = await loadConfig(this.options.configPath)
    switch (tab) {
      case 'movies': {
        const scan = await scanMovies(config.moviesPath, config.keepQualityTags)
        this.lastScans.movies = scan
        return scan
      }
      case 'shows': {
        const scan = await scanShows(config.tvShowsPath, config.keepQualityTags)
        this.lastScans.shows = scan
        return scan
      }
      case 'unmatched': {
        if (config.unmatchedPath === '') return { kind: 'error', reason: 'Priečinok Unmatched nie je nastavený.' }
        const scan = await scanUnmatched(config.unmatchedPath, config.contentType)
        this.lastScans.unmatched = scan
        return scan
      }
    }
  }

  async videoTags(video: string): Promise<VideoTags> {
    const scanned = this.scannedVideo(video)
    return this.readVideo((tools, signal) => this.videoReader.tags(tools, scanned.path, scanned.isEpisode, signal))
  }

  async videoCover(video: string): Promise<VideoCover | null> {
    const scanned = this.scannedVideo(video)
    return this.readVideo((tools, signal) => this.videoReader.cover(tools, scanned.path, signal))
  }

  async nfoText(path: string): Promise<string> {
    const wanted = path.toLowerCase()
    const found = this.scannedNfoPaths().find((candidate) => candidate.toLowerCase() === wanted)
    if (found === undefined) throw new SessionError('unknown-source', `NFO nie je v poslednom skene knižnice: ${path}`)
    // TextDecoder drops the BOM
    return new TextDecoder().decode(await readFile(found))
  }

  /** Resolves a client-supplied path to a present image of the last scan or one a planned overwrite replaces, with its content type. */
  imageFile(path: string): { path: string; contentType: string } {
    const contentType = IMAGE_CONTENT_TYPES.get(extname(path).toLowerCase())
    const wanted = path.toLowerCase()
    const image = this.scannedImages().find((candidate) => candidate.present && candidate.path.toLowerCase() === wanted)
    if (contentType === undefined || image === undefined) {
      throw new SessionError('unknown-source', 'Obrázok nie je v poslednom skene knižnice ani v otvorenom pláne.')
    }
    return { path: image.path, contentType }
  }

  async clearTmdbCache(): Promise<void> {
    this.requireIdle()
    const injected = this.options.planOptions.cache
    if (injected !== undefined) {
      injected.clear()
      return
    }
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const { tmdbCachePath } = await loadConfig(this.options.configPath)
    this.requireIdle()
    let cache: TmdbCache
    try {
      cache = openTmdbCache(tmdbCachePath)
    } catch (error) {
      console.warn('TMDb cache sa nedá otvoriť, maže sa celá.', error)
      try {
        deleteTmdbCacheFiles(tmdbCachePath)
      } catch (deleteError) {
        const reason = deleteError instanceof Error ? deleteError.message : String(deleteError)
        throw new SessionError('internal', `TMDb cache sa nedá vymazať: ${tmdbCachePath} (${reason}). Zavri programy, ktoré ju používajú.`, {
          cause: deleteError,
        })
      }
      return
    }
    try {
      cache.clear()
    } finally {
      cache.close()
    }
  }

  /** The cache file the saved config resolves to; null while the saved config does not load. */
  private async resolvedCacheFile(): Promise<string | null> {
    try {
      return (await loadConfig(this.options.configPath)).tmdbCachePath
    } catch {
      return null
    }
  }

  /** Cancels a plan in preparation, stops a run after its current video and saves the plans under review; every call gets the same end. */
  requestQuit(): Promise<void> {
    if (this.quitting !== null) return this.quitting
    const ended = Promise.withResolvers<void>()
    // Set before the run is cancelled, so nothing the cancel calls back into can start anew.
    this.quitting = ended.promise
    this.endSession().then(ended.resolve, ended.reject)
    return ended.promise
  }

  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private async buildPlan(
    place: PreparedPlace,
    mode: RunMode,
    configFor: (saved: ResolvedConfig) => ResolvedConfig,
    build: (
      config: ResolvedConfig,
      runId: string,
      timestamp: string,
      progress: Required<Pick<BuildPlanOptions, 'onProgress' | 'signal' | 'checkpoint'>>,
    ) => Promise<PlanRow[]>,
    emit: (event: PlanEvent) => void,
    gone: AbortSignal | undefined,
  ): Promise<void> {
    const { slot } = place
    this.requireIdle()
    if (!configFileExists(this.options.configPath)) throw configMissing()
    if (this.plans[slot] !== null) await this.closeSlot(slot)
    this.requireIdle()
    const abort = new AbortController()
    const control = new RunControl()
    const feed = new RunFeed<PlanEvent>()
    void feed.follow(emit, gone)
    this.setRun({ kind: 'planning', place, abort, control, feed })

    let plan: Plan | null = null
    try {
      const config = configFor(await loadConfig(this.options.configPath))
      const runId = makeRunId(new Date())
      const timestamp = new Date().toISOString()
      const rows = await build(config, runId, timestamp, {
        onProgress: ({ done, total }) => feed.publish({ type: 'progress', done, total }),
        signal: abort.signal,
        // a plan has no video to finish, so a cancel ends it through the signal
        checkpoint: async () => {
          await control.checkpoint({ startsVideo: false })
        },
      })
      if (!abort.signal.aborted) plan = { place, mode, runId, timestamp, rows, config }
    } catch (error) {
      // an abort rejects with its own reason; any other error is a failure, also after a cancel
      if (!abort.signal.aborted || error !== abort.signal.reason) {
        this.finishRun()
        if (error instanceof TagNotConfiguredError) {
          // the client that started the plan learns it from the rejection
          feed.release(emit)
          feed.publish({ type: 'error', code: 'tag-not-configured', message: error.message })
          feed.close()
          throw new SessionError('tag-not-configured', error.message, { cause: error })
        }
        console.error(error)
        feed.publish({ type: 'error', code: 'internal', message: errorMessages(error).join('; ') })
        feed.close()
        return
      }
    }

    this.plans[slot] = plan
    this.finishRun()
    feed.publish(plan === null ? { type: 'cancelled' } : { type: 'plan', ...planItemsOf(plan) })
    feed.close()
  }

  private async tmdbAccess(): Promise<{ config: ResolvedConfig; client: TmdbClient }> {
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const config = await loadConfig(this.options.configPath)
    if (!onlineLookupEnabled(config)) throw new SessionError('tmdb-off', 'Hľadanie na TMDb je vypnuté alebo chýba API kľúč.')
    return { config, client: this.options.planOptions.client ?? createTmdbClient(config.tmdbApiKey) }
  }

  /** The folder the show already has right in the shows library, so its episodes do not end up in two folders. */
  private async knownShowFolder(tmdbId: number, tvShowsPath: string): Promise<string | null> {
    let names: string[]
    try {
      names = await readdir(tvShowsPath)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return null
      throw error
    }
    for (const name of names) {
      if (tmdbIdOf(await readNfo(join(tvShowsPath, name, TVSHOW_NFO_FILE))) === tmdbId) return name
    }
    return null
  }

  private async readVideo<T>(read: (tools: MkvToolNixPaths, signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!configFileExists(this.options.configPath)) throw configMissing()
    const { mkvToolNixPath } = await loadConfig(this.options.configPath)
    // checked and registered with no await between, so a run cannot start unnoticed
    if (this.quitting !== null) throw this.wrongState('Program sa ukončuje.')
    if (this.run.kind === 'applying' || this.run.kind === 'undoing') throw readStopped()
    const abort = new AbortController()
    const done = read(mkvToolNixPaths(mkvToolNixPath), abort.signal)
    const entry = { abort, done }
    this.reads.add(entry)
    try {
      return await done
    } finally {
      this.reads.delete(entry)
    }
  }

  /** Rejects when a read is still going on after {@link STOP_READS_LIMIT_MS}. */
  private async stopReads(): Promise<void> {
    const reads = [...this.reads]
    for (const { abort } of reads) abort.abort(readStopped())
    const limit = Promise.withResolvers<never>()
    const timer = setTimeout(
      () => limit.reject(new Error('Video sa ešte číta a čítanie sa nedá zastaviť. Beh sa nezačal. Ukonči program a spusti ho znova.')),
      STOP_READS_LIMIT_MS,
    )
    try {
      // the reader of each one gets its own rejection
      await Promise.race([Promise.allSettled(reads.map((entry) => entry.done)), limit.promise])
    } finally {
      clearTimeout(timer)
    }
  }

  private async endSession(): Promise<void> {
    const readsStopped = this.stopReads().then(
      () => true,
      (error: unknown) => {
        console.warn(error)
        return false
      },
    )
    switch (this.run.kind) {
      case 'planning':
      case 'applying':
      case 'undoing':
        this.cancelRun()
        break
      case 'idle':
      case 'closing':
        break
    }
    await this.whenIdle()
    // close() waits for the read in progress, so it would never end behind one that cannot be stopped
    if (await readsStopped) await this.videoReader.close().catch((error: unknown) => console.warn(error))
    for (const slot of PLAN_SLOTS) await this.closeSlot(slot)
  }

  /** Saves the slot's plan log and empties the slot; a failed save keeps the plan so a retry works. */
  private async closeSlot(slot: PlanSlot): Promise<'saved' | 'nothing-to-save'> {
    if (slot === 'unmatched') {
      // a preview nobody ran is no run to keep a log of
      this.plans.unmatched = null
      return 'nothing-to-save'
    }
    const plan = this.plans[slot]
    if (plan === null) return 'nothing-to-save'
    this.setRun({ kind: 'closing', slot })
    try {
      await saveRunLog(plan.config.logsPath, runLogName(plan.runId, plan.mode), plan.rows)
    } catch (error) {
      this.setRun({ kind: 'idle' })
      throw error
    }
    this.plans[slot] = null
    this.setRun({ kind: 'idle' })
    return 'saved'
  }

  /** Ends a run; what the run did to the disk is checked against the plans that are still open first. */
  private finishRun(): void {
    const { inbox, library } = this.plans
    this.plans = { ...this.plans, inbox: revalidated(inbox), library: revalidated(library) }
    this.setRun({ kind: 'idle' })
  }

  private setRun(next: Run): void {
    // what a preview read before a write may no longer be on the disk after it
    if (isWriting(this.run) || isWriting(next)) {
      this.previewRound += 1
      this.plans.unmatched = null
    }
    this.run = next
    this.releaseIdleWaiters()
  }

  private isIdle(): boolean {
    return this.run.kind === 'idle' && !this.isSaving
  }

  private releaseIdleWaiters(): void {
    if (!this.isIdle()) return
    const waiters = this.idleWaiters
    this.idleWaiters = []
    for (const resolve of waiters) resolve()
  }

  /** Guards everything that starts or prepares work. */
  private requireIdle(): void {
    this.requireNotQuitting()
    if (!this.isIdle()) throw new SessionError('busy', 'Práve beží iná operácia.')
  }

  private requireNotQuitting(): void {
    if (this.quitting !== null) throw this.wrongState('Program sa ukončuje.')
  }

  private requirePausableRun(): Extract<Run, { kind: 'planning' | 'applying' | 'undoing' }> {
    const { run } = this
    switch (run.kind) {
      case 'planning':
      case 'applying':
      case 'undoing':
        return run
      case 'idle':
      case 'closing':
        throw this.wrongState('Žiadny beh neprebieha.')
    }
  }

  private requirePlan(slot: PreparedSlot): Plan {
    const plan = this.plans[slot]
    if (plan === null) throw this.wrongState(`Plán ${slot} neexistuje.`)
    return plan
  }

  private wrongState(message: string): SessionError {
    return new SessionError('wrong-state', message)
  }

  /** Narrows client-supplied video paths to the last scan once; past here they are scanned files with their TMDb ids. */
  private narrowSelection(videos: readonly string[]): TagSelection {
    const scanned = new Map<string, { path: string; tmdbId: number | null }>()
    for (const node of okNodes(this.lastScans.movies)) {
      for (const video of node.videos) scanned.set(video.path.toLowerCase(), { path: video.path, tmdbId: tmdbIdOf(video.nfo) })
    }
    for (const show of okNodes(this.lastScans.shows)) {
      const tmdbId = tmdbIdOf(show.nfo)
      for (const season of show.seasons) {
        for (const episode of season.episodes) {
          scanned.set(episode.videoPath.toLowerCase(), { path: episode.videoPath, tmdbId })
        }
      }
    }

    const found = videos.map((video) => scanned.get(video.toLowerCase()))
    const unknown = videos.filter((_video, index) => found[index] === undefined)
    if (videos.length === 0 || unknown.length > 0) {
      throw new SessionError('unknown-source', `Videá nie sú v poslednom skene knižnice: ${unknown.join(', ') || '(žiadne)'}`)
    }
    const known = found.flatMap((entry) => (entry === undefined ? [] : [entry]))
    return {
      videos: known.map((entry) => entry.path),
      tmdbIds: new Map(known.flatMap((entry) => (entry.tmdbId === null ? [] : [[entry.path, entry.tmdbId] as const]))),
      ...this.wholeNodesOf(new Set(videos.map((video) => video.toLowerCase()))),
    }
  }

  /** The shows and seasons of the last shows scan whose every episode is among `selected` (lower-case video paths). */
  private wholeNodesOf(selected: ReadonlySet<string>): WholeNodes {
    const fullShows = new Set<string>()
    const fullSeasons = new Set<string>()
    const allSelected = (episodes: EpisodeNode[]) => episodes.every((episode) => selected.has(episode.videoPath.toLowerCase()))
    for (const show of okNodes(this.lastScans.shows)) {
      for (const season of show.seasons) {
        if (season.episodes.length > 0 && allSelected(season.episodes)) fullSeasons.add(`${show.directory}|${season.season}`)
      }
      if (allSelected(show.seasons.flatMap((season) => season.episodes))) fullShows.add(show.directory)
    }
    return { fullShows, fullSeasons }
  }

  /** Narrows the edits a client sent to MKV videos of the last scan of `tab`; past here each one may be written. */
  private audioVideos(tab: AudioApplyRequest['tab'], edits: AudioApplyRequest['edits']): AudioPlanVideo[] {
    if (edits.length === 0) throw new SessionError('bad-request', 'Chýba video, ktorého stopy sa majú zmeniť.')
    const scanned = this.scannedEpisodes(tab)
    const videos = edits.map((edit): AudioPlanVideo => {
      const found = scanned.get(edit.video.toLowerCase())
      if (found === undefined) throw new SessionError('unknown-source', `Video nie je v poslednom skene knižnice: ${edit.video}`)
      if (!MATROSKA_EXTENSIONS.has(extname(found.path).toLowerCase())) {
        throw new SessionError('bad-request', `Zvukové stopy sa dajú meniť iba v MKV: ${found.path}`)
      }
      const problem = audioEditProblem(edit)
      if (problem !== null) throw new SessionError('bad-request', `Zmena zvukových stôp sa nedá zapísať (${problem}): ${found.path}`)
      return { edit: { ...edit, video: found.path }, episode: found.episode }
    })
    if (new Set(videos.map(({ edit }) => edit.video)).size !== videos.length) {
      throw new SessionError('bad-request', 'Jedno video je v požiadavke viackrát.')
    }
    return videos
  }

  /** The videos of the last scan of `tab` by their lower-case path; a movie has no episode. */
  private scannedEpisodes(tab: AudioApplyRequest['tab']): Map<string, { path: string; episode: EpisodeRef | null }> {
    switch (tab) {
      case 'movies':
        return new Map(
          okNodes(this.lastScans.movies).flatMap((movie) => movie.videos.map(({ path }) => [path.toLowerCase(), { path, episode: null }] as const)),
        )
      case 'shows':
        return new Map(
          okNodes(this.lastScans.shows).flatMap((show) =>
            show.seasons.flatMap((season) =>
              season.episodes.map(({ videoPath: path, season: number, episode, episodeEnd }) => {
                const ref = { show: basename(show.directory), season: number, episode, episodeEnd }
                return [path.toLowerCase(), { path, episode: ref }] as const
              }),
            ),
          ),
        )
    }
  }

  private scannedImages(): Array<{ path: string; present: boolean }> {
    const movies = okNodes(this.lastScans.movies).flatMap((movie) => movie.images)
    const shows = okNodes(this.lastScans.shows).flatMap((show) => [
      ...show.images,
      ...show.seasons.flatMap((season) => [
        season.poster,
        ...(season.plexPoster === null ? [] : [season.plexPoster]),
        ...season.episodes.map((episode) => episode.thumb),
      ]),
    ])
    return [...movies, ...shows, ...this.replacedImages()]
  }

  private scannedVideo(video: string): { path: string; isEpisode: boolean } {
    const wanted = video.toLowerCase()
    const movies = okNodes(this.lastScans.movies).flatMap((movie) =>
      movie.videos.map(({ path }) => ({ path, isEpisode: false })),
    )
    const episodes = okNodes(this.lastScans.shows).flatMap((show) =>
      show.seasons.flatMap((season) => season.episodes.map((episode) => ({ path: episode.videoPath, isEpisode: true }))),
    )
    const found = [...movies, ...episodes].find((candidate) => candidate.path.toLowerCase() === wanted)
    if (found === undefined) throw new SessionError('unknown-source', `Video nie je v poslednom skene knižnice: ${video}`)
    return found
  }

  /** The path as scanned; a scan of a folder the settings no longer name does not count. */
  private scannedUnmatched(video: string, { unmatchedPath }: ResolvedConfig): string {
    const found = okNodes(this.lastScans.unmatched).find((node) => samePath(node.path, video) && isUnderPath(node.path, unmatchedPath))
    if (found === undefined) throw new SessionError('unknown-source', `Video nie je v poslednom skene nerozpoznaných: ${video}`)
    return found.path
  }

  private scannedNfoPaths(): string[] {
    const movies = okNodes(this.lastScans.movies).flatMap((movie) => movie.videos)
    const shows = okNodes(this.lastScans.shows)
    const episodes = shows.flatMap((show) => show.seasons.flatMap((season) => season.episodes))
    return [...movies, ...shows, ...episodes].flatMap((node) => (node.nfo.kind === 'missing' ? [] : [node.nfoPath]))
  }

  private replacedImages(): Array<{ path: string; present: boolean }> {
    return PLAN_SLOTS.flatMap((slot) => this.plans[slot]?.rows ?? [])
      .filter((row) => row.action === 'SaveArtwork' && isPlannedOverwrite(row))
      .map((row) => ({ path: row.destination, present: existsSync(row.destination) }))
  }

  private async logPaths(accepts: (path: string) => boolean): Promise<string[]> {
    return (await listRunLogs(await this.logsPath())).filter(accepts)
  }

  private async requireUndoableLog(logPath: string): Promise<void> {
    if (!(await this.logPaths(isUndoableLog)).includes(logPath)) {
      throw new SessionError('unknown-log', `Log nie je medzi logmi na vrátenie: ${logPath}`)
    }
  }

  private async logsPath(): Promise<string> {
    if (!configFileExists(this.options.configPath)) throw configMissing()
    return (await loadConfig(this.options.configPath)).logsPath
  }

  private activeLogs(): ActiveLogs {
    const { run } = this
    return {
      writing: run.kind === 'applying' ? run.logPath : null,
      undoing: run.kind === 'undoing' ? run.logPath : null,
    }
  }
}

function planItemsOf(plan: Plan): PlanItems {
  const { config } = plan
  return { mode: plan.mode, items: buildPlanItems(plan.rows, [config.moviesPath, config.tvShowsPath, config.unmatchedPath]) }
}

function revalidated(plan: Plan | null): Plan | null {
  return plan === null ? null : { ...plan, rows: revalidatePlanRows(plan.rows, existsSync) }
}

function isWriting(run: Run): boolean {
  return run.kind === 'applying' || run.kind === 'undoing'
}

/** Tells a TMDb that does not answer from a title it does not have. */
async function askTmdb<T>(ask: () => Promise<T>): Promise<T> {
  try {
    return await ask()
  } catch (error) {
    if (!(error instanceof TmdbNetworkError)) throw error
    throw new SessionError('tmdb-failed', error.message, { cause: error })
  }
}

function readStopped(): SessionError {
  return new SessionError('busy', 'Práve sa zapisuje do súborov, video sa teraz nedá čítať.')
}

function okNodes<Node>(scan: LibraryScanResult<Node> | null): Node[] {
  return scan?.kind === 'ok' ? scan.nodes : []
}

/** The TMDb id of an .nfo when it is a whole number; other id formats are left to the name search. */
function tmdbIdOf(nfo: NfoState): number | null {
  if (nfo.kind !== 'read' || nfo.ids.tmdb === undefined || !/^[1-9]\d*$/.test(nfo.ids.tmdb)) return null
  return Number(nfo.ids.tmdb)
}

function readTextOrNull(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function configFileExists(configPath: string): boolean {
  return statSync(configPath, { throwIfNoEntry: false })?.isFile() ?? false
}

function configMissing(): SessionError {
  return new SessionError('config-missing', 'Konfiguračný súbor neexistuje.')
}
