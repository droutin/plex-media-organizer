import { createContext, useContext, useEffect, type ReactNode } from 'react'
import type { FollowedRun, PlaceKey } from './flow.ts'
import { useRun, type FollowedRunCallbacks, type RunCallbacks, type RunControls } from './useRun.ts'
import type { ResultLogs, Workspace } from './useWorkspace.ts'

/** The run of every place that can show one. */
export type Runs = Record<PlaceKey, RunControls>

export interface RunsProviderProps {
  applyRuns: Workspace['applyRuns']
  audioRun: Workspace['audioRun']
  undoRun: Workspace['undoRun']
  callbacks: FollowedRunCallbacks
  /** Called once an undo has its result, or ended unseen; `undone` is null when its log is not known. */
  onUndoEnded: (undone: string | null, results: ResultLogs) => void
  children: ReactNode
}

const RunsContext = createContext<Runs | null>(null)

/** Follows the runs above the pages, so their events redraw only the readers of {@link useRuns}. */
export function RunsProvider({ applyRuns, audioRun, undoRun, callbacks, onUndoEnded, children }: RunsProviderProps) {
  const callbacksOf = (run: FollowedRun): RunCallbacks => ({
    onFinished: (id) => callbacks.onFinished(run, id),
    onLost: (id) => callbacks.onLost(run, id),
    onError: (id, error) => callbacks.onError(run, id, error),
    onRemoved: () => callbacks.onRemoved(run),
  })
  const inbox = useRun('apply', applyRuns.inbox?.id ?? null, callbacksOf({ kind: 'inboxApply' }))
  const movies = useRun('apply', applyRuns.movies?.id ?? null, callbacksOf({ kind: 'libraryApply', tab: 'movies' }))
  const shows = useRun('apply', applyRuns.shows?.id ?? null, callbacksOf({ kind: 'libraryApply', tab: 'shows' }))
  const assignRun = applyRuns.unmatched
  // without a run nothing calls back, so the tab in its place does not matter
  const unmatched = useRun('apply', assignRun?.id ?? null, callbacksOf({ kind: 'assignApply', tab: assignRun?.tab ?? 'movies' }))
  const audio = useRun('apply', audioRun?.id ?? null, callbacksOf({ kind: 'audioApply' }))
  const undo = useRun('undo', undoRun?.id ?? null, callbacksOf({ kind: 'undo' }))
  const isUndoOver = undo.state.outcome !== null || undo.hasEndedUnseen
  useEffect(() => {
    if (!isUndoOver) return
    onUndoEnded(undo.state.undo?.logPath ?? null, {
      inbox: resultLog(inbox),
      movies: resultLog(movies),
      shows: resultLog(shows),
      unmatched: resultLog(unmatched),
    })
  }, [isUndoOver])
  return <RunsContext.Provider value={{ inbox, movies, shows, unmatched, audio, undo }}>{children}</RunsContext.Provider>
}

export function useRuns(): Runs {
  const runs = useContext(RunsContext)
  if (runs === null) throw new Error('useRuns needs a RunsProvider above it.')
  return runs
}

function resultLog({ state }: RunControls): string | null {
  return state.outcome?.kind === 'apply' ? state.outcome.logPath : null
}
