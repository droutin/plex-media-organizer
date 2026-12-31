/** What the page shows; `closed` carries the error of a run that failed while the program was ending. */
export type Screen =
  | { kind: 'tabs' }
  | { kind: 'settings'; firstRun: boolean }
  /** `undoOf` is the run whose undo dialog opens at once. */
  | { kind: 'processes'; undoOf?: string }
  | { kind: 'quitting' }
  | { kind: 'closed'; runError: string | null }

/** The screen after a request to open `next`; a request that comes late never replaces the end of the program. */
export function navigate(current: Screen, next: Screen): Screen {
  switch (current.kind) {
    case 'quitting':
    case 'closed':
      return current
    case 'tabs':
    case 'settings':
    case 'processes':
      return next
  }
}
