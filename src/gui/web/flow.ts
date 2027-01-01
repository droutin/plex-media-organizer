import type { ActiveRun } from '../protocol.ts'
import type { PlanState } from './planState.ts'

export type Tab = 'inbox' | 'movies' | 'shows' | 'unmatched'

type LibraryTab = Exclude<Tab, 'inbox'>

/** What a tab is doing, as the navigation shows it. */
export type TabStatus = { kind: 'busy' } | { kind: 'none' } | { kind: 'ready'; count: number } | { kind: 'error'; reason: string }

export const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

/** The scans the GUI starts when it opens; they only read, so they run next to any operation. */
export const LIBRARY_TABS: readonly LibraryTab[] = ['movies', 'shows', 'unmatched']

/**
 * What the page does when it opens: `inbox` says how the source folder gets its plan, `library` which library
 * plan or run to join, `assign` the run of an assigned video, `audio` the one that changes audio tracks, `open` where the run is
 * shown. Only one operation runs at a time, so the inbox waits for a run that is not its own.
 */
export interface StartDecision {
  inbox: 'plan' | 'joinPlanning' | 'joinApply' | 'wait'
  library: Extract<ActiveRun, { slot: 'library' }> | null
  assign: Extract<ActiveRun, { slot: 'unmatched' }> | null
  audio: Extract<ActiveRun, { slot: 'audio' }> | null
  open: Tab | 'processes' | null
}

export function startDecision(run: ActiveRun | null): StartDecision {
  const nothing = { library: null, assign: null, audio: null }
  if (run === null) return { ...nothing, inbox: 'plan', open: null }
  if (run.kind === 'undoing') return { ...nothing, inbox: 'wait', open: 'processes' }
  switch (run.slot) {
    case 'inbox':
      return { ...nothing, inbox: run.kind === 'planning' ? 'joinPlanning' : 'joinApply', open: 'inbox' }
    case 'library':
      return { ...nothing, inbox: 'wait', library: run, open: run.tab }
    case 'unmatched':
      return { ...nothing, inbox: 'wait', assign: run, open: 'unmatched' }
    case 'audio':
      return { ...nothing, inbox: 'wait', audio: run, open: run.tab }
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

/** What to load again once a run has ended, was lost from sight, or did not start because another one is `busy`. */
export function refreshDecision(
  run: FollowedRun,
  end: 'finished' | 'failed' | 'lost' | 'busy',
  inbox: PlanState['kind'] | 'waiting',
): RefreshDecision {
  switch (end) {
    case 'busy':
      return { rescan: [], inbox: 'keep', libraryPlan: 'keep' }
    case 'lost':
      return { rescan: [], inbox: inbox === 'waiting' ? 'plan' : 'keep', libraryPlan: 'keep' }
    case 'finished':
    case 'failed': {
      const touched = tabsTouchedBy(run)
      const rescan = LIBRARY_TABS.filter((tab) => touched.includes(tab))
      const libraryPlan = run.kind === 'libraryApply' ? 'drop' : 'reload'
      if (touched.includes('inbox') || inbox === 'waiting') return { rescan, inbox: 'plan', libraryPlan }
      return { rescan, inbox: inbox === 'ready' ? 'reload' : 'keep', libraryPlan }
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
