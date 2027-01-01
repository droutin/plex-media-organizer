import { isPlannedOverwrite } from './planDetail.ts'
import type { PlanRow } from './types.ts'

const CHANGED_REASON = 'Súbor sa medzitým zmenil; prepočítaj plán.'

/**
 * Marks a `Planned` row as `Conflict` when the disk no longer matches what the plan assumed: a moved
 * file lost its source or found its destination taken, a write that must not overwrite found its target
 * present or lost every video it is for, or a write into a video lost that video. The video is read from `source`, because in an organize plan
 * `destination` is the place the video moves to and does not exist yet.
 */
export function revalidatePlanRows(rows: readonly PlanRow[], exists: (path: string) => boolean): PlanRow[] {
  return rows.map((row) => (row.status === 'Planned' && isStale(row, exists) ? { ...row, status: 'Conflict', reason: CHANGED_REASON } : row))
}

function isStale(row: PlanRow, exists: (path: string) => boolean): boolean {
  switch (row.action) {
    case 'Move':
    case 'MoveSidecar':
    case 'MoveUnmatched':
      return !exists(row.source) || exists(row.destination)
    case 'WriteNfo':
    case 'SaveArtwork':
      return hasLostVideos(row, exists) || (isNewFile(row) && exists(row.destination))
    case 'WriteTags':
    case 'EditAudio':
      return !exists(row.source)
    case 'Skip':
    case 'Review':
    case 'None':
    case 'RemoveDirectory':
      return false
  }
}

// written anyway, the file would be left alone in a folder its videos have left
function hasLostVideos({ videoSources = [] }: PlanRow, exists: (path: string) => boolean): boolean {
  return videoSources.length > 0 && !videoSources.some(exists)
}

function isNewFile(row: PlanRow): boolean {
  return (row.payload?.kind === 'nfo' || row.payload?.kind === 'artwork') && !isPlannedOverwrite(row)
}
