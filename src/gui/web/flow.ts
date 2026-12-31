import type { ActiveRun } from '../protocol.ts'
import type { PlanState } from './planState.ts'

export type Tab = 'inbox' | 'movies' | 'shows' | 'unmatched'

type LibraryTab = Exclude<Tab, 'inbox'>

/** What a tab is doing, as its label shows it. */
export type TabStatus = { kind: 'busy' } | { kind: 'none' } | { kind: 'ready'; count: number } | { kind: 'error'; reason: string }

const ALL_TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

/** The scans the GUI starts when it opens; they only read, so they run next to any operation. */
export const LIBRARY_TABS: readonly LibraryTab[] = ['movies', 'shows', 'unmatched']

/**
 * What the page does when it opens: `inbox` says how Not Sorted gets its content, `library` which library
 * plan or run to join, `open` where the run is shown. Only one operation runs at a time, so the inbox
 * waits for a run that is not its own.
 */
export interface StartDecision {
  inbox: 'plan' | 'joinPlanning' | 'joinApply' | 'wait'
  library: Extract<ActiveRun, { slot: 'library' }> | null
  open: Tab | 'undo' | null
}

export function startDecision(run: ActiveRun | null): StartDecision {
  if (run === null) return { inbox: 'plan', library: null, open: null }
  if (run.kind === 'undoing') return { inbox: 'wait', library: null, open: 'undo' }
  if (run.slot === 'library') return { inbox: 'wait', library: run, open: run.tab }
  return { inbox: run.kind === 'planning' ? 'joinPlanning' : 'joinApply', library: null, open: 'inbox' }
}

/** A run this page followed. */
export type FollowedRun = { kind: 'inboxApply' } | { kind: 'libraryApply'; tab: 'movies' | 'shows' } | { kind: 'undo' }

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
      return [...ALL_TABS]
    case 'libraryApply':
      return [run.tab]
  }
}

/** The mark after a tab name: dots while working, a dash without content, the item count when ready, `!` on error (the reason goes in the tooltip). */
export function tabStatusText(status: TabStatus): string {
  switch (status.kind) {
    case 'busy':
      return '…'
    case 'none':
      return '–'
    case 'ready':
      return String(status.count)
    case 'error':
      return '!'
  }
}
