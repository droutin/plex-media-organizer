import { isAnchor, keyOf } from './planItems.ts'
import type { PlanAction, PlanRow } from './types.ts'

const STEP_RANK: Record<PlanAction, number> = {
  Move: 0,
  MoveUnmatched: 0,
  None: 0,
  Review: 0,
  Skip: 0,
  MoveSidecar: 1,
  WriteTags: 2,
  WriteNfo: 3,
  SaveArtwork: 4,
  RemoveDirectory: 5,
}

/**
 * Splits rows into one group per video, in the order of the plan: its move, sidecars, tags, NFO, images.
 * A step several videos share goes with the first of them that is not excluded; a row of no video is a
 * group of its own.
 */
export function groupRowsByVideo(rows: readonly PlanRow[]): PlanRow[][] {
  const videos = new Map<string, PlanRow>()
  for (const row of rows) if (isAnchor(row)) videos.set(keyOf(row.source), row)

  const groups: PlanRow[][] = []
  const groupByVideo = new Map<string, PlanRow[]>()
  for (const row of rows) {
    const video = videoOf(row, videos)
    const group = video === null ? undefined : groupByVideo.get(video)
    if (group) {
      group.push(row)
      continue
    }
    const started = [row]
    groups.push(started)
    if (video !== null) groupByVideo.set(video, started)
  }
  return groups.map((group) => group.sort((a, b) => STEP_RANK[a.action] - STEP_RANK[b.action]))
}

function videoOf(row: PlanRow, videos: ReadonlyMap<string, PlanRow>): string | null {
  if (isAnchor(row)) return keyOf(row.source)
  const owners = (row.videoSources ?? []).map(keyOf).filter((owner) => videos.has(owner))
  // the plan never skips a video row itself, so a Skipped one was excluded by the user
  return owners.find((owner) => videos.get(owner)?.status !== 'Skipped') ?? owners[0] ?? null
}
