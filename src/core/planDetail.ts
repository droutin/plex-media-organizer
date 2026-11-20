import { basename, dirname } from 'node:path'
import { explorerFieldList, type ExplorerFieldEntry } from './metadata/explorerFields.ts'
import { samePath } from './paths.ts'
import { isAnchor, videoPath } from './planItems.ts'
import type { PlanRow, PlanStatus } from './types.ts'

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
  /** `previous` is the text the planned overwrite replaces; null when nothing is replaced. */
  nfos: Array<{ destination: string; content: string; previous: string | null; status: PlanStatus; reason: string }>
  /** `previousPath` is the existing image the planned overwrite replaces; null when nothing is replaced. */
  artwork: Array<{
    source: string
    fileName: string
    destination: string
    previewUrl: string
    previousPath: string | null
    hidden: boolean
    status: PlanStatus
    reason: string
  }>
  sidecars: Array<{ source: string; destination: string; status: PlanStatus; reason: string }>
}

/** The disk reads {@link withPreviousFiles} needs, injected so the detail stays pure. */
export interface PreviousFileReader {
  /** The file's text, or null when it is missing or unreadable. */
  readText: (path: string) => string | null
  exists: (path: string) => boolean
}

/** Whether the row will replace a file that is already there, as opposed to creating one. */
export function isPlannedOverwrite(row: PlanRow): boolean {
  const { payload } = row
  if (row.status !== 'Planned') return false
  switch (payload?.kind) {
    case 'nfo':
      return payload.overwrite !== 'no'
    case 'artwork':
      return payload.overwrite
    case 'matroskaTags':
    case 'mp4Properties':
    case undefined:
      return false
  }
}

/** Fills in what the planned overwrites in `rows` replace, read through `files`. */
export function withPreviousFiles(detail: PlanItemDetail, rows: PlanRow[], files: PreviousFileReader): PlanItemDetail {
  const replaces = (destination: string) => rows.some((row) => isPlannedOverwrite(row) && samePath(row.destination, destination))
  return {
    ...detail,
    nfos: detail.nfos.map((nfo) => ({ ...nfo, previous: replaces(nfo.destination) ? files.readText(nfo.destination) : null })),
    artwork: detail.artwork.map((image) => ({
      ...image,
      previousPath: replaces(image.destination) && files.exists(image.destination) ? image.destination : null,
    })),
  }
}

export function buildPlanItemDetail(rows: PlanRow[], source: string): PlanItemDetail | null {
  const clicked = rows.filter((row) => samePath(row.source, source))
  const first = clicked[0]
  if (first === undefined) return null

  const anchor =
    clicked.find(isAnchor) ??
    first.videoSources?.flatMap((owner) => rows.filter((row) => isAnchor(row) && samePath(row.source, owner))).at(0)
  if (anchor === undefined) return detailWithoutVideo(first)

  const video = videoPath(anchor)
  const owned = rows.filter((row) => row.videoSources?.some((owner) => samePath(owner, anchor.source)))
  return {
    row: pickRow(anchor),
    name: { from: basename(anchor.source), to: basename(video) },
    folder: { from: dirname(anchor.source), to: dirname(video) },
    tags: tagsOf(owned),
    nfos: nfosOf(owned),
    artwork: artworkOf(owned),
    sidecars: sidecarsOf(owned),
  }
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

function tagsOf(owned: PlanRow[]): TagsDetail | null {
  return (
    owned
      .filter((row) => row.action === 'WriteTags')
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

function nfosOf(owned: PlanRow[]): PlanItemDetail['nfos'] {
  return owned.flatMap(({ action, destination, status, reason, payload }) =>
    action === 'WriteNfo' && payload?.kind === 'nfo' ? [{ destination, content: payload.content, previous: null, status, reason }] : [],
  )
}

function artworkOf(owned: PlanRow[]): PlanItemDetail['artwork'] {
  return owned.flatMap(({ action, source, destination, status, reason, payload }) =>
    action === 'SaveArtwork' && payload?.kind === 'artwork'
      ? [
          {
            source,
            fileName: basename(destination),
            destination,
            previewUrl: payload.previewUrl,
            previousPath: null,
            hidden: payload.hidden,
            status,
            reason,
          },
        ]
      : [],
  )
}

function sidecarsOf(owned: PlanRow[]): PlanItemDetail['sidecars'] {
  return owned.flatMap(({ action, source, destination, status, reason }) =>
    action === 'MoveSidecar' ? [{ source, destination, status, reason }] : [],
  )
}
