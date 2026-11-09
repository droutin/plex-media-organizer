import type { PlanAction, PlanStatus, RunMode } from '../../core/types.ts'
import type { UndoRow } from '../../core/undoPlan.ts'

/** Every status a badge can show: plan, run and undo statuses. */
export type BadgeStatus = PlanStatus | UndoRow['status']

export const STATUS_LABELS: Record<BadgeStatus, string> = {
  Planned: 'Naplánované',
  Skipped: 'Preskočené',
  NeedsReview: 'Na kontrolu',
  AlreadyCorrect: 'Už v poriadku',
  Conflict: 'Konflikt',
  Moved: 'Presunuté',
  Failed: 'Zlyhalo',
  Removed: 'Odstránené',
  Written: 'Zapísané',
  Deleted: 'Zmazané',
  Pending: 'Čaká',
}

/** The name a mode has on its menu button; every screen of that mode uses the same word. */
export const MODE_LABELS: Record<RunMode, string> = {
  Preview: 'Náhľad',
  Apply: 'Usporiadať',
  Tag: 'Doplniť metadáta',
}

export const STEP_LABELS: Record<PlanAction, string> = {
  Move: 'Presun',
  MoveUnmatched: 'Presun do nerozpoznaných',
  MoveSidecar: 'Titulky a prílohy',
  WriteTags: 'Tagy',
  WriteNfo: 'NFO',
  SaveArtwork: 'Obrázky',
  RemoveDirectory: 'Prázdny priečinok',
  Skip: 'Preskočiť',
  Review: 'Na kontrolu',
  None: 'Bez zmeny',
}
