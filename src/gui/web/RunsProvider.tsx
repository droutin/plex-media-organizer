import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import type { PreparedSlot } from '../protocol.ts'
import type { FollowedRun, Tab } from './flow.ts'
import { useRun, type ApplyStart, type AudioStart, type FollowedRunCallbacks, type RunCallbacks, type RunControls, type RunSpec, type UndoStart } from './useRun.ts'
import type { ResultLogs, Workspace } from './useWorkspace.ts'

/** The run of every place that can show one. */
export type Runs = Record<Tab | 'audio' | 'undo', RunControls>

export interface RunsProviderProps {
  applyRuns: Workspace['applyRuns']
  audioRun: AudioStart | null
  undoRun: UndoStart | null
  callbacks: FollowedRunCallbacks
  /** Called once an undo has its result, or ended unseen; `undone` is null when its log is not known. */
  onUndoEnded: (undone: string | null, results: ResultLogs) => void
  children: ReactNode
}

const RunsContext = createContext<Runs | null>(null)

/** Follows the runs above the pages, so their events redraw only the readers of {@link useRuns}. */
export function RunsProvider({ applyRuns, audioRun, undoRun, callbacks, onUndoEnded, children }: RunsProviderProps) {
  const callbacksOf = (run: FollowedRun): RunCallbacks => ({
    onFinished: () => callbacks.onFinished(run),
    onLost: () => callbacks.onLost(run),
    onError: (error) => callbacks.onError(run, error),
  })
  const inbox = useRun(useApplySpec('inbox', applyRuns.inbox), callbacksOf({ kind: 'inboxApply' }))
  const movies = useRun(useApplySpec('library', applyRuns.movies), callbacksOf({ kind: 'libraryApply', tab: 'movies' }))
  const shows = useRun(useApplySpec('library', applyRuns.shows), callbacksOf({ kind: 'libraryApply', tab: 'shows' }))
  // without a run nothing calls back, so the tab in its place does not matter
  const assignRun = applyRuns.unmatched
  const assignSpec = useMemo<RunSpec | null>(() => (assignRun === null ? null : { kind: 'assign', start: assignRun }), [assignRun])
  const assignTab = assignRun?.tab ?? 'movies'
  const unmatched = useRun(assignSpec, callbacksOf({ kind: 'assignApply', tab: assignTab }))
  const audioSpec = useMemo<RunSpec | null>(() => (audioRun === null ? null : { kind: 'audio', start: audioRun }), [audioRun])
  const audio = useRun(audioSpec, callbacksOf({ kind: 'audioApply' }))
  const undoSpec = useMemo<RunSpec | null>(() => (undoRun === null ? null : { kind: 'undo', start: undoRun }), [undoRun])
  const undo = useRun(undoSpec, callbacksOf({ kind: 'undo' }))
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

function useApplySpec(slot: PreparedSlot, start: ApplyStart | null): RunSpec | null {
  return useMemo(() => (start === null ? null : { kind: 'apply', slot, start }), [slot, start])
}
