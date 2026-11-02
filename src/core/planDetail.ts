import { basename, dirname } from 'node:path'
import { explorerFieldList, type ExplorerFieldEntry } from './metadata/explorerFields.ts'
import { isUnderPath, samePath } from './paths.ts'
import type { MediaType, PlanAction, PlanRow, PlanStatus } from './types.ts'

/** The tag block of one video: what Explorer will show after the tag write. */
export type TagsDetail =
  | { container: 'MKV'; title: string; fields: ExplorerFieldEntry[]; coverUrl: string | null; status: PlanStatus; reason: string }
  | { container: 'MP4'; title: string; fields: ExplorerFieldEntry[]; status: PlanStatus; reason: string }

/** What one video will look like after the run, assembled from its plan rows. */
export interface PlanItemDetail {
  /** The video's anchor row, or the clicked row when no video is behind it. */
  row: Pick<PlanRow, 'action' | 'mediaType' | 'source' | 'destination' | 'status' | 'reason'>
  name: { from: string; to: string }
  folder: { from: string; to: string }
  tags: TagsDetail | null
  nfos: Array<{ destination: string; content: string; status: PlanStatus; reason: string }>
  artwork: Array<{ fileName: string; destination: string; previewUrl: string; hidden: boolean; status: PlanStatus; reason: string }>
  sidecars: Array<{ source: string; destination: string; status: PlanStatus; reason: string }>
}

const ANCHOR_ACTIONS: ReadonlySet<PlanAction> = new Set<PlanAction>(['Move', 'None', 'Review'])
const VIDEO_MEDIA_TYPES: ReadonlySet<PlanRow['mediaType']> = new Set<MediaType>(['Movie', 'MovieExtra', 'TV'])
const FOLDER_ACTIONS: ReadonlySet<PlanAction> = new Set<PlanAction>(['SaveArtwork', 'WriteNfo'])

export function buildPlanItemDetail(rows: PlanRow[], source: string): PlanItemDetail | null {
  const clicked = rows.filter((row) => samePath(row.source, source))
  const first = clicked[0]
  if (first === undefined) return null

  const anchors = rows.filter(isAnchor)
  const anchor =
    clicked.find(isAnchor) ??
    (FOLDER_ACTIONS.has(first.action) ? anchors.find((candidate) => isUnderPath(videoPath(candidate), source)) : undefined)
  if (anchor === undefined) return detailWithoutVideo(first)

  const video = videoPath(anchor)
  const written = anchor.status !== 'Conflict'
  return {
    row: pickRow(anchor),
    name: { from: basename(anchor.source), to: basename(video) },
    folder: { from: dirname(anchor.source), to: dirname(video) },
    tags: written ? tagsOf(rows, anchor) : null,
    nfos: written ? nfosOf(rows, anchor, video) : [],
    artwork: written ? artworkOf(rows, video) : [],
    sidecars: written ? sidecarsOf(rows, anchor) : [],
  }
}

// A video row: a Review row of an unmatched file in tag mode has mediaType 'Unknown' and is not one.
function isAnchor(row: PlanRow): boolean {
  return ANCHOR_ACTIONS.has(row.action) && VIDEO_MEDIA_TYPES.has(row.mediaType)
}

function detailWithoutVideo(row: PlanRow): PlanItemDetail {
  const target = row.destination === '' ? row.source : row.destination
  return {
    row: pickRow(row),
    name: { from: basename(row.source), to: basename(target) },
    folder: { from: dirname(row.source), to: dirname(target) },
    tags: null,
    nfos: [],
    artwork: [],
    sidecars: [],
  }
}

function pickRow(row: PlanRow): PlanItemDetail['row'] {
  const { action, mediaType, source, destination, status, reason } = row
  return { action, mediaType, source, destination, status, reason }
}

// A tag-in-place Review row names the video's target, but the metadata goes to the file where it is.
function videoPath(anchor: PlanRow): string {
  return anchor.action === 'Review' ? anchor.source : anchor.destination
}

function tagsOf(rows: PlanRow[], anchor: PlanRow): TagsDetail | null {
  return (
    rows
      .filter((row) => row.action === 'WriteTags' && samePath(row.source, anchor.source))
      .map(tagsDetail)
      .find((detail): detail is TagsDetail => detail !== null) ?? null
  )
}

function tagsDetail(row: PlanRow): TagsDetail | null {
  const { payload, status, reason } = row
  if (payload?.kind === 'matroskaTags') {
    return {
      container: 'MKV',
      title: payload.segmentTitle,
      fields: explorerFieldList(payload.fields),
      coverUrl: payload.coverUrl,
      status,
      reason,
    }
  }
  if (payload?.kind === 'mp4Properties') {
    return { container: 'MP4', title: payload.expectedTitle, fields: explorerFieldList(payload.fields), status, reason }
  }
  return null
}

function nfosOf(rows: PlanRow[], anchor: PlanRow, video: string): PlanItemDetail['nfos'] {
  return rows.flatMap(({ action, source, destination, status, reason, payload }) =>
    action === 'WriteNfo' &&
    payload?.kind === 'nfo' &&
    (samePath(source, anchor.source) || isUnderPath(video, source))
      ? [{ destination, content: payload.content, status, reason }]
      : [],
  )
}

function artworkOf(rows: PlanRow[], video: string): PlanItemDetail['artwork'] {
  return rows.flatMap(({ action, source, destination, status, reason, payload }) =>
    action === 'SaveArtwork' && payload?.kind === 'artwork' && isUnderPath(video, source)
      ? [{ fileName: basename(destination), destination, previewUrl: payload.previewUrl, hidden: payload.hidden, status, reason }]
      : [],
  )
}

function sidecarsOf(rows: PlanRow[], anchor: PlanRow): PlanItemDetail['sidecars'] {
  return rows.flatMap(({ action, source, destination, status, reason, ownerSource }) =>
    action === 'MoveSidecar' && ownerSource !== undefined && samePath(ownerSource, anchor.source)
      ? [{ source, destination, status, reason }]
      : [],
  )
}
