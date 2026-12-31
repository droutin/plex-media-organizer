import { basename, dirname } from 'node:path'
import { explorerFieldList, type ExplorerFieldEntry } from './metadata/explorerFields.ts'
import { samePath } from './paths.ts'
import { isAnchor, itemKeyResolver, videoPath } from './planItems.ts'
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
    /** Key of the plan item the image's row belongs to. */
    itemKey: string
    fileName: string
    destination: string
    previewUrl: string
    previousPath: string | null
    hidden: boolean
    status: PlanStatus
    reason: string
  }>
  sidecars: Array<{ itemKey: string; source: string; destination: string; status: PlanStatus; reason: string }>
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
  const itemKeyOf = itemKeyResolver(rows)
  // an episode's thumbnail has the season folder as its source too, so the folder's own rows are found by the item
  const shared = rows.filter((row) => samePath(itemKeyOf(row), source))
  if ((shared[0]?.videoSources?.length ?? 0) > 1 && !shared.some(isAnchor)) return folderDetail(shared, itemKeyOf)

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
    artwork: artworkOf(owned, itemKeyOf),
    sidecars: sidecarsOf(owned, itemKeyOf),
  }
}

/** A folder several videos share: only the files it gets itself. */
function folderDetail(shared: PlanRow[], itemKeyOf: (row: PlanRow) => string): PlanItemDetail {
  const first = shared[0]!
  const name = basename(first.source)
  return {
    row: pickRow(first),
    name: { from: name, to: name },
    folder: { from: first.source, to: first.source },
    tags: null,
    nfos: nfosOf(shared),
    artwork: artworkOf(shared, itemKeyOf),
    sidecars: [],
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

function artworkOf(owned: PlanRow[], itemKeyOf: (row: PlanRow) => string): PlanItemDetail['artwork'] {
  return owned.flatMap((row) => {
    const { action, destination, status, reason, payload } = row
    return action === 'SaveArtwork' && payload?.kind === 'artwork'
      ? [
          {
            itemKey: itemKeyOf(row),
            fileName: basename(destination),
            destination,
            previewUrl: payload.previewUrl,
            previousPath: null,
            hidden: payload.hidden,
            status,
            reason,
          },
        ]
      : []
  })
}

function sidecarsOf(owned: PlanRow[], itemKeyOf: (row: PlanRow) => string): PlanItemDetail['sidecars'] {
  return owned.flatMap((row) => {
    const { action, source, destination, status, reason } = row
    return action === 'MoveSidecar' ? [{ itemKey: itemKeyOf(row), source, destination, status, reason }] : []
  })
}
