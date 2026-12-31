import type { ControlState } from '../../core/runControl.ts'
import type { StepActivity } from '../../core/types.ts'
import type { UndoRow } from '../../core/undoPlan.ts'
import type { ApplyEvent, PlanRowView, UndoEvent } from '../protocol.ts'
import { failedRows } from './runText.ts'

export type RunOutcome =
  | ({ kind: 'apply' } & Omit<Extract<ApplyEvent, { type: 'done' }>, 'type'>)
  | ({ kind: 'undo' } & Omit<Extract<UndoEvent, { type: 'done' }>, 'type'>)

/** What the events of an apply or undo run add up to. */
export interface RunState {
  kind: 'apply' | 'undo'
  /** Finished steps out of `total`. */
  index: number
  total: number
  /** The row being processed; an undo does not say which one it is. */
  currentRow: PlanRowView | null
  activity: StepActivity | null
  /** False once a paused run has finished the step it was in. */
  isStepRunning: boolean
  control: ControlState
  isFinishing: boolean
  recentRows: PlanRowView[]
  failed: PlanRowView[]
  recentUndoRows: UndoRow[]
  outcome: RunOutcome | null
}

const RECENT_ROW_COUNT = 8

export function initialRunState(kind: RunState['kind']): RunState {
  return {
    kind,
    index: 0,
    total: 0,
    currentRow: null,
    activity: null,
    isStepRunning: kind === 'undo',
    control: 'running',
    isFinishing: false,
    recentRows: [],
    failed: [],
    recentUndoRows: [],
    outcome: null,
  }
}

export function reduceApply(state: RunState, event: ApplyEvent): RunState {
  switch (event.type) {
    case 'step':
      return { ...state, index: event.index, total: event.total, currentRow: event.row, activity: null, isStepRunning: true }
    case 'activity':
      return { ...state, activity: event.activity }
    case 'row':
      if (event.isLeftOut) return { ...state, total: event.total }
      return {
        ...state,
        index: event.index + 1,
        total: event.total,
        currentRow: null,
        activity: null,
        isStepRunning: false,
        recentRows: [...state.recentRows, event.row].slice(-RECENT_ROW_COUNT),
        failed: [...state.failed, ...failedRows([event.row])],
      }
    case 'control':
      return { ...state, control: event.state }
    case 'finishing':
      return { ...state, isFinishing: true }
    case 'done': {
      const { type: _type, ...result } = event
      return { ...state, outcome: { kind: 'apply', ...result } }
    }
    case 'error':
      return state
  }
}

export function reduceUndo(state: RunState, event: UndoEvent): RunState {
  switch (event.type) {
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
      return { ...state, outcome: { kind: 'undo', ...result } }
    }
    case 'error':
      return state
  }
}
