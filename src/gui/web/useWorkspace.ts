import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { isVideoItem } from '../../core/planSummary.ts'
import type { LibraryScanResult, UnmatchedNode } from '../../core/library/libraryTypes.ts'
import type { AudioEdit } from '../../core/audioTracks.ts'
import type { ActiveRun, LibraryPlanRequest, PlanEvent, PlanOutputs, StartedRun, WaitingRun } from '../protocol.ts'
import {
  closePlan,
  fetchPlanItems,
  getStatus,
  isRunActive,
  joinPlanning,
  removeWaitingRun,
  scanLibrary,
  startApply as requestApply,
  startAssign as requestAssign,
  startAudio as requestAudio,
  startInboxPlan,
  startLibraryPlan,
  startUndo as requestUndo,
} from './api.ts'
import { hasApiCode } from './apiError.ts'
import {
  inboxStep,
  isPending,
  joinDecision,
  LIBRARY_TABS,
  openedPlace,
  placeKeyOf,
  placeOfWaiting,
  refreshDecision,
  TABS,
  waitingLibraryChoice,
  type FollowedRun,
  type JoinedRun,
  type PlaceKey,
  type QueueStatus,
  type RunPlace,
  type Tab,
  type TabStatus,
} from './flow.ts'
import { delay, followToEnd, type Connect, type RunEnd } from './followRun.ts'
import type { LibraryViewMode } from './components/ViewSwitch.tsx'
import { moviesView, showsView } from './libraryView.ts'
import {
  inboxSelectionAfter,
  libraryPlanAfter,
  libraryPlanFrom,
  libraryPlanOf,
  libraryPlanReloaded,
  planStateAfter,
  PLANNING_STARTED,
  selectionWithout,
  type InboxState,
  type LibraryPlan,
  type LibraryPlanChange,
  type LibraryPlanState,
  type PlanState,
} from './planState.ts'
import { serialRead } from './serialRead.ts'
import type { PlanSelection } from './tree.ts'

export type ScanState<View> =
  | { kind: 'scanning' }
  | { kind: 'error'; reason: string }
  | { kind: 'ready'; count: number; view: View; warnings: Array<{ path: string; reason: string }> }

type ApplyTab = 'inbox' | LibraryPlanState['tab']

/** A run a page follows, kept until the user closes its result. */
export interface ShownRun {
  id: string
}

/** The run that puts an unrecognised video in the library of `tab`; `source` is null until the page knows the video. */
export type ShownAssign = ShownRun & Omit<Extract<RunPlace, { kind: 'assign' }>, 'kind'>

/** The run that changes audio tracks of `videos` in the library of `tab`; empty until the page knows them. */
export type ShownAudio = ShownRun & Omit<Extract<RunPlace, { kind: 'audio' }>, 'kind'>

/** The apply run each tab shows, also gone once it is undone. */
type ApplyRuns = Record<ApplyTab, ShownRun | null> & { unmatched: ShownAssign | null }

export type Workspace = ReturnType<typeof useWorkspace>

type LibraryPlanning = Extract<ActiveRun, { kind: 'planning'; slot: 'library' }>

const PLACE_KEYS: readonly PlaceKey[] = [...TABS, 'audio', 'undo']
const NO_QUEUE: QueueStatus = { activeRun: null, waiting: [], quitting: false }
// a starting guess, not measured
const SYNC_INTERVAL_MS = 1000

const unmatchedView = (nodes: UnmatchedNode[]) => nodes
const loadMovies = () => scanLibrary('movies')
const loadShows = () => scanLibrary('shows')
const loadUnmatched = () => scanLibrary('unmatched')

/** The source folder's plan, the three library scans and the library plan, with the actions that move them. */
export function useWorkspace(onError: (error: unknown) => void, onOpen: (place: NonNullable<ReturnType<typeof openedPlace>>) => void) {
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
  const [audioRun, setAudioRun] = useState<ShownAudio | null>(null)
  // kept here, not on the process page, so leaving that page does not lose the run
  const [undoRun, setUndoRun] = useState<ShownRun | null>(null)
  // an apply run stays on the screen after its end, until the user closes the result; a `lost` one may still go on
  const [endings, setEndings] = useState<ReadonlyMap<string, 'ended' | 'lost'>>(new Map())
  // counts the ends of runs, so a list of runs knows when to load again
  const [runEnds, setRunEnds] = useState(0)
  const [queue, setQueue] = useState(NO_QUEUE)
  // places whose start button was pressed and whose run no status has told about yet
  const [starting, setStarting] = useState<ReadonlySet<PlaceKey>>(new Set())
  const [isOpen, setIsOpen] = useState(false)
  const [isSyncFailed, setIsSyncFailed] = useState(false)
  const isGoing = (run: ShownRun | null) => run !== null && endings.get(run.id) !== 'ended'
  const { activeRun, waiting } = queue
  const isActiveRunWriting = activeRun !== null && activeRun.kind !== 'planning' && endings.get(activeRun.id) !== 'ended'
  const isRunning = isActiveRunWriting || [...Object.values(applyRuns), audioRun, undoRun].some(isGoing)
  const isWaiting = waiting.some(isPending)
  const isPlanning = inbox.kind === 'planning' || libraryPlan?.plan.kind === 'planning' || activeRun?.kind === 'planning'
  const isBusy = isRunning || isPlanning || isWaiting
  const latest = useRef({ inbox, libraryPlan, applyRuns, audioRun, undoRun, endings, waiting, onOpen })
  latest.current = { inbox, libraryPlan, applyRuns, audioRun, undoRun, endings, waiting, onOpen }
  // what `joinDecision` needs to know about runs
  const expectedRuns = useRef(new Map<string, RunPlace>())
  const joinedRuns = useRef(new Set<string>())
  const removedRuns = useRef(new Set<string>())
  // the source folder changed, but its plan could not be made yet
  const isInboxPlanOwed = useRef(false)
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

  const actions = useMemo(() => {
    async function followInboxPlan(connect: Connect<PlanEvent>) {
      const round = ++newestInboxPlan.current
      const update = (state: InboxState) => {
        if (round === newestInboxPlan.current) updateInbox(state)
      }
      const end = await followPlan(connect, update, markJoined)
      if (end.kind === 'lost') update({ kind: 'error', message: end.error.message })
      // the plan may have held up a run
      requestSync()
    }

    function showInbox(state: InboxState) {
      newestInboxPlan.current += 1
      updateInbox(state)
    }

    const showInboxError = (error: unknown) => showInbox({ kind: 'error', message: errorMessage(error) })

    async function planOrWait(refresh: boolean, isRetry: boolean): Promise<void> {
      try {
        await followInboxPlan((onEvent) => startInboxPlan(refresh, onEvent))
      } catch (error) {
        if (!hasApiCode(error, 'busy')) throw error
        const status = await sync()
        if (status.activeRun?.kind === 'planning' && status.activeRun.slot === 'inbox') joinInboxPlan(status.activeRun.id)
        else if (inboxStep(status).kind !== 'plan') waitWithInbox()
        // the operation in the way has ended meanwhile
        else if (isRetry) throw error
        else await planOrWait(refresh, true)
      }
    }

    function planInbox(refresh: boolean) {
      // a plan started now would keep the server from ending
      if (isQuitting.current) return
      planOrWait(refresh, false).catch(showInboxError)
    }

    function joinInboxPlan(id: string) {
      markJoined(id)
      followInboxPlan(joinPlanning(id)).catch((error: unknown) => {
        if (hasApiCode(error, 'wrong-state')) waitWithInbox()
        else showInboxError(error)
      })
    }

    /** The next status says when the plan is made. */
    function waitWithInbox() {
      showInbox({ kind: 'waiting' })
      requestSync()
    }

    /** Reads the items of the inbox plan again, with the choice a waiting run was confirmed with when there is one. */
    function reloadInbox(excludedKeys: readonly string[] | null) {
      const round = ++newestInboxPlan.current
      fetchPlanItems('inbox').then(
        ({ planId, items }) => {
          if (round !== newestInboxPlan.current) return
          updateInbox({ kind: 'ready', planId, items })
          if (excludedKeys !== null) setInboxSelection(selectionWithout(excludedKeys, items))
        },
        (error: unknown) => {
          if (round !== newestInboxPlan.current) return
          if (hasApiCode(error, 'wrong-state')) waitWithInbox()
          else if (latest.current.inbox.kind === 'ready') onError(error)
          else showInboxError(error)
        },
      )
    }

    async function followLibraryPlan(place: Omit<LibraryPlanState, 'plan'>, connect: Connect<PlanEvent>) {
      const round = ++newestLibraryPlan.current
      const update = (plan: LibraryPlan | null) => {
        if (round === newestLibraryPlan.current) setLibraryPlan(plan === null ? null : { ...place, plan })
      }
      try {
        const end = await followPlan(connect, (state) => update(libraryPlanOf(state)), markJoined)
        if (end.kind === 'lost') update({ kind: 'lost', message: end.error.message })
        if (end.kind === 'failed') onError(end.error)
      } catch (error) {
        update(null)
        throw error
      }
      requestSync()
    }

    function joinLibraryPlan({ id, tab, overwrite }: LibraryPlanning) {
      markJoined(id)
      followLibraryPlan({ tab, overwrite }, joinPlanning(id)).catch((error: unknown) => {
        if (!hasApiCode(error, 'wrong-state')) onError(error)
        requestSync()
      })
    }

    function planLibrary(tab: LibraryPlanState['tab'], request: LibraryPlanRequest) {
      setLastOutputs(request.outputs)
      followLibraryPlan({ tab, overwrite: request.overwrite }, (onEvent) => startLibraryPlan(request, onEvent)).catch(requestFailed)
    }

    function retryLibraryPlan() {
      sync().then(({ activeRun, quitting }) => {
        if (!quitting && activeRun?.kind === 'planning' && activeRun.slot === 'library') joinLibraryPlan(activeRun)
        else setLibraryPlan(null)
      }, onError)
    }

    /** Puts the plan a waiting run was confirmed with on its page. */
    function loadWaitingLibrary(waiting: readonly WaitingRun[]) {
      const excludedKeys = waitingLibraryChoice(waiting)
      if (excludedKeys === null) return
      const round = ++newestLibraryPlan.current
      fetchPlanItems('library').then(
        (answer) => {
          if (round === newestLibraryPlan.current) setLibraryPlan(libraryPlanFrom(answer, excludedKeys))
        },
        (error: unknown) => {
          // its run has ended meanwhile
          if (!hasApiCode(error, 'wrong-state')) onError(error)
        },
      )
    }

    function markJoined(id: string) {
      joinedRuns.current.add(id)
    }

    function join({ id, place }: JoinedRun) {
      markJoined(id)
      switch (place.kind) {
        case 'inbox':
          setApplyRuns((runs) => ({ ...runs, inbox: { id } }))
          break
        case 'library':
          setApplyRuns((runs) => ({ ...runs, [place.tab]: { id } }))
          break
        case 'assign':
          setApplyRuns((runs) => ({ ...runs, unmatched: { id, tab: place.tab, source: place.source } }))
          break
        case 'audio':
          setAudioRun({ id, tab: place.tab, videos: place.videos })
          break
        case 'undo':
          setUndoRun({ id })
          break
      }
    }

    /** Shows the queue of a status and joins the runs it tells about; `expected` are the runs known before the status was asked for. */
    function takeQueue(status: QueueStatus, expected: ReadonlyMap<string, RunPlace>) {
      const { applyRuns, audioRun, undoRun, endings } = latest.current
      const places: Record<PlaceKey, ShownRun | null> = { ...applyRuns, audio: audioRun, undo: undoRun }
      const followed = PLACE_KEYS.filter((key) => {
        const run = places[key]
        return run !== null && !endings.has(run.id)
      })
      const decision = joinDecision(status, {
        expected,
        joined: joinedRuns.current,
        removed: removedRuns.current,
        occupied: new Set(followed),
      })
      // a run started while the status was on its way stays expected
      for (const id of expected.keys()) expectedRuns.current.delete(id)
      for (const [id, place] of decision.expected) expectedRuns.current.set(id, place)
      const waiting = status.waiting.filter(({ id }) => !removedRuns.current.has(id))
      const next = { ...status, waiting }
      setQueue((shown) => (JSON.stringify(shown) === JSON.stringify(next) ? shown : next))
      for (const run of decision.join) join(run)
    }

    const sync = serialRead(async () => {
      const expected = new Map(expectedRuns.current)
      try {
        const { activeRun, waiting, quitting } = await getStatus()
        const status: QueueStatus = { activeRun, waiting, quitting }
        setIsSyncFailed(false)
        // a quit empties the queue, which must not look like runs that have begun
        if (!isQuitting.current) takeStatus(status, expected)
        return status
      } catch (error) {
        setIsSyncFailed(true)
        throw error
      }
    })

    function takeStatus(status: QueueStatus, expected: ReadonlyMap<string, RunPlace>) {
      takeQueue(status, expected)
      const { inbox, libraryPlan } = latest.current
      const { activeRun, quitting } = status
      const plan = !quitting && activeRun?.kind === 'planning' && !joinedRuns.current.has(activeRun.id) ? activeRun : null
      if (plan?.slot === 'library' && libraryPlan?.plan.kind !== 'planning') joinLibraryPlan(plan)
      const isInboxPlanned = inbox.kind === 'planning' || (activeRun?.kind === 'planning' && activeRun.slot === 'inbox')
      if (isInboxPlanned) {
        isInboxPlanOwed.current = false
        if (plan?.slot === 'inbox' && inbox.kind !== 'planning') joinInboxPlan(plan.id)
      } else if (isInboxPlanOwed.current || inbox.kind === 'waiting') takeInboxStep(status)
    }

    function takeInboxStep(status: QueueStatus) {
      isInboxPlanOwed.current = false
      const step = inboxStep(status)
      switch (step.kind) {
        case 'plan':
          planInbox(false)
          break
        case 'reload':
          reloadInbox(step.excludedKeys)
          break
        case 'wait':
          if (latest.current.inbox.kind !== 'waiting') showInbox({ kind: 'waiting' })
          break
      }
    }

    function requestSync() {
      // the followers of runs and plans say that the server is gone
      sync().catch((error: unknown) => {
        if (!hasApiCode(error, 'network')) onError(error)
      })
    }

    /** Opens the workspace on what the server does, at the start of the page and after the settings were saved. */
    function start(status: QueueStatus) {
      setIsOpen(true)
      setLibraryPlan(null)
      for (const tab of LIBRARY_TABS) rescan[tab]()
      takeQueue(status, new Map())
      const { activeRun, waiting } = status
      if (activeRun?.kind === 'planning' && activeRun.slot === 'inbox') joinInboxPlan(activeRun.id)
      else takeInboxStep(status)
      if (activeRun?.kind === 'planning' && activeRun.slot === 'library') joinLibraryPlan(activeRun)
      loadWaitingLibrary(waiting)
      const place = openedPlace(activeRun)
      if (place !== null) latest.current.onOpen(place)
    }

    /** Loads again what the run `id` may have changed. */
    function refreshAfter(run: FollowedRun, id: string, end: Parameters<typeof refreshDecision>[1]) {
      setEndings((known) => new Map(known).set(id, end === 'lost' ? 'lost' : 'ended'))
      if (end !== 'lost') setRunEnds((ends) => ends + 1)
      if (isQuitting.current) return
      const decision = refreshDecision(run, end, latest.current.inbox.kind)
      for (const tab of decision.rescan) rescan[tab]()
      switch (decision.inbox) {
        case 'plan':
          isInboxPlanOwed.current = true
          break
        case 'reload':
          reloadInbox(null)
          break
        case 'keep':
          break
      }
      switch (decision.libraryPlan) {
        case 'drop':
          setLibraryPlan(null)
          break
        case 'reload':
          if (latest.current.libraryPlan?.plan.kind === 'ready') reloadLibraryPlan()
          break
        case 'keep':
          break
      }
      requestSync()
    }

    function reloadLibraryPlan() {
      fetchPlanItems('library').then(
        (answer) => {
          const shown = latest.current.libraryPlan
          if (shown !== null && libraryPlanReloaded(shown, answer) === null) onError(new Error('Návrh knižnice sa zmenil v inom okne. Priprav si ho znova.'))
          setLibraryPlan((open) => (open === null ? null : libraryPlanReloaded(open, answer)))
        },
        (error: unknown) => {
          setLibraryPlan(null)
          onError(hasApiCode(error, 'wrong-state') ? new Error('Plán knižnice sa zrušil, lebo sa súbory zmenili.') : error)
        },
      )
    }

    /** Handles a request the server refused, mostly because of something this tab does not show yet. */
    function requestFailed(error: unknown) {
      onError(error)
      requestSync()
    }

    /** A failed run used up its plan and may have changed files. */
    function runFailed(run: FollowedRun, id: string, error: unknown) {
      onError(error)
      refreshAfter(run, id, 'failed')
    }

    /** Puts a run in the queue; resolves to false when the server refused it, else once a status has told where it is. */
    async function startRun(place: RunPlace, request: () => Promise<StartedRun>): Promise<boolean> {
      const key = placeKeyOf(place)
      setStarting((places) => new Set(places).add(key))
      try {
        const { id } = await request()
        expectedRuns.current.set(id, place)
        // a status that fails is asked for again until it tells
        await sync().catch(onError)
        return true
      } catch (error) {
        requestFailed(error)
        // the plan on the page is not the one the server holds
        if (!hasApiCode(error, 'busy')) {
          if (place.kind === 'inbox') reloadInbox(null)
          if (place.kind === 'library') reloadLibraryPlan()
        }
        return false
      } finally {
        setStarting((places) => new Set([...places].filter((other) => other !== key)))
      }
    }

    function startApply(tab: ApplyTab, excludedKeys: string[]) {
      const { inbox, libraryPlan } = latest.current
      const plan = tab === 'inbox' ? inbox : libraryPlan?.plan
      if (plan?.kind !== 'ready') return
      const { planId } = plan
      const place: RunPlace = tab === 'inbox' ? { kind: 'inbox' } : { kind: 'library', tab }
      void startRun(place, () => requestApply({ slot: place.kind, planId, excludedKeys }))
    }

    const startAssign = (tab: ShownAssign['tab'], source: string, previewId: string) =>
      startRun({ kind: 'assign', tab, source }, () => requestAssign(previewId))

    const startAudio = (tab: ShownAudio['tab'], edits: AudioEdit[]) =>
      startRun({ kind: 'audio', tab, videos: edits.map((edit) => edit.video) }, () => requestAudio({ tab, edits }))

    const startUndo = (logPath: string) => void startRun({ kind: 'undo' }, () => requestUndo(logPath))

    /** Takes a waiting run out of the queue or dismisses a failed one. */
    async function removeWaiting(id: string) {
      const entry = latest.current.waiting.find((candidate) => candidate.id === id)
      if (entry === undefined) return
      removedRuns.current.add(id)
      setQueue((shown) => ({ ...shown, waiting: shown.waiting.filter((candidate) => candidate.id !== id) }))
      try {
        await removeWaitingRun(id)
      } catch (error) {
        removedRuns.current.delete(id)
        // it has begun meanwhile, so the next status has to join it
        if (isPending(entry)) expectedRuns.current.set(id, placeOfWaiting(entry))
        if (!hasApiCode(error, 'wrong-state')) onError(error)
      }
      requestSync()
    }

    return {
      start,
      refreshAfter,
      requestFailed,
      runFailed,
      requestSync,
      planInbox,
      planLibrary,
      retryLibraryPlan,
      startApply,
      startAssign,
      startAudio,
      startUndo,
      removeWaiting,
    }
  }, [rescan, onError, updateInbox, changeLibraryPlan])

  const { requestSync } = actions
  const needsSync = isOpen && (isBusy || isSyncFailed)
  useEffect(() => {
    if (!needsSync) return
    const timer = setInterval(() => {
      if (!isQuitting.current) requestSync()
    }, SYNC_INTERVAL_MS)
    return () => clearInterval(timer)
  }, [needsSync, requestSync])

  const closeAudio = useCallback(() => setAudioRun(null), [])

  const closeApply = useCallback((tab: Tab) => setApplyRuns((runs) => ({ ...runs, [tab]: null })), [])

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
    ...actions,
    isRunning,
    isPlanning,
    isWaiting,
    isBusy,
    /** Changes whenever another operation begins or nothing goes on any more. */
    activeRunId: activeRun?.id ?? null,
    waiting,
    starting,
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
    cancelLibraryPlan,
    closeApply,
    audioRun,
    isAudioGoing: isGoing(audioRun),
    closeAudio,
    undoRun,
    closeUndo,
    endUndo,
    setQuitting,
  }
}

/** The log of the result each tab shows, null without one. */
export type ResultLogs = Record<Tab, string | null>

export function tabsShowing(results: ResultLogs, logPath: string | null): Tab[] {
  if (logPath === null) return []
  return TABS.filter((tab) => results[tab] === logPath)
}

/** The number at Procesy: the run or plan that goes on and the runs behind it, or null. */
export function processCount({ isRunning, isPlanning, waiting }: Pick<Workspace, 'isRunning' | 'isPlanning' | 'waiting'>): number | null {
  return (isRunning || isPlanning ? 1 : 0) + waiting.filter(isPending).length || null
}

/** Follows a plan from its making or a join; `onStarted` gets its id. */
function followPlan(connect: Connect<PlanEvent>, update: (state: PlanState) => void, onStarted: (id: string) => void): Promise<RunEnd> {
  let state: PlanState = PLANNING_STARTED
  let id: string | null = null
  return followToEnd({
    connect,
    // joined again only while it is active, so its id is known
    join: async (onEvent) => {
      if (id !== null) await joinPlanning(id)(onEvent)
    },
    isActive: async () => id !== null && isRunActive((active) => active.id === id),
    onConnect: () => {
      state = PLANNING_STARTED
      update(state)
    },
    onEvent: (event) => {
      if (event.type === 'started') {
        id = event.runId
        onStarted(id)
      }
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
