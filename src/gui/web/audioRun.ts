import { trackLabel } from '../../core/audioTracks.ts'
import { audioSuccess, trackCountLabel } from './audioView.ts'
import type { RunState } from './runState.ts'
import { fileName, showName, stoppedText } from './runText.ts'
import type { RunControls } from './useRun.ts'
import type { ShownAudio } from './useWorkspace.ts'

/** How an audio run ended, for the row whose videos were in it. */
export interface AudioResult {
  /** Null when nothing was written. */
  success: string | null
  problems: Array<{ file: string; reason: string }>
  /** What else there is to know; null after a run that got to its end. */
  note: string | null
}

const UNSEEN_NOTE = 'Zmena stôp medzitým skončila. Ako dopadla, uvidíš v Procesoch.'

/** The videos of the run; one the page only met running names them with its first event. */
export function editedVideos(run: Pick<ShownAudio, 'videos'> | null, { items }: Pick<RunState, 'items'>): readonly string[] {
  if (run === null) return []
  return items.length > 0 ? items.map((item) => item.key) : run.videos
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

/** The title and the tracks the run changes in the video it is at; null until its first change says what they are. */
export function audioRunSubtitle({ items, itemRows, currentRow }: Pick<RunState, 'items' | 'itemRows' | 'currentRow'>): string | null {
  const edit = currentRow?.audioEdit ?? itemRows.findLast((entry) => entry.row.audioEdit !== undefined)?.row.audioEdit
  const item = items.find((candidate) => candidate.key === edit?.video)
  if (edit === undefined || item === undefined) return null
  const changed = edit.tracks.filter((track) => edit.removedIds.includes(track.id) || track.id === edit.mainId)
  const [first] = changed
  const title = item.episode === null ? item.title : showName(item.episode.show)
  return `${title}, ${first !== undefined && changed.length === 1 ? trackLabel(first) : trackCountLabel(changed.length)}`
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
