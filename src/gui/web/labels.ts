import type { Tab } from './flow.ts'
import type { PlanAction, PlanStatus } from '../../core/types.ts'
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
  Restored: 'Obnovené',
  Pending: 'Čaká',
}

export const STEP_LABELS: Record<PlanAction, string> = {
  Move: 'Presun',
  MoveUnmatched: 'Presun do nerozpoznaných',
  MoveSidecar: 'Titulky a prílohy',
  WriteTags: 'Tagy',
  WriteNfo: 'NFO',
  SaveArtwork: 'Obrázky',
  EditAudio: 'Zvukové stopy',
  RemoveDirectory: 'Prázdny priečinok',
  Skip: 'Preskočiť',
  Review: 'Na kontrolu',
  None: 'Bez zmeny',
}

/** What a run is doing while it is in a step. */
export const RUNNING_STEP_LABELS: Record<PlanAction, string> = {
  Move: 'Presúvam video…',
  MoveUnmatched: 'Presúvam do nerozpoznaných…',
  MoveSidecar: 'Presúvam titulky a prílohy…',
  WriteTags: 'Zapisujem tagy…',
  WriteNfo: 'Zapisujem NFO…',
  SaveArtwork: 'Ukladám obrázok…',
  EditAudio: 'Mením zvukové stopy…',
  RemoveDirectory: 'Odstraňujem prázdny priečinok…',
  Skip: 'Preskakujem…',
  Review: 'Preskakujem…',
  None: 'Bez zmeny…',
}

export const TAB_LABELS: Record<Tab, string> = {
  inbox: 'Nové videá',
  movies: 'Filmy',
  shows: 'Seriály',
  unmatched: 'Nerozpoznané',
}
