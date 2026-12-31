import { samePath } from './paths.ts'
import { isAnchor, keyOf, videoPath } from './planItems.ts'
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
  EditAudio: 5,
  RemoveDirectory: 6,
}

/**
 * Splits rows into one group per video, in the order of the plan: its move, sidecars, tags, NFO, images, audio tracks.
 * A step several videos share goes with the first of them that is not excluded; the run hands it over when
 * that video does not get in place. A row of no video is a group of its own.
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
  return groups.map((group) => group.sort(byStep))
}

/** Whether a video row's file is where its metadata goes, after the run has processed the row. */
export function isInPlace(video: PlanRow): boolean {
  return video.status === 'Moved' || samePath(video.source, videoPath(video))
}

/** Moves a shared step to the first of `later` whose video also needs it and is not excluded; false when there is none. */
export function handOver(row: PlanRow, later: readonly PlanRow[][]): boolean {
  const owners = new Set((row.videoSources ?? []).map(keyOf))
  const next = later.find(([video]) => video !== undefined && isAnchor(video) && video.status !== 'Skipped' && owners.has(keyOf(video.source)))
  if (next === undefined) return false
  next.push(row)
  next.sort(byStep)
  return true
}

function byStep(a: PlanRow, b: PlanRow): number {
  return STEP_RANK[a.action] - STEP_RANK[b.action]
}

function videoOf(row: PlanRow, videos: ReadonlyMap<string, PlanRow>): string | null {
  if (isAnchor(row)) return keyOf(row.source)
  const owners = (row.videoSources ?? []).map(keyOf).filter((owner) => videos.has(owner))
  // the plan never skips a video row itself, so a Skipped one was excluded by the user
  return owners.find((owner) => videos.get(owner)?.status !== 'Skipped') ?? owners[0] ?? null
}
