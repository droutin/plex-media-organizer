import type { ActiveRun, Status, WaitingRun } from '../protocol.ts'
import type { PlanState } from './planState.ts'

export type Tab = 'inbox' | 'movies' | 'shows' | 'unmatched'

type LibraryTab = Exclude<Tab, 'inbox'>

/** The library pages a plan can be made on. */
type PlanTab = Exclude<LibraryTab, 'unmatched'>

/** What a tab is doing, as the navigation shows it. */
export type TabStatus = { kind: 'busy' } | { kind: 'none' } | { kind: 'ready'; count: number } | { kind: 'error'; reason: string }

export const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

/** The scans the GUI starts when it opens; they only read, so they run next to any operation. */
export const LIBRARY_TABS: readonly LibraryTab[] = ['movies', 'shows', 'unmatched']

/** What the server does and what waits for it. */
export type QueueStatus = Pick<Status, 'activeRun' | 'waiting' | 'quitting'>

/** Every place of the page that shows a run. */
export type PlaceKey = Tab | 'audio' | 'undo'

/** Where the page shows a run; `source` and `videos` are what it works on, unknown until its first event when the page only met it running. */
export type RunPlace =
  | { kind: 'inbox' }
  | { kind: 'library'; tab: PlanTab }
  | { kind: 'assign'; tab: PlanTab; source: string | null }
  | { kind: 'audio'; tab: PlanTab; videos: readonly string[] }
  | { kind: 'undo' }

export function placeKeyOf(place: RunPlace): PlaceKey {
  switch (place.kind) {
    case 'inbox':
    case 'audio':
    case 'undo':
      return place.kind
    case 'library':
      return place.tab
    case 'assign':
      return 'unmatched'
  }
}

export function placeOfWaiting({ what }: WaitingRun): RunPlace {
  switch (what.kind) {
    case 'inbox':
    case 'undo':
      return { kind: what.kind }
    case 'library':
      return { kind: what.kind, tab: what.tab }
    case 'assign':
      return { kind: what.kind, tab: what.tab, source: what.source }
    case 'audio':
      return { kind: what.kind, tab: what.tab, videos: what.edits.map((edit) => edit.video) }
  }
}

/** The page that opens with the program: the one of the run or plan that goes on, null when nothing does. */
export function openedPlace(run: ActiveRun | null): Tab | 'processes' | null {
  if (run === null) return null
  if (run.kind === 'undoing') return 'processes'
  switch (run.slot) {
    case 'inbox':
    case 'unmatched':
      return run.slot
    case 'library':
    case 'audio':
      return run.tab
  }
}

/** Whether the run is still to begin; a failed one only waits to be dismissed. */
export function isPending({ state }: WaitingRun): boolean {
  return state.kind !== 'failed'
}

/** Whether what the place would start is already on its way, so nothing there may change; a failed run locks nothing. */
export function isPlaceLocked({ entries, isStarting }: { entries: readonly WaitingRun[]; isStarting: boolean }): boolean {
  return isStarting || entries.some(isPending)
}

/** The assign and audio runs of the queue that work on any of the videos. */
export function waitingWith(waiting: readonly WaitingRun[], videos: readonly string[]): WaitingRun[] {
  return waiting.filter((entry) => {
    const place = placeOfWaiting(entry)
    switch (place.kind) {
      case 'assign':
        return place.source !== null && videos.includes(place.source)
      case 'audio':
        return place.videos.some((video) => videos.includes(video))
      case 'inbox':
      case 'library':
      case 'undo':
        return false
    }
  })
}

/** The runs of the queue that belong to one place, oldest first. */
export function waitingAt(waiting: readonly WaitingRun[], key: PlaceKey): WaitingRun[] {
  return waiting.filter((entry) => placeKeyOf(placeOfWaiting(entry)) === key)
}

export type JoinedRun = { id: string; place: RunPlace }

/**
 * Which runs the page starts to follow after a status: the active one, and those that ended between two statuses.
 * A place still following a run keeps it; its next run stays in `expected` until then. A server that quits has
 * emptied its queue, so a run gone from it has not begun.
 */
export function joinDecision(
  { activeRun, waiting, quitting }: QueueStatus,
  page: {
    /** Runs the page knew of before it asked for the status, and has not joined. */
    expected: ReadonlyMap<string, RunPlace>
    /** Every run the page has ever joined. */
    joined: ReadonlySet<string>
    /** Runs the user took out of the queue. */
    removed: ReadonlySet<string>
    occupied: ReadonlySet<PlaceKey>
  },
): { join: JoinedRun[]; expected: Map<string, RunPlace> } {
  if (quitting) return { join: [], expected: new Map() }
  const activePlace = activeRun === null ? null : placeOfActive(activeRun)
  const queued = new Set(waiting.map(({ id }) => id))
  const begun: JoinedRun[] = [...page.expected]
    .filter(([id]) => !queued.has(id) && id !== activeRun?.id)
    .map(([id, place]) => ({ id, place }))
  if (activeRun !== null && activePlace !== null) begun.push({ id: activeRun.id, place: page.expected.get(activeRun.id) ?? activePlace })

  const expected = new Map(waiting.filter((entry) => isPending(entry) && !page.removed.has(entry.id)).map((entry) => [entry.id, placeOfWaiting(entry)]))
  const occupied = new Set(page.occupied)
  const join: JoinedRun[] = []
  for (const run of begun) {
    if (page.joined.has(run.id) || page.removed.has(run.id)) continue
    const key = placeKeyOf(run.place)
    if (occupied.has(key)) expected.set(run.id, run.place)
    else {
      occupied.add(key)
      join.push(run)
    }
  }
  return { join, expected }
}

/** How the source folder gets its plan: made now, read from the run that waits with it, or made once the queue is empty. */
export type InboxStep = { kind: 'plan' } | { kind: 'reload'; excludedKeys: readonly string[] } | { kind: 'wait' }

export function inboxStep({ activeRun, waiting, quitting }: QueueStatus): InboxStep {
  if (quitting) return { kind: 'wait' }
  const pending = waiting.filter(isPending)
  for (const { what } of pending) if (what.kind === 'inbox') return { kind: 'reload', excludedKeys: what.excludedKeys }
  return activeRun !== null || pending.length > 0 ? { kind: 'wait' } : { kind: 'plan' }
}

/** The items left out of the library plan a run waits with; null when none waits with one. */
export function waitingLibraryChoice(waiting: readonly WaitingRun[]): readonly string[] | null {
  for (const { what } of waiting.filter(isPending)) if (what.kind === 'library') return what.excludedKeys
  return null
}

function placeOfActive(run: ActiveRun): RunPlace | null {
  switch (run.kind) {
    case 'planning':
      return null
    case 'undoing':
      return { kind: 'undo' }
    case 'applying':
      switch (run.slot) {
        case 'inbox':
          return { kind: 'inbox' }
        case 'library':
          return { kind: 'library', tab: run.tab }
        case 'unmatched':
          return { kind: 'assign', tab: run.tab, source: null }
        case 'audio':
          return { kind: 'audio', tab: run.tab, videos: [] }
      }
  }
}

/** A run this page followed; the tab of an assigned video is the library it goes to. */
export type FollowedRun =
  | { kind: 'inboxApply' }
  | { kind: 'libraryApply' | 'assignApply'; tab: 'movies' | 'shows' }
  | { kind: 'audioApply' }
  | { kind: 'undo' }

/** What the page loads again: `plan` builds a new plan, `reload` reads the items of the open one, `drop` closes it. */
export interface RefreshDecision {
  rescan: LibraryTab[]
  inbox: 'plan' | 'reload' | 'keep'
  libraryPlan: 'reload' | 'drop' | 'keep'
}

/** What to load again once a run has ended or was lost from sight; a plan owed is made only when nothing else goes on, see {@link inboxStep}. */
export function refreshDecision(run: FollowedRun, end: 'finished' | 'failed' | 'lost', inbox: PlanState['kind'] | 'waiting'): RefreshDecision {
  switch (end) {
    case 'lost':
      return { rescan: [], inbox: 'keep', libraryPlan: 'keep' }
    case 'finished':
    case 'failed': {
      const touched = tabsTouchedBy(run)
      const rescan = LIBRARY_TABS.filter((tab) => touched.includes(tab))
      const libraryPlan = run.kind === 'libraryApply' ? 'drop' : 'reload'
      return { rescan, inbox: touched.includes('inbox') ? 'plan' : inbox === 'ready' ? 'reload' : 'keep', libraryPlan }
    }
  }
}

/** The tabs whose content is out of date after a run finishes. */
export function tabsTouchedBy(run: FollowedRun): Tab[] {
  switch (run.kind) {
    case 'inboxApply':
    case 'undo':
      return [...TABS]
    case 'libraryApply':
      return [run.tab]
    case 'assignApply':
      return ['unmatched', run.tab]
    // no page of titles shows the audio tracks
    case 'audioApply':
      return []
  }
}
