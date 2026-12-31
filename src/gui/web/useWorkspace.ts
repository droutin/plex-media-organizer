import { useCallback, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import type { LibraryScanResult, UnmatchedNode } from '../../core/library/libraryTypes.ts'
import type { PlanItem } from '../../core/planItems.ts'
import { ApiError, closePlan, fetchPlanItems, scanLibrary, startInboxPlan, startLibraryPlan, streamError } from './api.ts'
import { startSequence, tabsTouchedBy, type Tab, type TabStatus } from './flow.ts'
import { moviesView, showsView, type LibraryView } from './libraryRows.ts'
import type { LibraryPlanRequest, PlanOutputs } from '../protocol.ts'

export type PlanProgress = { done: number; total: number } | null

export type InboxState =
  | { kind: 'planning'; progress: PlanProgress }
  | { kind: 'ready'; items: PlanItem[] }
  | { kind: 'error'; message: string }

export type ScanState<View> =
  | { kind: 'scanning' }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; count: number; view: View; warnings: Array<{ path: string; reason: string }> }

/** The one library plan the session holds, and the tab that asked for it. */
export interface LibraryPlanState {
  tab: 'movies' | 'shows'
  overwrite: LibraryPlanRequest['overwrite']
  plan: { kind: 'planning'; progress: PlanProgress } | { kind: 'ready'; items: PlanItem[] }
}

type Run = Parameters<typeof tabsTouchedBy>[0]

export type Workspace = ReturnType<typeof useWorkspace>

const unmatchedView = (nodes: UnmatchedNode[]) => nodes
const loadMovies = () => scanLibrary('movies')
const loadShows = () => scanLibrary('shows')
const loadUnmatched = () => scanLibrary('unmatched')

/** The Not Sorted plan, the three library scans and the library plan, with the actions that move them. */
export function useWorkspace(onError: (error: unknown) => void) {
  const [inbox, setInbox] = useState<InboxState>({ kind: 'planning', progress: null })
  const [libraryPlan, setLibraryPlan] = useState<LibraryPlanState | null>(null)
  const [lastOutputs, setLastOutputs] = useState<PlanOutputs | null>(null)
  const movies = useScan(loadMovies, moviesView)
  const shows = useScan(loadShows, showsView)
  const unmatched = useScan(loadUnmatched, unmatchedView)
  const inboxReady = useRef(false)
  inboxReady.current = inbox.kind === 'ready'
  const openLibraryPlan = useRef<LibraryPlanState | null>(null)
  openLibraryPlan.current = libraryPlan

  const planInbox = useCallback((refresh: boolean) => {
    setInbox({ kind: 'planning', progress: null })
    startInboxPlan(refresh, (event) => {
      switch (event.type) {
        case 'progress':
          setInbox({ kind: 'planning', progress: { done: event.done, total: event.total } })
          break
        case 'plan':
          setInbox({ kind: 'ready', items: event.items })
          break
        case 'cancelled':
          setInbox({ kind: 'error', message: 'Príprava plánu bola zrušená.' })
          break
        case 'error':
          throw streamError(event)
      }
    }).catch((error: unknown) => setInbox({ kind: 'error', message: errorMessage(error) }))
  }, [])

  const rescan = useMemo(
    () => ({ movies: movies.rescan, shows: shows.rescan, unmatched: unmatched.rescan }),
    [movies.rescan, shows.rescan, unmatched.rescan],
  )

  const start = useCallback(() => {
    setLibraryPlan(null)
    for (const step of startSequence()) {
      switch (step.kind) {
        case 'inboxPlan':
          planInbox(false)
          break
        case 'scan':
          rescan[step.tab]()
          break
      }
    }
  }, [planInbox, rescan])

  const planLibrary = useCallback(
    (tab: LibraryPlanState['tab'], request: LibraryPlanRequest) => {
      setLastOutputs(request.outputs)
      setLibraryPlan({ tab, overwrite: request.overwrite, plan: { kind: 'planning', progress: null } })
      startLibraryPlan(request, (event) => {
        switch (event.type) {
          case 'progress':
            setLibraryPlan({ tab, overwrite: request.overwrite, plan: { kind: 'planning', progress: { done: event.done, total: event.total } } })
            break
          case 'plan':
            setLibraryPlan({ tab, overwrite: request.overwrite, plan: { kind: 'ready', items: event.items } })
            break
          case 'cancelled':
            setLibraryPlan(null)
            break
          case 'error':
            throw streamError(event)
        }
      }).catch((error: unknown) => {
        setLibraryPlan(null)
        onError(error)
      })
    },
    [onError],
  )

  const cancelLibraryPlan = useCallback(async () => {
    try {
      await closePlan('library')
      setLibraryPlan(null)
    } catch (error) {
      onError(error)
    }
  }, [onError])

  const refreshAfter = useCallback(
    (run: Run) => {
      for (const tab of tabsTouchedBy(run)) {
        if (tab === 'inbox') planInbox(false)
        else rescan[tab]()
      }
      if (run.kind === 'libraryApply') {
        setLibraryPlan(null)
        if (inboxReady.current) {
          fetchPlanItems('inbox').then(({ items }) => setInbox({ kind: 'ready', items }), onError)
        }
        return
      }
      const open = openLibraryPlan.current
      if (open?.plan.kind !== 'ready') return
      fetchPlanItems('library').then(
        ({ items }) => setLibraryPlan({ ...open, plan: { kind: 'ready', items } }),
        (error: unknown) => {
          setLibraryPlan(null)
          onError(error instanceof ApiError && error.code === 'wrong-state' ? new Error('Plán knižnice sa zrušil, lebo sa súbory zmenili.') : error)
        },
      )
    },
    [planInbox, rescan, onError],
  )

  return { inbox, movies: movies.state, shows: shows.state, unmatched: unmatched.state, libraryPlan, lastOutputs, rescan, start, planInbox, planLibrary, cancelLibraryPlan, refreshAfter }
}

export function tabStatusOf(tab: Tab, workspace: Pick<Workspace, 'inbox' | 'movies' | 'shows' | 'unmatched'>): TabStatus {
  switch (tab) {
    case 'inbox':
      return inboxStatus(workspace.inbox)
    case 'movies':
    case 'shows':
    case 'unmatched':
      return scanStatus(workspace[tab])
  }
}

function inboxStatus(state: InboxState): TabStatus {
  switch (state.kind) {
    case 'planning':
      return { kind: 'busy' }
    case 'error':
      return { kind: 'error', reason: state.message }
    case 'ready':
      return { kind: 'ready', count: state.items.length }
  }
}

function scanStatus(state: ScanState<unknown>): TabStatus {
  switch (state.kind) {
    case 'scanning':
      return { kind: 'busy' }
    case 'error':
      return { kind: 'error', reason: state.reason }
    case 'ready':
      return { kind: 'ready', count: state.count }
  }
}

function useScan<Node, View>(load: () => Promise<LibraryScanResult<Node>>, toView: (nodes: Node[]) => View) {
  const [state, setState] = useState<ScanState<View>>({ kind: 'scanning' })
  const newest = useRef(0)

  const rescan = useCallback(() => {
    const id = ++newest.current
    setState({ kind: 'scanning' })
    load()
      .then(
        (result): ScanState<View> =>
          result.kind === 'ok'
            ? { kind: 'ready', count: result.nodes.length, view: toView(result.nodes), warnings: result.warnings }
            : { kind: 'error', reason: result.reason },
        (error: unknown): ScanState<View> => ({ kind: 'error', reason: errorMessage(error) }),
      )
      .then((next) => {
        if (id === newest.current) setState(next)
      })
  }, [load, toView])

  return { state, rescan }
}
