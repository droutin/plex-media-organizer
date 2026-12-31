import type { ActiveRun } from '../protocol.ts'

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

/** The tabs whose content is out of date after a run finishes. */
export function tabsTouchedBy(
  run: { kind: 'inboxApply' } | { kind: 'libraryApply'; tab: 'movies' | 'shows' } | { kind: 'undo' },
): Tab[] {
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
