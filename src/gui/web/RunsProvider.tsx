import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { PlanSlot } from '../protocol.ts'
import type { FollowedRun } from './flow.ts'
import { useRun, type ApplyStart, type FollowedRunCallbacks, type RunCallbacks, type RunControls, type RunSpec, type UndoStart } from './useRun.ts'
import type { Workspace } from './useWorkspace.ts'

/** The run of every place that can show one. */
export type Runs = Record<'inbox' | 'movies' | 'shows' | 'undo', RunControls>

export interface RunsProviderProps {
  applyRuns: Workspace['applyRuns']
  undoRun: UndoStart | null
  callbacks: FollowedRunCallbacks
  children: ReactNode
}

const RunsContext = createContext<Runs | null>(null)

/** Follows the runs above the pages, so their events redraw only the readers of {@link useRuns}. */
export function RunsProvider({ applyRuns, undoRun, callbacks, children }: RunsProviderProps) {
  const callbacksOf = (run: FollowedRun): RunCallbacks => ({
    onFinished: () => callbacks.onFinished(run),
    onLost: () => callbacks.onLost(run),
    onError: (error) => callbacks.onError(run, error),
  })
  const inbox = useRun(useApplySpec('inbox', applyRuns.inbox), callbacksOf({ kind: 'inboxApply' }))
  const movies = useRun(useApplySpec('library', applyRuns.movies), callbacksOf({ kind: 'libraryApply', tab: 'movies' }))
  const shows = useRun(useApplySpec('library', applyRuns.shows), callbacksOf({ kind: 'libraryApply', tab: 'shows' }))
  const undoSpec = useMemo<RunSpec | null>(() => (undoRun === null ? null : { kind: 'undo', start: undoRun }), [undoRun])
  const undo = useRun(undoSpec, callbacksOf({ kind: 'undo' }))
  return <RunsContext.Provider value={{ inbox, movies, shows, undo }}>{children}</RunsContext.Provider>
}

export function useRuns(): Runs {
  const runs = useContext(RunsContext)
  if (runs === null) throw new Error('useRuns needs a RunsProvider above it.')
  return runs
}

function useApplySpec(slot: PlanSlot, start: ApplyStart | null): RunSpec | null {
  return useMemo(() => (start === null ? null : { kind: 'apply', slot, start }), [slot, start])
}
