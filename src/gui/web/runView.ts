import { canExclude, isVideoItem } from '../../core/planSummary.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus, StepActivity } from '../../core/types.ts'
import type { PreparedSlot } from '../protocol.ts'
import { RUNNING_STEP_LABELS } from './labels.ts'
import type { CellState, ItemState, PlanColumn } from './planView.ts'
import type { ItemRow, RunState } from './runState.ts'
import { isItemExcluded, runPhase, showName } from './runText.ts'

export const PLAN_COLUMNS: readonly PlanColumn[] = ['move', 'sidecar', 'tags', 'nfo', 'artwork', 'audio']

export const COLUMN_LABELS: Record<PlanColumn, string> = {
  move: 'Presun',
  sidecar: 'Titulky',
  tags: 'Tagy',
  nfo: 'NFO',
  artwork: 'Obrázky',
  audio: 'Zvukové stopy',
}

export const ACTION_COLUMNS: Record<PlanAction, PlanColumn | null> = {
  Move: 'move',
  MoveUnmatched: 'move',
  MoveSidecar: 'sidecar',
  WriteTags: 'tags',
  WriteNfo: 'nfo',
  SaveArtwork: 'artwork',
  EditAudio: 'audio',
  RemoveDirectory: null,
  Skip: null,
  Review: null,
  None: null,
}

const WRITTEN_STATUSES: ReadonlySet<PlanStatus> = new Set<PlanStatus>(['Moved', 'Written'])
const RECENT_COUNT = 4

/** The columns of a plan table. No plan changes audio tracks. The library moves nothing, so there a column with no planned step is hidden. */
export function visibleColumns(slot: PreparedSlot, items: readonly PlanItem[]): readonly PlanColumn[] {
  switch (slot) {
    case 'inbox':
      return PLAN_COLUMNS.filter((column) => column !== 'audio')
    case 'library': {
      const used = new Set(items.flatMap((item) => item.steps.map((step) => ACTION_COLUMNS[step.action])))
      return PLAN_COLUMNS.filter((column) => used.has(column))
    }
  }
}

export interface ItemProgress {
  cells: Record<PlanColumn, CellState>
  state: ItemState
  /** The server's reason of the item's first failed row, otherwise the plan's. */
  reason: string
}

export interface CurrentStep {
  label: string
  state: CellState
  text: string
}

export interface RunView {
  videosDone: number
  videosTotal: number
  /** The video in work; a paused run keeps it until its last step. */
  current: { key: string; label: string; steps: CurrentStep[] } | null
  /** Videos done, the latest first. */
  recent: Array<{ key: string; label: string }>
  failed: Array<{ key: string; label: string; step: string; reason: string }>
  /** Files each column has written. */
  written: Record<PlanColumn, number>
}

export function emptyCells(): Record<PlanColumn, CellState> {
  return { move: 'none', sidecar: 'none', tags: 'none', nfo: 'none', artwork: 'none', audio: 'none' }
}

/** An item as the plan has it, before any of its steps ran. */
export function plannedProgress(item: PlanItem, isLeftOut: boolean): ItemProgress {
  const cells = emptyCells()
  const { reason } = item
  if (isLeftOut) return { cells, state: 'leftOut', reason }
  for (const step of item.steps) {
    const column = ACTION_COLUMNS[step.action]
    if (column !== null) cells[column] = 'planned'
  }
  return { cells, state: plannedState(item), reason }
}

function plannedState(item: PlanItem): ItemState {
  if (item.status === 'NeedsReview' || item.status === 'Conflict') return 'review'
  if (item.status === 'Failed') return 'failed'
  return canExclude(item) ? 'planned' : 'unchanged'
}

/** Each item of the run by its key. */
export function itemProgress(run: RunState): Map<string, ItemProgress> {
  const excluded = new Set(run.excludedKeys)
  const rowsByItem = Map.groupBy(run.itemRows, (entry) => entry.itemKey)
  const lastVideo = lastVideoKey(run)
  return new Map(
    run.items.map((item) => {
      const isLeftOut = canExclude(item) && isItemExcluded(item, excluded)
      if (isLeftOut || !canExclude(item)) return [item.key, plannedProgress(item, isLeftOut)]
      return [item.key, progressOf(run, item, rowsByItem.get(item.key) ?? [], lastVideo)]
    }),
  )
}

function progressOf(run: RunState, item: PlanItem, entries: readonly ItemRow[], lastVideo: string | null): ItemProgress {
  const rows = entries.filter((entry) => !entry.isLeftOut).map((entry) => entry.row)
  const isOver = run.outcome !== null
  const isActive = !isOver && !run.isFinishing && (item.key === run.currentItemKey || item.key === lastVideo)
  // the run has moved on to another video, so what this one has not written will not come
  const isPassed = isVideoItem(item) && rows.length > 0 && item.key !== lastVideo
  const cells = emptyCells()
  for (const column of PLAN_COLUMNS) {
    const planned = item.steps.filter((step) => ACTION_COLUMNS[step.action] === column).reduce((sum, step) => sum + step.count, 0)
    if (planned === 0) continue
    const inColumn = rows.filter((row) => ACTION_COLUMNS[row.action] === column)
    const written = inColumn.filter((row) => WRITTEN_STATUSES.has(row.status)).length
    const isRunning =
      item.key === run.currentItemKey && run.isStepRunning && run.currentRow !== null && ACTION_COLUMNS[run.currentRow.action] === column
    const isStopped = entries.some((entry) => entry.isLeftOut && ACTION_COLUMNS[entry.row.action] === column)
    if (inColumn.some((row) => row.status === 'Failed')) cells[column] = 'failed'
    else if (isRunning) cells[column] = 'running'
    else if (written >= planned) cells[column] = 'done'
    else if (isStopped || !(isOver || isPassed)) cells[column] = 'planned'
    else cells[column] = written > 0 ? 'done' : 'none'
  }
  const failure = rows.find((row) => row.status === 'Failed')
  const reason = failure?.reason ?? item.reason
  const values = Object.values(cells)
  const state = ((): ItemState => {
    if (failure) return 'failed'
    if (values.includes('running') || values.includes('planned')) {
      if (isOver) return 'planned'
      return isActive && runPhase(run) !== 'paused' ? 'running' : 'waiting'
    }
    // a conflict the plan did not have arose during the run
    if (item.status !== 'Conflict' && rows.some((row) => row.status === 'Conflict')) return 'review'
    return values.includes('done') ? 'done' : 'unchanged'
  })()
  return { cells, state, reason }
}

// The video of the latest step; steps of shared folders come between the steps of one video.
function lastVideoKey(run: RunState): string | null {
  const videos = new Set(run.items.filter(isVideoItem).map((item) => item.key))
  const keys = [...run.itemRows.filter((entry) => !entry.isLeftOut).map((entry) => entry.itemKey), run.currentItemKey]
  return keys.findLast((key) => key !== null && videos.has(key)) ?? null
}

export function runView(run: RunState): RunView {
  const progress = itemProgress(run)
  const videos = run.items.filter((item) => isVideoItem(item) && canExclude(item) && progress.get(item.key)?.state !== 'leftOut')
  const isUnfinished = (item: PlanItem) => Object.values(progress.get(item.key)!.cells).some((cell) => cell === 'planned' || cell === 'running')
  const lastRow = new Map(run.itemRows.flatMap((entry, index) => (entry.isLeftOut ? [] : [[entry.itemKey, index] as const])))
  const written = { move: 0, sidecar: 0, tags: 0, nfo: 0, artwork: 0, audio: 0 }
  for (const { row } of run.itemRows) {
    const column = ACTION_COLUMNS[row.action]
    if (column !== null && WRITTEN_STATUSES.has(row.status)) written[column] += 1
  }
  return {
    videosDone: videos.filter((item) => !isUnfinished(item)).length,
    videosTotal: videos.length,
    current: currentOf(run, progress, isUnfinished),
    recent: videos
      .filter((item) => progress.get(item.key)!.state === 'done')
      .sort((a, b) => (lastRow.get(b.key) ?? 0) - (lastRow.get(a.key) ?? 0))
      .slice(0, RECENT_COUNT)
      .map((item) => ({ key: item.key, label: videoLabel(item) })),
    failed: run.items.flatMap((item) => {
      const failure = run.itemRows.find((entry) => entry.itemKey === item.key && !entry.isLeftOut && entry.row.status === 'Failed')
      if (!failure) return []
      const column = ACTION_COLUMNS[failure.row.action]
      return [{ key: item.key, label: videoLabel(item), step: column === null ? '' : COLUMN_LABELS[column], reason: failure.row.reason }]
    }),
    written,
  }
}

function currentOf(
  run: RunState,
  progress: ReadonlyMap<string, ItemProgress>,
  isUnfinished: (item: PlanItem) => boolean,
): RunView['current'] {
  if (run.outcome !== null || run.isFinishing) return null
  const byKey = new Map(run.items.map((item) => [item.key, item]))
  const item = [lastVideoKey(run), run.currentItemKey]
    .map((key) => (key === null ? undefined : byKey.get(key)))
    .find((candidate) => candidate !== undefined && isUnfinished(candidate))
  if (!item) return null
  const { cells } = progress.get(item.key)!
  const planned = new Set(item.steps.map((step) => ACTION_COLUMNS[step.action]))
  return {
    key: item.key,
    label: videoLabel(item),
    steps: PLAN_COLUMNS.filter((column) => planned.has(column)).flatMap((column) =>
      column === 'audio' ? audioSteps(run) : [{ label: COLUMN_LABELS[column], state: cells[column], text: stepStateText(run, cells[column]) }],
    ),
  }
}

const REMOVAL_STEPS = ['Prepísať video bez stopy', 'Skontrolovať nové video', 'Vymeniť súbor']
const STEP_RUNS_TEXT = 'Prebieha'
const WAITING_TEXT = 'Čakám, kým iný program uvoľní súbor'

/** The parts of the one step that changes audio tracks; none before it starts, as only its row says what it changes. */
function audioSteps({ currentRow, activity }: RunState): CurrentStep[] {
  const edit = currentRow?.audioEdit
  if (edit === undefined) return []
  if (edit.removedIds.length === 0) return [{ label: 'Zmeniť hlavnú stopu', state: 'running', text: STEP_RUNS_TEXT }]
  const { position, text } = removalStep(activity)
  return REMOVAL_STEPS.map((label, index) => {
    if (index < position) return { label, state: 'done', text: 'Hotové' }
    return index === position ? { label, state: 'running', text } : { label, state: 'planned', text: 'Čaká' }
  })
}

/** Which of {@link REMOVAL_STEPS} goes on. */
function removalStep(activity: StepActivity | null): { position: number; text: string } {
  switch (activity?.kind) {
    case undefined:
      return { position: 0, text: STEP_RUNS_TEXT }
    case 'rewriting':
      return { position: 0, text: `${activity.percent} %` }
    case 'checking':
      return { position: 1, text: STEP_RUNS_TEXT }
    case 'replacing':
      return { position: 2, text: STEP_RUNS_TEXT }
    case 'waitingForFile':
      return { position: 2, text: WAITING_TEXT }
  }
}

function stepStateText(run: RunState, state: CellState): string {
  switch (state) {
    case 'planned':
      return 'Čaká'
    case 'done':
      return 'Hotové'
    case 'failed':
      return 'Zlyhalo'
    case 'none':
      return 'Preskočené'
    case 'running':
      break
  }
  switch (run.activity?.kind) {
    case 'rewriting':
      return `Prepisujem súbor, ${run.activity.percent} %`
    case 'checking':
      return 'Kontrolujem nové video'
    case 'replacing':
      return 'Nahrádzam pôvodné video'
    case 'waitingForFile':
      return WAITING_TEXT
    case undefined:
      return run.currentRow === null ? '' : RUNNING_STEP_LABELS[run.currentRow.action]
  }
}

// "The Mentalist E11" for an episode of the show folder "The Mentalist (2008)".
function videoLabel(item: PlanItem): string {
  const { episode } = item
  if (episode === null) return item.title
  return `${showName(episode.show)} E${String(episode.episode).padStart(2, '0')}`
}
