import type { ApplyEvent, UndoEvent } from '../protocol.ts'
import { isRunActive, joinApply, joinUndo } from './api.ts'
import { delay, followToEnd, type Connect, type RunEnd } from './followRun.ts'
import { initialRunState, reduceApply, reduceUndo, type RunState } from './runState.ts'

/** The run to follow and the request that opens it: one that starts the run, or a join. */
export type RunConnection =
  | { kind: 'apply'; connect: Connect<ApplyEvent> }
  | { kind: 'undo'; connect: Connect<UndoEvent> }

export function joinConnection(kind: RunState['kind']): RunConnection {
  return kind === 'apply' ? { kind, connect: joinApply } : { kind, connect: joinUndo }
}

/** Follows an apply or undo run and keeps `update` fed with what its events add up to. */
export function followRunState(run: RunConnection, update: (change: (current: RunState) => RunState) => void): Promise<RunEnd> {
  const onConnect = () => update((current) => initialRunState(run.kind, current))
  switch (run.kind) {
    case 'apply':
      return followToEnd({
        connect: run.connect,
        join: joinApply,
        isActive: () => isRunActive((active) => active.kind === 'applying'),
        onConnect,
        onEvent: (event) => update((current) => reduceApply(current, event)),
        wait: delay,
      })
    case 'undo':
      return followToEnd({
        connect: run.connect,
        join: joinUndo,
        isActive: () => isRunActive((active) => active.kind === 'undoing'),
        onConnect,
        onEvent: (event) => update((current) => reduceUndo(current, event)),
        wait: delay,
      })
  }
}
