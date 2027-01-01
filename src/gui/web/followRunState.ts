import { isRunActive, joinApply, joinUndo } from './api.ts'
import { delay, followToEnd, type RunEnd } from './followRun.ts'
import { initialRunState, reduceApply, reduceUndo, type RunState } from './runState.ts'

/** Follows the apply or undo run `id` and keeps `update` fed with what its events add up to. */
export function followRunState(kind: RunState['kind'], id: string, update: (change: (current: RunState) => RunState) => void): Promise<RunEnd> {
  const shared = {
    isActive: () => isRunActive((active) => active.id === id),
    onConnect: () => update((current) => initialRunState(kind, current)),
    wait: delay,
  }
  switch (kind) {
    case 'apply': {
      const join = joinApply(id)
      return followToEnd({ ...shared, connect: join, join, onEvent: (event) => update((current) => reduceApply(current, event)) })
    }
    case 'undo': {
      const join = joinUndo(id)
      return followToEnd({ ...shared, connect: join, join, onEvent: (event) => update((current) => reduceUndo(current, event)) })
    }
  }
}
