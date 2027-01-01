import { audioSuccess } from './audioView.ts'
import type { RunState } from './runState.ts'
import { fileName, stoppedText } from './runText.ts'
import type { AudioStart, RunControls } from './useRun.ts'

/** How an audio run ended, for the row whose videos were in it. */
export interface AudioResult {
  /** Null when nothing was written. */
  success: string | null
  problems: Array<{ file: string; reason: string }>
  /** What else there is to know; null after a run that got to its end. */
  note: string | null
}

const UNSEEN_NOTE = 'Zmena stôp medzitým skončila. Ako dopadla, uvidíš v Procesoch.'

/** The videos of the run; a joined one names them with its first event. */
export function editedVideos(run: AudioStart | null, { items }: Pick<RunState, 'items'>): string[] {
  if (run === null) return []
  if (items.length > 0) return items.map((item) => item.key)
  return run.kind === 'start' ? run.edits.map((edit) => edit.video) : []
}

/** Null while the run has no result. */
export function audioResult({ state, hasEndedUnseen }: Pick<RunControls, 'state' | 'hasEndedUnseen'>): AudioResult | null {
  if (hasEndedUnseen) return { success: null, problems: [], note: UNSEEN_NOTE }
  const { outcome, itemRows } = state
  if (outcome?.kind !== 'apply') return null
  const rows = itemRows.filter((entry) => !entry.isLeftOut && entry.row.action === 'EditAudio').map((entry) => entry.row)
  const written = rows.flatMap((row) => (row.status === 'Written' && row.audioEdit !== undefined ? [row.audioEdit] : []))
  const failed = rows.filter((row) => row.status === 'Failed' || row.status === 'Conflict')
  return {
    success: written.length === 0 ? null : audioSuccess(written),
    problems: failed.map((row) => ({ file: fileName(row.source), reason: row.reason })),
    note: outcome.remainingVideos === 0 ? null : stoppedText(outcome.finishedVideos, outcome.remainingVideos, 'audio'),
  }
}

/** Whether the run has deleted a track or is about to; false until its first change says what it is. */
export function removesTracks({ itemRows, currentRow }: Pick<RunState, 'itemRows' | 'currentRow'>): boolean {
  return [...itemRows.map((entry) => entry.row), currentRow].some((row) => (row?.audioEdit?.removedIds.length ?? 0) > 0)
}

/** The part of the video in work that is done, from 0 to 1; writing the copy takes nearly all of the time. */
export function currentVideoPart({ activity }: Pick<RunState, 'activity'>): number {
  switch (activity?.kind) {
    case undefined:
      return 0
    case 'rewriting':
      return activity.percent / 100
    case 'checking':
    case 'replacing':
    case 'waitingForFile':
      return 1
  }
}
