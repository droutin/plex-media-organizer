import type { PlanItem } from '../../core/planItems.ts'
import type { ControlState } from '../../core/runControl.ts'
import type { StepActivity } from '../../core/types.ts'
import type { UndoRow } from '../../core/undoPlan.ts'
import type { ApplyEvent, PlanRowView, UndoEvent } from '../protocol.ts'
import { failedRows } from './runText.ts'

export type RunOutcome =
  | ({ kind: 'apply' } & Omit<Extract<ApplyEvent, { type: 'done' }>, 'type'>)
  | ({ kind: 'undo' } & Omit<Extract<UndoEvent, { type: 'done' }>, 'type'>)

/** A row of an apply run with the key of its plan item. */
export interface ItemRow {
  itemKey: string
  row: PlanRowView
  /** True for a row a stopped run never started. */
  isLeftOut: boolean
}

/** What the events of an apply or undo run add up to. */
export interface RunState {
  kind: 'apply' | 'undo'
  /** What an undo run works on; null on an apply run. */
  undo: Pick<Extract<UndoEvent, { type: 'started' }>, 'mode' | 'logPath' | 'counts'> | null
  /** Finished steps out of `total`. */
  index: number
  total: number
  /** The row being processed; an undo does not say which one it is. */
  currentRow: PlanRowView | null
  /** The plan item of `currentRow`. */
  currentItemKey: string | null
  activity: StepActivity | null
  /** False once a paused run has finished the step it was in. */
  isStepRunning: boolean
  control: ControlState
  isFinishing: boolean
  failed: PlanRowView[]
  recentUndoRows: UndoRow[]
  outcome: RunOutcome | null
  /** ISO UTC times. */
  startedAt: string | null
  endedAt: string | null
  items: PlanItem[]
  excludedKeys: string[]
  /** Every row of an apply run that is over, left out ones included. */
  itemRows: ItemRow[]
}

const RECENT_ROW_COUNT = 8

/** `last` is what a connection that replays the run keeps until the run says it again. */
export function initialRunState(kind: RunState['kind'], last?: RunState): RunState {
  return {
    kind,
    undo: last?.undo ?? null,
    index: 0,
    total: 0,
    currentRow: null,
    currentItemKey: null,
    activity: null,
    isStepRunning: kind === 'undo',
    control: 'running',
    isFinishing: false,
    failed: [],
    recentUndoRows: [],
    outcome: null,
    startedAt: last?.startedAt ?? null,
    endedAt: null,
    items: last?.items ?? [],
    excludedKeys: last?.excludedKeys ?? [],
    itemRows: [],
  }
}

export function reduceApply(state: RunState, event: ApplyEvent): RunState {
  switch (event.type) {
    case 'started': {
      const { startedAt, items, excludedKeys } = event
      return { ...state, startedAt, items, excludedKeys }
    }
    case 'step': {
      const { index, total, row, itemKey } = event
      return { ...state, index, total, currentRow: row, currentItemKey: itemKey, activity: null, isStepRunning: true }
    }
    case 'activity':
      return { ...state, activity: event.activity }
    case 'row': {
      const { itemKey, row, isLeftOut } = event
      const itemRows = [...state.itemRows, { itemKey, row, isLeftOut }]
      if (isLeftOut) return { ...state, total: event.total, itemRows }
      return {
        ...state,
        index: event.index + 1,
        total: event.total,
        currentRow: null,
        currentItemKey: null,
        activity: null,
        isStepRunning: false,
        failed: [...state.failed, ...failedRows([row])],
        itemRows,
      }
    }
    case 'control':
      return { ...state, control: event.state }
    case 'finishing':
      return { ...state, isFinishing: true }
    case 'done': {
      const { type: _type, ...result } = event
      return { ...state, endedAt: result.endedAt, outcome: { kind: 'apply', ...result } }
    }
    case 'error':
      return state
  }
}

export function reduceUndo(state: RunState, event: UndoEvent): RunState {
  switch (event.type) {
    case 'started': {
      const { startedAt, mode, logPath, counts } = event
      const total = counts.moves + counts.deletes + counts.restores
      return { ...state, startedAt, total, undo: { mode, logPath, counts } }
    }
    case 'row':
      if (event.isLeftOut) return { ...state, total: event.total }
      return {
        ...state,
        index: event.index + 1,
        total: event.total,
        // an undo starts its next step at once unless it is paused
        isStepRunning: state.control !== 'paused',
        recentUndoRows: [...state.recentUndoRows, event.row].slice(-RECENT_ROW_COUNT),
      }
    case 'control':
      return { ...state, control: event.state, isStepRunning: state.isStepRunning || event.state !== 'paused' }
    case 'done': {
      const { type: _type, ...result } = event
      return { ...state, endedAt: result.endedAt, outcome: { kind: 'undo', ...result } }
    }
    case 'error':
      return state
  }
}
