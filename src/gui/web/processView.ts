import type { ControlState } from '../../core/runControl.ts'
import type { ProcessDetail, ProcessEntry, ProcessRun } from '../../core/runHistory.ts'
import type { PlanAction, RunMode } from '../../core/types.ts'
import type { UndoRow } from '../../core/undoPlan.ts'
import { undoRowPath } from '../../core/undoRowPath.ts'
import type { PreparedPlace, UndoPreview } from '../protocol.ts'
import { STEP_LABELS } from './labels.ts'
import type { PlanProgress } from './planState.ts'
import type { PlanColumn } from './planView.ts'
import type { RunState } from './runState.ts'
import {
  AUDIO_UNDO_REASON,
  columnCountLabel,
  fileCountLabel,
  fileName,
  isFew,
  isSameDay,
  leftBehindText,
  ofText,
  outOfLabel,
  planningProgress,
  ranText,
  RUN_STATUS_TEXTS,
  RUN_TITLES,
  runStatus,
  startedText,
  stoppedText,
  timeText,
  videoCountLabel,
  videoName,
  type RunSlot,
  type RunStatus,
} from './runText.ts'
import { ACTION_COLUMNS, COLUMN_LABELS, PLAN_COLUMNS, runView } from './runView.ts'

/** The one operation that goes on now. */
export type ProcessOperation =
  | { kind: 'apply'; slot: RunSlot; state: RunState }
  | { kind: 'undo'; state: RunState }
  | { kind: 'planning'; place: PreparedPlace; progress: PlanProgress; control: ControlState }

export type ProcessTone = 'active' | 'success' | 'danger' | 'muted'

export type ProcessIcon = RunStatus | 'interrupted' | 'undone'

export interface ProcessStatus {
  statusText: string
  tone: ProcessTone
  icon: ProcessIcon
}

/** The bar of a process with its numbers; all null when how far it got is not known. */
export interface ProcessProgress {
  bar: { value: number; max: number } | null
  countText: string | null
  percentText: string | null
}

export type UndoButton = { kind: 'enabled' } | { kind: 'disabled'; reason: string }

interface CardBase extends ProcessStatus, ProcessProgress {
  id: string
  title: string
  detail: string
}

export type RunningCard = CardBase & { kind: 'running'; operation: ProcessOperation['kind']; control: ControlState }

/** `undoButton` is null on a run that is already undone. */
export type FinishedCard = CardBase & { kind: 'finished'; logPath: string; undoButton: UndoButton | null }

export interface ProcessList {
  subtitle: string
  running: RunningCard | null
  finished: FinishedCard[]
}

export interface LabelledText {
  label: string
  text: string
}

export interface FinishedPanel extends ProcessStatus, ProcessProgress {
  title: string
  timeText: string
  /** Why a crashed run stopped. */
  error: string | null
  written: LabelledText[]
  problems: Array<{ file: string; step: string; reason: string }>
  /** Empty when the run left nothing, does not say or was undone. */
  leftBehind: string
  undone: {
    rows: LabelledText[]
    problems: Array<{ file: string; reason: string }>
    error: string | null
  } | null
}

export const UNDO_BUSY_REASON = 'Vrátiť sa dá, keď skončí to, čo práve beží.'
const TAGS_ONLY_REASON = 'Beh zapísal iba tagy, tie sa vrátiť nedajú.'
const UNREADABLE_REASON = 'Nedá sa prečítať, čo sa už z behu vrátilo. Skús to neskôr.'
const NOTHING_WRITTEN_REASON = 'Beh nezapísal nič, čo sa dá vrátiť.'

const UNDO_TITLES: Record<RunMode, string> = {
  Apply: 'Vrátiť usporiadanie',
  Tag: 'Vrátiť zápis metadát',
  Assign: 'Vrátiť priradenie',
  Audio: 'Vrátiť zvukové stopy',
}

const STATUS_TONES: Record<RunStatus, ProcessTone> = {
  running: 'active',
  paused: 'muted',
  stopping: 'muted',
  done: 'success',
  stopped: 'muted',
  failed: 'danger',
}

const NO_PROGRESS: ProcessProgress = { bar: null, countText: null, percentText: null }

// by any string, as the keys of a record read from the server are
const COLUMN_OF_ACTION: ReadonlyMap<string, PlanColumn | null> = new Map(Object.entries(ACTION_COLUMNS))

const STEP_PHRASES: Record<PlanAction, string> = {
  Move: 'presun',
  MoveUnmatched: 'presun do nerozpoznaných',
  MoveSidecar: 'presun titulkov',
  WriteTags: 'zápis tagov',
  WriteNfo: 'zápis NFO',
  SaveArtwork: 'ukladanie obrázka',
  EditAudio: 'zmena zvukových stôp',
  RemoveDirectory: 'odstránenie prázdneho priečinka',
  Skip: 'preskočenie',
  Review: 'preskočenie',
  None: 'bez zmeny',
}

/** The cards of the process page; `entries` come from the newest. */
export function processList(operation: ProcessOperation | null, entries: readonly ProcessEntry[], now: Date): ProcessList {
  const running = operation === null ? null : runningCard(operation)
  // making a plan writes nothing, so an undo does not have to wait for it
  const isBusy = running !== null && running.operation !== 'planning'
  const finished = entries.map((entry) => finishedCard(entry, isBusy, now))
  return { subtitle: processSubtitle(running === null ? 0 : 1, finished.length), running, finished }
}

/** The panel of a finished run. */
export function finishedPanel(entry: ProcessEntry, detail: ProcessDetail, now: Date): FinishedPanel {
  const { run, undo } = entry
  const slot = slotOf(entry.mode)
  return {
    title: RUN_TITLES[slot],
    timeText: timeLine(run, now),
    ...finishedStatus(entry),
    ...finishedProgress(run),
    error: run.kind === 'crashed' ? run.error : null,
    written: PLAN_COLUMNS.flatMap((column) => {
      const count = Object.entries(detail.written)
        .filter(([action]) => COLUMN_OF_ACTION.get(action) === column)
        .reduce((sum, [, steps]) => sum + steps, 0)
      return count === 0 ? [] : [{ label: COLUMN_LABELS[column], text: columnCountLabel(column, count) }]
    }),
    problems: detail.problems.map(({ file, action, reason }) => {
      const column = ACTION_COLUMNS[action]
      return { file: fileName(file), step: column === null ? STEP_LABELS[action] : COLUMN_LABELS[column], reason }
    }),
    leftBehind: undo?.kind === 'done' ? '' : leftBehindOf(run, slot),
    undone: undoneOf(undo),
  }
}

/** A file in the list of an undo: what happens to it, its name and where it is or goes. */
export function undoFile(row: UndoRow): { action: string; name: string; path: string } {
  switch (row.kind) {
    case 'move':
      return { action: 'Presunúť späť', name: fileName(row.destination), path: `${row.source} → ${row.destination}` }
    case 'delete':
      return { action: 'Zmazať', name: fileName(row.path), path: row.path }
    case 'restore':
      return { action: 'Obnoviť zo zálohy', name: fileName(row.target), path: row.target }
  }
}

/** What a running undo does, the "Čo sa robí" rows of its panel. */
export function undoWorkRows(counts: UndoPreview['counts']): LabelledText[] {
  const { videos, subtitles, deletes, restores, retainedTagWrites } = counts
  return [
    ...countRow('Presun späť', videos, videoCountLabel),
    ...countRow('Titulky späť', subtitles, fileCountLabel),
    ...countRow('Zmazanie', deletes, fileCountLabel),
    ...countRow('Obnovenie zo zálohy', restores, fileCountLabel),
    ...countRow('Tagy', retainedTagWrites, () => 'Ostanú v súboroch'),
  ]
}

/** What the dialog says while the undo has to wait for the operation that goes on. */
export function undoWaitText(operation: ProcessOperation | null): string {
  if (operation?.kind !== 'planning') return 'Náhľad sa načíta, keď skončí to, čo práve beží.'
  return operation.control === 'paused'
    ? 'Príprava plánu je pozastavená. Náhľad sa načíta, keď bude pokračovať a skončí, alebo keď ju zrušíš.'
    : 'Náhľad sa načíta, keď skončí príprava plánu.'
}

/** What the dialog asks before an undo. */
export function undoConfirm(mode: RunMode, counts: UndoPreview['counts']): { title: string; text: string; note: string } {
  const { videos, subtitles, deletes, restores, retainedTagWrites } = counts
  return {
    title: `${UNDO_TITLES[mode]}?`,
    text: [movedBackSentence(videos, subtitles), deletedSentence(deletes), restoredSentence(restores)].filter(Boolean).join(' '),
    note:
      retainedTagWrites === 0
        ? ''
        : `Tagy zapísané do ${retainedTagWrites} ${retainedTagWrites === 1 ? 'videa' : 'videí'} ostanú.`,
  }
}

function runningCard(operation: ProcessOperation): RunningCard | null {
  switch (operation.kind) {
    case 'apply':
      return operation.state.outcome === null ? applyCard(operation.slot, operation.state) : null
    case 'undo':
      return operation.state.outcome === null ? undoCard(operation.state) : null
    case 'planning':
      return planningCard(operation.progress, operation.control)
  }
}

function finishedCard(entry: ProcessEntry, isBusy: boolean, now: Date): FinishedCard {
  return {
    kind: 'finished',
    logPath: entry.logPath,
    undoButton: undoButtonOf(entry, isBusy),
    id: entry.logPath,
    title: RUN_TITLES[slotOf(entry.mode)],
    detail: finishedDetail(entry, now),
    ...finishedStatus(entry),
    ...finishedProgress(entry.run),
  }
}

function processSubtitle(running: number, finished: number): string {
  const word = finished === 1 ? 'skončený' : isFew(finished) ? 'skončené' : 'skončených'
  return [running > 0 ? `${running} beží` : '', finished > 0 ? `${finished} ${word}` : ''].filter(Boolean).join(', ')
}

function slotOf(mode: RunMode): RunSlot {
  switch (mode) {
    case 'Apply':
      return 'inbox'
    case 'Tag':
      return 'library'
    case 'Assign':
      return 'unmatched'
    case 'Audio':
      return 'audio'
  }
}

function timeLine(run: ProcessRun, now: Date): string {
  switch (run.kind) {
    case 'done':
    case 'stopped':
    case 'crashed':
      return ranText(run.startedAt, run.endedAt, now)
    case 'interrupted':
      return startedText(run.startedAt, now)
    case 'legacy':
      return dayText(new Date(run.endedAt), now)
  }
}

function finishedStatus({ run, undo, undoBlock }: ProcessEntry): ProcessStatus {
  if (undoBlock === 'undone') return { statusText: 'Vrátené', tone: 'muted', icon: 'undone' }
  // a running undo has its own card, this one still shows how the run ended
  if (undo === null || undo.kind === 'running') return runEndStatus(run)
  switch (undo.kind) {
    case 'done':
      return { statusText: 'Vrátené čiastočne', tone: 'danger', icon: 'failed' }
    case 'crashed':
    case 'interrupted':
      return { statusText: 'Vrátenie nedobehlo', tone: 'danger', icon: 'failed' }
  }
}

function finishedProgress(run: ProcessRun): ProcessProgress {
  if (run.kind !== 'done' && run.kind !== 'stopped') return NO_PROGRESS
  return progressOf(run.videosFinished, run.videosTotal, outOfLabel(run.videosFinished, run.videosTotal, 'video'))
}

function leftBehindOf(run: ProcessRun, slot: RunSlot): string {
  switch (run.kind) {
    case 'stopped':
      return stoppedText(run.videosFinished, run.videosTotal - run.videosFinished, slot)
    case 'done':
      return leftBehindText(run.leftOut, run.review, slot)
    // how many videos it got to is not on record
    case 'crashed':
    case 'interrupted':
    case 'legacy':
      return ''
  }
}

function undoneOf(undo: ProcessEntry['undo']): FinishedPanel['undone'] {
  if (undo === null) return null
  switch (undo.kind) {
    case 'done': {
      const { moved, deleted, restored, skipped } = undo.summary
      return {
        rows: [
          ...countRow('Vrátené', moved, fileCountLabel),
          ...countRow('Zmazané', deleted, fileCountLabel),
          ...countRow('Obnovené', restored, fileCountLabel),
          ...countRow('Preskočené', skipped, fileCountLabel),
        ],
        problems: undo.problems.map(({ path, reason }) => ({ file: fileName(path), reason })),
        error: null,
      }
    }
    case 'crashed':
      return { rows: [], problems: [], error: undo.error }
    case 'running':
    case 'interrupted':
      return null
  }
}

function countRow(label: string, count: number, text: (count: number) => string): LabelledText[] {
  return count === 0 ? [] : [{ label, text: text(count) }]
}

function movedBackSentence(videos: number, subtitles: number): string {
  const present = [
    ...(videos > 0 ? [{ count: videos, text: videoCountLabel(videos) }] : []),
    ...(subtitles > 0 ? [{ count: subtitles, text: subtitleCountLabel(subtitles) }] : []),
  ]
  const [first] = present
  if (first === undefined) return ''
  const verb = isFew(first.count) ? 'vrátia' : 'vráti'
  return `Na pôvodné miesto sa ${verb} ${present.map(({ text }) => text).join(' a ')}.`
}

function deletedSentence(files: number): string {
  if (files === 0) return ''
  const verb = isFew(files) ? 'Zmažú' : 'Zmaže'
  return `${verb} sa ${fileCountLabel(files)}, ${files === 1 ? 'ktorý' : 'ktoré'} beh vytvoril (NFO a obrázky).`
}

function restoredSentence(files: number): string {
  if (files === 0) return ''
  return `Zo zálohy sa ${isFew(files) ? 'obnovia' : 'obnoví'} ${fileCountLabel(files)}.`
}

function applyCard(slot: RunSlot, state: RunState): RunningCard {
  const view = runView(state)
  return {
    kind: 'running',
    operation: 'apply',
    control: state.control,
    id: 'running',
    title: RUN_TITLES[slot],
    detail: applyDetail(state, view.current?.key ?? null),
    ...statusOf(runStatus(state)),
    ...progressOf(view.videosDone, view.videosTotal, outOfLabel(view.videosDone, view.videosTotal, 'video')),
  }
}

function undoCard(state: RunState): RunningCard {
  const { index, total } = state
  return {
    kind: 'running',
    operation: 'undo',
    control: state.control,
    id: 'running',
    // the mode is unknown until the run says what it undoes
    title: state.undo === null ? 'Vrátiť beh' : UNDO_TITLES[state.undo.mode],
    detail: undoDetail(state.lastUndoRow),
    ...statusOf(runStatus(state)),
    ...progressOf(index, total, `${ofText(index, total)} ${total === 1 ? 'kroku' : 'krokov'}`),
  }
}

// an undo tells about a file only when it is done with it
function undoDetail(row: UndoRow | null): string {
  if (row === null) return ''
  const steps: Record<UndoRow['kind'], string> = { move: 'presun späť', delete: 'zmazanie', restore: 'obnovenie zo zálohy' }
  return `${fileName(undoRowPath(row))}, ${steps[row.kind]}`
}

function planningCard(progress: PlanProgress, control: ControlState): RunningCard {
  const statuses: Record<ControlState, RunStatus> = { running: 'running', paused: 'paused', cancelling: 'stopping' }
  return {
    kind: 'running',
    operation: 'planning',
    control,
    id: 'running',
    title: 'Príprava plánu',
    detail: planningProgress(progress, control).label,
    ...statusOf(statuses[control]),
    ...(progress === null
      ? NO_PROGRESS
      : progressOf(progress.done, progress.total, outOfLabel(progress.done, progress.total, 'title'))),
  }
}

function undoButtonOf({ undoBlock }: ProcessEntry, isBusy: boolean): UndoButton | null {
  switch (undoBlock) {
    case 'undone':
      return null
    case 'tagsOnly':
      return { kind: 'disabled', reason: TAGS_ONLY_REASON }
    case 'audio':
      return { kind: 'disabled', reason: AUDIO_UNDO_REASON }
    case 'nothing':
      return { kind: 'disabled', reason: NOTHING_WRITTEN_REASON }
    case 'unreadable':
      return { kind: 'disabled', reason: UNREADABLE_REASON }
    case null:
      return isBusy ? { kind: 'disabled', reason: UNDO_BUSY_REASON } : { kind: 'enabled' }
  }
}

function finishedDetail({ mode, run, undo }: ProcessEntry, now: Date): string {
  const when = dayText(new Date(run.kind === 'interrupted' ? run.startedAt : run.endedAt), now)
  if (run.kind !== 'stopped' || (undo !== null && undo.kind !== 'running')) return when
  const remaining = run.videosTotal - run.videosFinished
  if (remaining === 0) return when
  const where = { inbox: 'na pôvodnom mieste', library: 'bez zmeny', unmatched: 'na pôvodnom mieste', audio: 'bez zmeny' }[slotOf(mode)]
  return `${when}, ${videoCountLabel(remaining)} ${isFew(remaining) ? 'ostali' : 'ostalo'} ${where}`
}

// "Dnes o 14:32", "Včera o 20:11", "27. 12. o 18:05"
function dayText(at: Date, now: Date): string {
  const time = timeText(at)
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (isSameDay(at, now)) return `Dnes o ${time}`
  if (isSameDay(at, yesterday)) return `Včera o ${time}`
  const year = at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`
  return `${at.getDate()}. ${at.getMonth() + 1}.${year} o ${time}`
}

function runEndStatus(run: ProcessRun): ProcessStatus {
  switch (run.kind) {
    case 'done':
      return statusOf(run.failedSteps > 0 ? 'failed' : 'done')
    case 'stopped':
      return statusOf('stopped')
    case 'legacy':
      return statusOf(run.isStopped ? 'stopped' : run.failedSteps > 0 ? 'failed' : 'done')
    case 'crashed':
      return { statusText: 'Zlyhalo', tone: 'danger', icon: 'failed' }
    case 'interrupted':
      return { statusText: 'Prerušené', tone: 'muted', icon: 'interrupted' }
  }
}

function progressOf(value: number, max: number, countText: string): ProcessProgress {
  if (max === 0) return NO_PROGRESS
  // rounded down, so 100 % means everything
  return { bar: { value, max }, countText, percentText: `${Math.floor((value / max) * 100)} %` }
}

function subtitleCountLabel(count: number): string {
  if (count === 1) return '1 titulok'
  return `${count} ${isFew(count) ? 'titulky' : 'titulkov'}`
}

// "The Mentalist S01E11, zápis tagov"; between two steps only the video stays.
function applyDetail(state: RunState, currentKey: string | null): string {
  if (state.isFinishing) return 'Upratovanie a ukladanie logu'
  const key = state.currentItemKey ?? currentKey
  const item = state.items.find((candidate) => candidate.key === key)
  const name = item === undefined ? '' : videoName(item)
  const step = state.currentRow === null || !state.isStepRunning ? '' : STEP_PHRASES[state.currentRow.action]
  return [name, step].filter(Boolean).join(', ')
}

function statusOf(status: RunStatus): ProcessStatus {
  return { statusText: RUN_STATUS_TEXTS[status].label, tone: STATUS_TONES[status], icon: status }
}

