import { useCallback, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { isVideoItem } from '../../core/planSummary.ts'
import type { LibraryScanResult, UnmatchedNode } from '../../core/library/libraryTypes.ts'
import { closePlan, fetchPlanItems, getStatus, isRunActive, joinPlanning, scanLibrary, startInboxPlan, startLibraryPlan } from './api.ts'
import { hasApiCode } from './apiError.ts'
import { LIBRARY_TABS, refreshDecision, startDecision, type FollowedRun, type StartDecision, type Tab, type TabStatus } from './flow.ts'
import { delay, followToEnd, type Connect, type RunEnd } from './followRun.ts'
import type { LibraryViewMode } from './components/ViewSwitch.tsx'
import { moviesView, showsView } from './libraryView.ts'
import {
  inboxSelectionAfter,
  libraryPlanAfter,
  libraryPlanOf,
  planStateAfter,
  PLANNING_STARTED,
  type InboxState,
  type LibraryPlan,
  type LibraryPlanChange,
  type PlanState,
} from './planState.ts'
import type { ApplyStart, UndoStart } from './screens/RunProgress.tsx'
import type { PlanSelection } from './tree.ts'
import type { ActiveRun, LibraryPlanRequest, PlanEvent, PlanOutputs, PlanSlot } from '../protocol.ts'

export type ScanState<View> =
  | { kind: 'scanning' }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; count: number; view: View; warnings: Array<{ path: string; reason: string }> }

/** The one library plan the session holds, and the tab that asked for it. */
export interface LibraryPlanState {
  tab: 'movies' | 'shows'
  overwrite: LibraryPlanRequest['overwrite']
  plan: LibraryPlan
}

type ApplyTab = 'inbox' | LibraryPlanState['tab']

/** The apply run each tab shows, kept until the user closes its result. */
type ApplyRuns = Record<ApplyTab, ApplyStart | null>

export type Workspace = ReturnType<typeof useWorkspace>

const unmatchedView = (nodes: UnmatchedNode[]) => nodes
const loadMovies = () => scanLibrary('movies')
const loadShows = () => scanLibrary('shows')
const loadUnmatched = () => scanLibrary('unmatched')

/** The source folder's plan, the three library scans and the library plan, with the actions that move them. */
export function useWorkspace(onError: (error: unknown) => void, onOpen: (place: NonNullable<StartDecision['open']>) => void) {
  const [inbox, setInbox] = useState<InboxState>(PLANNING_STARTED)
  // kept apart from the plan, so it survives the making of the next one
  const [inboxSelection, setInboxSelection] = useState<PlanSelection>({ items: [], selected: new Set() })
  const [libraryPlan, setLibraryPlan] = useState<LibraryPlanState | null>(null)
  const [lastOutputs, setLastOutputs] = useState<PlanOutputs | null>(null)
  // one choice for both library pages
  const [libraryViewMode, setLibraryViewMode] = useState<LibraryViewMode>('table')
  const movies = useScan(loadMovies, moviesView)
  const shows = useScan(loadShows, showsView)
  const unmatched = useScan(loadUnmatched, unmatchedView)
  const [applyRuns, setApplyRuns] = useState<ApplyRuns>({ inbox: null, movies: null, shows: null })
  // kept here, not on the undo screen, so leaving that screen does not lose the run
  const [undoRun, setUndoRun] = useState<UndoStart | null>(null)
  // a run stays on the screen after its end, until the user closes the result
  const [endedRuns, setEndedRuns] = useState<ReadonlySet<ApplyStart | UndoStart>>(new Set())
  const latest = useRef({ inbox, libraryPlan, applyRuns, undoRun, onOpen })
  latest.current = { inbox, libraryPlan, applyRuns, undoRun, onOpen }
  // Following a plan again replaces the earlier follower, whose late events are dropped.
  const newestInboxPlan = useRef(0)
  const newestLibraryPlan = useRef(0)
  const isQuitting = useRef(false)

  const rescan = useMemo(
    () => ({ movies: movies.rescan, shows: shows.rescan, unmatched: unmatched.rescan }),
    [movies.rescan, shows.rescan, unmatched.rescan],
  )

  const updateInbox = useCallback((state: InboxState) => {
    setInbox(state)
    setInboxSelection((selection) => inboxSelectionAfter(selection, state))
  }, [])

  const selectInbox = useCallback((selected: ReadonlySet<string>) => setInboxSelection((selection) => ({ ...selection, selected })), [])

  const changeLibraryPlan = useCallback((change: LibraryPlanChange) => {
    setLibraryPlan((open) => (open === null ? null : { ...open, plan: libraryPlanAfter(open.plan, change) }))
  }, [])

  const selectLibrary = useCallback((selected: ReadonlySet<string>) => changeLibraryPlan({ type: 'selected', selected }), [changeLibraryPlan])

  const { start, refreshAfter, requestFailed, runFailed, joinActiveUndo, planInbox, planLibrary, retryLibraryPlan } = useMemo(() => {
    async function followInboxPlan(connect: Connect<PlanEvent>) {
      const id = ++newestInboxPlan.current
      const update = (state: InboxState) => {
        if (id === newestInboxPlan.current) updateInbox(state)
      }
      const end = await followPlan('inbox', connect, update)
      if (end.kind === 'lost') update({ kind: 'error', message: end.error.message })
    }

    function showInbox(state: InboxState) {
      newestInboxPlan.current += 1
      updateInbox(state)
    }

    async function planOrJoin(refresh: boolean, isRetry: boolean): Promise<void> {
      try {
        await followInboxPlan((onEvent) => startInboxPlan(refresh, onEvent))
      } catch (error) {
        if (!hasApiCode(error, 'busy')) throw error
        if (await joinActiveRun()) return
        // the operation in the way has ended meanwhile
        if (isRetry) throw error
        await planOrJoin(refresh, true)
      }
    }

    function planInbox(refresh: boolean) {
      // a plan started now would keep the server from ending
      if (isQuitting.current) return
      planOrJoin(refresh, false).catch((error: unknown) => showInbox({ kind: 'error', message: errorMessage(error) }))
    }

    function joinInboxPlan() {
      followInboxPlan(joinPlanning).catch((error: unknown) => {
        if (hasApiCode(error, 'wrong-state')) planInbox(false)
        else showInbox({ kind: 'error', message: errorMessage(error) })
      })
    }

    function planWaitingInbox() {
      if (latest.current.inbox.kind === 'waiting') planInbox(false)
    }

    async function followLibraryPlan(place: Omit<LibraryPlanState, 'plan'>, connect: Connect<PlanEvent>) {
      const id = ++newestLibraryPlan.current
      const update = (plan: LibraryPlan | null) => {
        if (id === newestLibraryPlan.current) setLibraryPlan(plan === null ? null : { ...place, plan })
      }
      try {
        const end = await followPlan('library', connect, (state) => update(libraryPlanOf(state)))
        if (end.kind === 'lost') {
          update({ kind: 'lost', message: end.error.message })
          return
        }
        if (end.kind === 'failed') onError(end.error)
      } catch (error) {
        update(null)
        throw error
      }
      planWaitingInbox()
    }

    function joinLibraryPlan(place: Omit<LibraryPlanState, 'plan'>) {
      followLibraryPlan(place, joinPlanning).catch((error: unknown) => {
        if (!hasApiCode(error, 'wrong-state')) onError(error)
        planWaitingInbox()
      })
    }

    function planLibrary(tab: LibraryPlanState['tab'], request: LibraryPlanRequest) {
      setLastOutputs(request.outputs)
      followLibraryPlan({ tab, overwrite: request.overwrite }, (onEvent) => startLibraryPlan(request, onEvent)).catch(requestFailed)
    }

    function retryLibraryPlan() {
      joinActiveRun().then((isJoined) => {
        if (isJoined) return
        setLibraryPlan(null)
        planWaitingInbox()
      }, onError)
    }

    function applyDecision({ inbox: inboxStep, library, open }: StartDecision) {
      switch (inboxStep) {
        case 'plan':
          planInbox(false)
          break
        case 'joinPlanning':
          joinInboxPlan()
          break
        case 'joinApply':
          setApplyRuns((runs) => ({ ...runs, inbox: runs.inbox ?? { kind: 'join' } }))
          waitWithInbox()
          break
        case 'wait':
          waitWithInbox()
          break
      }
      if (library?.kind === 'planning') joinLibraryPlan({ tab: library.tab, overwrite: library.overwrite })
      if (library?.kind === 'applying') setApplyRuns((runs) => ({ ...runs, [library.tab]: runs[library.tab] ?? { kind: 'join' } }))
      if (open === 'undo') joinUndo()
      if (open !== null) latest.current.onOpen(open)
    }

    function waitWithInbox() {
      // a plan that is already on the screen stays valid
      if (latest.current.inbox.kind === 'planning') showInbox({ kind: 'waiting' })
    }

    /** Shows the operation the server is busy with; resolves to false when it is idle. */
    async function joinActiveRun(): Promise<boolean> {
      const { activeRun } = await getStatus()
      if (activeRun === null) return false
      applyDecision(startDecision(activeRun))
      return true
    }

    function start(activeRun: ActiveRun | null) {
      setLibraryPlan(null)
      for (const tab of LIBRARY_TABS) rescan[tab]()
      applyDecision(startDecision(activeRun))
    }

    /** Loads again what `run` may have changed. */
    function refreshAfter(run: FollowedRun, end: Parameters<typeof refreshDecision>[1]) {
      // a lost run may still go on
      if (end !== 'lost') markEnded(run)
      if (isQuitting.current) return
      const { inbox, libraryPlan } = latest.current
      const decision = refreshDecision(run, end, inbox.kind)
      for (const tab of decision.rescan) rescan[tab]()
      switch (decision.inbox) {
        case 'plan':
          planInbox(false)
          break
        case 'reload':
          fetchPlanItems('inbox').then(({ items }) => updateInbox({ kind: 'ready', items }), onError)
          break
        case 'keep':
          break
      }
      switch (decision.libraryPlan) {
        case 'drop':
          setLibraryPlan(null)
          break
        case 'reload':
          if (libraryPlan?.plan.kind === 'ready') reloadLibraryPlan()
          break
        case 'keep':
          break
      }
    }

    function markEnded(run: FollowedRun) {
      const start = followedStart(run, latest.current)
      if (start !== null) setEndedRuns((ended) => new Set(ended).add(start))
    }

    function reloadLibraryPlan() {
      fetchPlanItems('library').then(
        ({ items }) => changeLibraryPlan({ type: 'reloaded', items }),
        (error: unknown) => {
          setLibraryPlan(null)
          onError(hasApiCode(error, 'wrong-state') ? new Error('Plán knižnice sa zrušil, lebo sa súbory zmenili.') : error)
        },
      )
    }

    /** Handles a request the server refused: one that another run blocked shows that run instead. */
    async function requestFailed(error: unknown) {
      try {
        if (hasApiCode(error, 'busy') && (await joinActiveRun())) return
        onError(error)
      } catch (statusError) {
        onError(statusError)
      }
      planWaitingInbox()
    }

    /** Handles a run that did not start or failed; a failed run used up its plan and may have changed files. */
    function runFailed(run: FollowedRun, error: unknown) {
      const isBlocked = hasApiCode(error, 'busy')
      if (isBlocked) void requestFailed(error)
      else onError(error)
      refreshAfter(run, isBlocked ? 'busy' : 'failed')
    }

    /** Joins an undo that runs without this page following it. */
    function joinActiveUndo() {
      getStatus().then(({ activeRun }) => {
        if (activeRun?.kind === 'undoing') joinUndo()
      }, onError)
    }

    function joinUndo() {
      setUndoRun((run) => run ?? { kind: 'join' })
    }

    return { start, refreshAfter, requestFailed, runFailed, joinActiveUndo, planInbox, planLibrary, retryLibraryPlan }
  }, [rescan, onError, updateInbox, changeLibraryPlan])

  const startApply = useCallback((tab: ApplyTab, excludedKeys: string[]) => {
    setApplyRuns((runs) => ({ ...runs, [tab]: { kind: 'start', excludedKeys } }))
  }, [])

  const closeApply = useCallback((tab: ApplyTab) => setApplyRuns((runs) => ({ ...runs, [tab]: null })), [])

  const startUndo = useCallback((logPath: string) => setUndoRun({ kind: 'start', logPath }), [])

  const closeUndo = useCallback(() => setUndoRun(null), [])

  const setQuitting = useCallback((next: boolean) => {
    isQuitting.current = next
  }, [])

  const cancelLibraryPlan = useCallback(async () => {
    changeLibraryPlan({ type: 'closing' })
    try {
      await closePlan('library')
      setLibraryPlan(null)
    } catch (error) {
      changeLibraryPlan({ type: 'closeRefused' })
      onError(error)
    }
  }, [onError, changeLibraryPlan])

  const isRunning = [...Object.values(applyRuns), undoRun].some((run) => run !== null && !endedRuns.has(run))

  return {
    isRunning,
    inbox,
    inboxSelected: inboxSelection.selected,
    selectInbox,
    movies: movies.state,
    shows: shows.state,
    unmatched: unmatched.state,
    libraryPlan,
    selectLibrary,
    lastOutputs,
    libraryViewMode,
    setLibraryViewMode,
    applyRuns,
    rescan,
    start,
    planInbox,
    planLibrary,
    retryLibraryPlan,
    cancelLibraryPlan,
    startApply,
    closeApply,
    undoRun,
    startUndo,
    closeUndo,
    joinActiveUndo,
    requestFailed,
    runFailed,
    refreshAfter,
    setQuitting,
  }
}

function followedStart(run: FollowedRun, runs: { applyRuns: ApplyRuns; undoRun: UndoStart | null }): ApplyStart | UndoStart | null {
  switch (run.kind) {
    case 'inboxApply':
      return runs.applyRuns.inbox
    case 'libraryApply':
      return runs.applyRuns[run.tab]
    case 'undo':
      return runs.undoRun
  }
}

function followPlan(slot: PlanSlot, connect: Connect<PlanEvent>, update: (state: PlanState) => void): Promise<RunEnd> {
  let state: PlanState = PLANNING_STARTED
  return followToEnd({
    connect,
    join: joinPlanning,
    isActive: () => isRunActive((active) => active.kind === 'planning' && active.slot === slot),
    onConnect: () => {
      state = PLANNING_STARTED
      update(state)
    },
    onEvent: (event) => {
      state = planStateAfter(state, event)
      update(state)
    },
    wait: delay,
  })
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
    case 'waiting':
      return { kind: 'busy' }
    case 'cancelled':
      return { kind: 'none' }
    case 'error':
      return { kind: 'error', reason: state.message }
    case 'ready':
      return { kind: 'ready', count: state.items.filter(isVideoItem).length }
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
