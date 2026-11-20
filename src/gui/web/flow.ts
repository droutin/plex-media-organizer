export type Tab = 'inbox' | 'movies' | 'shows' | 'unmatched'

type LibraryTab = Exclude<Tab, 'inbox'>

const ALL_TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

/** What the GUI starts when it opens, all at once: the inbox plan and one scan per library tab. */
export function startSequence(): Array<{ kind: 'inboxPlan' } | { kind: 'scan'; tab: LibraryTab }> {
  return [{ kind: 'inboxPlan' }, { kind: 'scan', tab: 'movies' }, { kind: 'scan', tab: 'shows' }, { kind: 'scan', tab: 'unmatched' }]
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
