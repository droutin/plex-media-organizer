import type { PlanItem } from '../../core/planItems.ts'
import type { ControlState } from '../../core/runControl.ts'
import type { PlanEvent } from '../protocol.ts'
import { refreshSelection, type PlanSelection } from './tree.ts'

export type PlanProgress = { done: number; total: number } | null

/** Where the making of a plan is. */
export type PlanState =
  /** `runId` is what the plan is paused and cancelled by, null before its first event. */
  | { kind: 'planning'; runId: string | null; progress: PlanProgress; control: ControlState }
  | { kind: 'ready'; planId: string; items: PlanItem[] }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string }

/** `waiting`: another operation runs, the plan is made after it. */
export type InboxState = PlanState | { kind: 'waiting' }

/** The library plan from its making to its closing; what the user ticked lives as long as the plan. */
export type LibraryPlan =
  | Extract<PlanState, { kind: 'planning' }>
  | ({ kind: 'ready' | 'closing'; planId: string } & PlanSelection)
  | { kind: 'lost'; message: string }

export type LibraryPlanChange =
  | { type: 'selected'; selected: ReadonlySet<string> }
  | { type: 'reloaded'; planId: string; items: readonly PlanItem[] }
  | { type: 'closing' }
  | { type: 'closeRefused' }

/** A plan being made before its first event. */
export const PLANNING_STARTED: Extract<PlanState, { kind: 'planning' }> = { kind: 'planning', runId: null, progress: null, control: 'running' }

export function planStateAfter(state: PlanState, event: PlanEvent): PlanState {
  const planning = state.kind === 'planning' ? state : PLANNING_STARTED
  switch (event.type) {
    case 'started':
      return { ...planning, runId: event.runId }
    // lookups already sent still report progress after a pause
    case 'progress':
      return { ...planning, progress: { done: event.done, total: event.total } }
    case 'control':
      return { ...planning, control: event.state }
    case 'plan':
      return { kind: 'ready', planId: event.planId, items: event.items }
    case 'cancelled':
      return { kind: 'cancelled' }
    case 'error':
      return { kind: 'error', message: event.message }
  }
}

/** The choice in the source folder after its plan moved to `state`: it is about the videos, so it outlives the plan it was made in. */
export function inboxSelectionAfter(selection: PlanSelection, state: InboxState): PlanSelection {
  return state.kind === 'ready' ? refreshSelection(selection, state.items) : selection
}

/** The choice a run was confirmed with: everything but `excludedKeys`. */
export function selectionWithout(excludedKeys: readonly string[], items: readonly PlanItem[]): PlanSelection {
  return { items, selected: new Set(items.map((item) => item.key).filter((key) => !excludedKeys.includes(key))) }
}

/** The library plan at `state` of its making, everything ticked once it is ready; null when no plan came out. */
export function libraryPlanOf(state: PlanState): LibraryPlan | null {
  switch (state.kind) {
    case 'planning':
      return state
    case 'ready':
      return { kind: 'ready', planId: state.planId, ...selectionWithout([], state.items) }
    case 'cancelled':
    case 'error':
      return null
  }
}

/** Changes a plan under review; any other plan stays as it is. */
export function libraryPlanAfter(plan: LibraryPlan, change: LibraryPlanChange): LibraryPlan {
  if (plan.kind === 'planning' || plan.kind === 'lost') return plan
  switch (change.type) {
    case 'selected':
      return { ...plan, selected: change.selected }
    case 'reloaded':
      return { kind: plan.kind, planId: change.planId, ...refreshSelection(plan, change.items) }
    case 'closing':
      return { ...plan, kind: 'closing' }
    case 'closeRefused':
      return { ...plan, kind: 'ready' }
  }
}
