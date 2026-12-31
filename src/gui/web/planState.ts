import type { PlanItem } from '../../core/planItems.ts'
import type { PlanEvent } from '../protocol.ts'

export type PlanProgress = { done: number; total: number } | null

/** Where the making of a plan is. */
export type PlanState =
  | { kind: 'planning'; progress: PlanProgress }
  | { kind: 'ready'; items: PlanItem[] }
  | { kind: 'cancelled' }
  | { kind: 'error'; message: string }

export function planStateAfter(event: PlanEvent): PlanState {
  switch (event.type) {
    case 'progress':
      return { kind: 'planning', progress: { done: event.done, total: event.total } }
    case 'plan':
      return { kind: 'ready', items: event.items }
    case 'cancelled':
      return { kind: 'cancelled' }
    case 'error':
      return { kind: 'error', message: event.message }
  }
}
