import { useCallback, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { isVideoItem } from '../../core/planSummary.ts'
import type { LibraryScanResult, UnmatchedNode } from '../../core/library/libraryTypes.ts'
import { closePlan, fetchPlanItems, getStatus, isRunActive, joinPlanning, scanLibrary, startInboxPlan, startLibraryPlan } from './api.ts'
import { hasApiCode } from './apiError.ts'
import { LIBRARY_TABS, refreshDecision, startDecision, TABS, type FollowedRun, type StartDecision, type Tab, type TabStatus } from './flow.ts'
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
import type { PlanSelection } from './tree.ts'
import type { AudioEdit } from '../../core/audioTracks.ts'
import type { ApplyStart, AssignStart, AudioStart, UndoStart } from './useRun.ts'
import type { ActiveRun, LibraryPlanRequest, PlanEvent, PlanOutputs, PreparedSlot } from '../protocol.ts'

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

/** The apply run each tab shows, kept until the user closes its result or it is undone. */
type ApplyRuns = Record<ApplyTab, ApplyStart | null> & { unmatched: AssignStart | null }

type RunStart = ApplyStart | AssignStart | AudioStart | UndoStart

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
  const [applyRuns, setApplyRuns] = useState<ApplyRuns>({ inbox: null, movies: null, shows: null, unmatched: null })
  // apart from applyRuns, as it never takes the place of the titles
  const [audioRun, setAudioRun] = useState<AudioStart | null>(null)
  // kept here, not on the process page, so leaving that page does not lose the run
  const [undoRun, setUndoRun] = useState<UndoStart | null>(null)
  // an apply run stays on the screen after its end, until the user closes the result
  const [endedRuns, setEndedRuns] = useState<ReadonlySet<RunStart>>(new Set())
  // counts the ends of runs, so a list of runs knows when to load again
  const [runEnds, setRunEnds] = useState(0)
  const isGoing = (run: RunStart | null) => run !== null && !endedRuns.has(run)
  const isRunning = [...Object.values(applyRuns), audioRun, undoRun].some(isGoing)
  const latest = useRef({ inbox, libraryPlan, applyRuns, audioRun, undoRun, onOpen, endedRuns, isRunning })
  latest.current = { inbox, libraryPlan, applyRuns, audioRun, undoRun, onOpen, endedRuns, isRunning }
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

  const { start, refreshAfter, requestFailed, runFailed, followActiveRun, planInbox, planLibrary, retryLibraryPlan } = useMemo(() => {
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

    function applyDecision({ inbox: inboxStep, library, assign, audio, open }: StartDecision) {
      switch (inboxStep) {
        case 'plan':
          planInbox(false)
          break
        case 'joinPlanning':
          joinInboxPlan()
          break
        case 'joinApply':
          joinApplyRun('inbox')
          waitWithInbox()
          break
        case 'wait':
          waitWithInbox()
          break
      }
      if (library?.kind === 'planning') joinLibraryPlan({ tab: library.tab, overwrite: library.overwrite })
      if (library?.kind === 'applying') joinApplyRun(library.tab)
      if (assign !== null) joinAssignRun(assign.tab)
      if (audio !== null) joinAudioRun(audio.tab)
      if (open === 'processes') joinUndo()
    }

    /** Joins the run of `tab`, in place of a result still shown there. */
    function joinApplyRun(tab: ApplyTab) {
      const { endedRuns } = latest.current
      setApplyRuns((runs) => {
        const run = runs[tab]
        return { ...runs, [tab]: run === null || endedRuns.has(run) ? { kind: 'join' } : run }
      })
    }

    function joinAssignRun(tab: AssignStart['tab']) {
      const { endedRuns } = latest.current
      setApplyRuns((runs) => {
        const run = runs.unmatched
        return { ...runs, unmatched: run === null || endedRuns.has(run) ? { kind: 'join', tab } : run }
      })
    }

    function joinAudioRun(tab: AudioStart['tab']) {
      const { endedRuns } = latest.current
      setAudioRun((run) => (run === null || endedRuns.has(run) ? { kind: 'join', tab } : run))
    }

    /** Follows the run or plan of `activeRun` and shows the page it is on. */
    function show(activeRun: ActiveRun | null) {
      const decision = startDecision(activeRun)
      applyDecision(decision)
      if (decision.open !== null) latest.current.onOpen(decision.open)
    }

    function waitWithInbox() {
      // a plan that is already on the screen stays valid
      if (latest.current.inbox.kind === 'planning') showInbox({ kind: 'waiting' })
    }

    /** Shows the operation the server is busy with; resolves to false when it is idle. */
    async function joinActiveRun(): Promise<boolean> {
      const { activeRun } = await getStatus()
      if (activeRun === null) return false
      show(activeRun)
      return true
    }

    /** Joins whatever the server does and this tab does not follow yet, without leaving the page. */
    async function followActiveRun() {
      const isFollowing = () => processCount(latest.current) !== null
      if (isFollowing()) return
      const { activeRun } = await getStatus()
      // this tab may have started one meanwhile
      if (activeRun !== null && !isFollowing()) applyDecision(startDecision(activeRun))
    }

    function start(activeRun: ActiveRun | null) {
      setLibraryPlan(null)
      for (const tab of LIBRARY_TABS) rescan[tab]()
      show(activeRun)
    }

    /** Loads again what `run` may have changed. */
    function refreshAfter(run: FollowedRun, end: Parameters<typeof refreshDecision>[1]) {
      // a lost run may still go on
      if (end !== 'lost') {
        markEnded(run)
        setRunEnds((ends) => ends + 1)
      }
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

    function joinUndo() {
      setUndoRun((run) => run ?? { kind: 'join' })
    }

    return { start, refreshAfter, requestFailed, runFailed, followActiveRun, planInbox, planLibrary, retryLibraryPlan }
  }, [rescan, onError, updateInbox, changeLibraryPlan])

  const startAssign = useCallback((tab: AssignStart['tab'], previewId: string) => {
    setApplyRuns((runs) => ({ ...runs, unmatched: { kind: 'start', previewId, tab } }))
  }, [])

  const startAudio = useCallback((tab: AudioStart['tab'], edits: AudioEdit[]) => setAudioRun({ kind: 'start', edits, tab }), [])

  const closeAudio = useCallback(() => setAudioRun(null), [])

  const startApply = useCallback((tab: ApplyTab, excludedKeys: string[]) => {
    setApplyRuns((runs) => ({ ...runs, [tab]: { kind: 'start', excludedKeys } }))
  }, [])

  const closeApply = useCallback((tab: Tab) => setApplyRuns((runs) => ({ ...runs, [tab]: null })), [])

  const startUndo = useCallback((logPath: string) => setUndoRun({ kind: 'start', logPath }), [])

  const closeUndo = useCallback(() => setUndoRun(null), [])

  /** Drops the undo that is over and the results of the run it undid, which must not offer a second one. */
  const endUndo = useCallback((undone: string | null, results: ResultLogs) => {
    setUndoRun(null)
    for (const tab of tabsShowing(results, undone)) closeApply(tab)
  }, [closeApply])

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

  return {
    isRunning,
    runEnds,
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
    startAssign,
    closeApply,
    audioRun,
    isAudioGoing: isGoing(audioRun),
    startAudio,
    closeAudio,
    undoRun,
    startUndo,
    closeUndo,
    endUndo,
    followActiveRun,
    requestFailed,
    runFailed,
    refreshAfter,
    setQuitting,
  }
}

/** The log of the result each tab shows, null without one. */
export type ResultLogs = Record<Tab, string | null>

export function tabsShowing(results: ResultLogs, logPath: string | null): Tab[] {
  if (logPath === null) return []
  return TABS.filter((tab) => results[tab] === logPath)
}

/** The number at Procesy: the one run or plan in the making, or null. */
export function processCount({ isRunning, inbox, libraryPlan }: Pick<Workspace, 'isRunning' | 'inbox' | 'libraryPlan'>): number | null {
  return isRunning || inbox.kind === 'planning' || libraryPlan?.plan.kind === 'planning' ? 1 : null
}

function followedStart(run: FollowedRun, runs: { applyRuns: ApplyRuns; audioRun: AudioStart | null; undoRun: UndoStart | null }): RunStart | null {
  switch (run.kind) {
    case 'inboxApply':
      return runs.applyRuns.inbox
    case 'libraryApply':
      return runs.applyRuns[run.tab]
    case 'assignApply':
      return runs.applyRuns.unmatched
    case 'audioApply':
      return runs.audioRun
    case 'undo':
      return runs.undoRun
  }
}

function followPlan(slot: PreparedSlot, connect: Connect<PlanEvent>, update: (state: PlanState) => void): Promise<RunEnd> {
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
