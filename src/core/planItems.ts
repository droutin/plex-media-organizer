import { basename, dirname, extname, relative } from 'node:path'
import { episodeTitleFromName } from './episodeTitle.ts'
import { POSTER_FILE } from './metadata/artwork.ts'
import { isUnderPath, stripTrailingSep } from './paths.ts'
import type { EpisodeRef, MediaType, PlanAction, PlanRow, PlanStatus } from './types.ts'

/** What a plan item stands for: one video, a folder several videos share, or a file with no video. */
export type PlanItemKind = 'video' | 'folder' | 'other'

/** One line of the plan view: a video with every step that belongs to it; `key` is the source its detail opens. */
export interface PlanItem {
  key: string
  kind: PlanItemKind
  name: string
  title: string
  /** Preview of the poster the run saves for this item; null when it saves none. */
  posterUrl: string | null
  from: string
  folder: string
  status: PlanStatus
  reason: string
  /** Reasons of the item's other rows that will not run as planned, each once. */
  notes: string[]
  steps: Array<{ action: PlanAction; count: number }>
  /** The episode of a TV video item; null for every other item. */
  episode: EpisodeRef | null
}

const ANCHOR_ACTIONS: ReadonlySet<PlanAction> = new Set<PlanAction>(['Move', 'None', 'Review'])
const VIDEO_MEDIA_TYPES: ReadonlySet<PlanRow['mediaType']> = new Set<MediaType>(['Movie', 'MovieExtra', 'TV'])

// Most serious first: the item shows the first status any of its rows has.
const STATUS_SEVERITY: readonly PlanStatus[] = [
  'Conflict', 'Failed', 'NeedsReview', 'Planned', 'Moved', 'Written', 'Restored', 'Removed', 'AlreadyCorrect', 'Skipped',
]

const NOTE_STATUSES: ReadonlySet<PlanStatus> = new Set<PlanStatus>(['Conflict', 'Failed', 'NeedsReview', 'Skipped'])

const STEP_ORDER: readonly PlanAction[] = [
  'Move', 'MoveUnmatched', 'MoveSidecar', 'WriteTags', 'WriteNfo', 'SaveArtwork', 'EditAudio', 'RemoveDirectory',
]

// A video row: a Review row of an unmatched file in tag mode has mediaType 'Unknown' and is not one.
export function isAnchor(row: PlanRow): boolean {
  return ANCHOR_ACTIONS.has(row.action) && VIDEO_MEDIA_TYPES.has(row.mediaType)
}

// A tag-in-place Review row names the video's target, but the metadata goes to the file where it is.
export function videoPath(anchor: PlanRow): string {
  return anchor.action === 'Review' ? anchor.source : anchor.destination
}

export function buildPlanItems(rows: readonly PlanRow[], libraryRoots: readonly string[]): PlanItem[] {
  const items = [...groupRows(rows).groups.values()].map((group) => toItem(group, libraryRoots))
  const isMovie = (item: PlanItem) => item.kind === 'video' && item.episode === null
  const byTitle = Map.groupBy(items.filter(isMovie), (item) => item.title)
  // two versions of one movie keep the tags in their file names that tell them apart
  const isAmbiguous = (item: PlanItem) => isMovie(item) && byTitle.get(item.title)!.length > 1
  return items.map((item) => (isAmbiguous(item) ? { ...item, title: basename(item.name, extname(item.name)) } : item))
}

/** Finds the {@link PlanItem.key} of a row of `rows`, also of a copy whose status changed during a run. */
export function itemKeyResolver(rows: readonly PlanRow[]): (row: PlanRow) => string {
  const { groups, groupOf } = groupRows(rows)
  return (row) => keyRow(groups.get(groupOf(row))!).source
}

function groupRows(rows: readonly PlanRow[]): { groups: Map<string, PlanRow[]>; groupOf: (row: PlanRow) => string } {
  const videos = new Set(rows.filter(isAnchor).map((row) => keyOf(row.source)))
  const groupOf = (row: PlanRow) => groupKey(row, videos)
  const groups = new Map<string, PlanRow[]>()
  for (const row of rows) {
    const key = groupOf(row)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return { groups, groupOf }
}

// The row whose source names the item.
function keyRow(group: readonly PlanRow[]): PlanRow {
  return group.find(isAnchor) ?? group[0]!
}

function groupKey(row: PlanRow, videos: ReadonlySet<string>): string {
  if (isAnchor(row)) return keyOf(row.source)
  const owners = row.videoSources ?? []
  const [owner] = owners
  const ownerKey = owners.length === 1 && owner !== undefined ? keyOf(owner) : null
  return ownerKey !== null && videos.has(ownerKey) ? ownerKey : keyOf(row.source)
}

/** Whether the rows of one item are the files several videos share. */
export function isSharedFolder(group: readonly PlanRow[]): boolean {
  return !group.some(isAnchor) && (group[0]?.videoSources?.length ?? 0) > 1
}

// Same normalization as samePath, so one key stands for every spelling of a path.
export function keyOf(path: string): string {
  return stripTrailingSep(path).toLowerCase()
}

function toItem(group: PlanRow[], libraryRoots: readonly string[]): PlanItem {
  const anchor = group.find(isAnchor)
  const first = keyRow(group)
  const status = STATUS_SEVERITY.find((candidate) => group.some((row) => row.status === candidate)) ?? first.status
  const kind: PlanItemKind = anchor ? 'video' : isSharedFolder(group) ? 'folder' : 'other'
  // A planned item explains itself by its video row; artwork reasons only repeat the step name.
  const reason =
    status === 'Planned' ? (anchor?.reason ?? '') : ([first, ...group].find((row) => row.status === status)?.reason ?? '')
  const target = anchor ? videoPath(anchor) : kind === 'folder' ? first.source : first.destination || first.source
  return {
    key: first.source,
    kind,
    name: basename(target),
    title: titleOf(kind, anchor, target),
    posterUrl: posterUrlOf(group),
    from: basename(first.source),
    folder: shortFolder(kind === 'folder' ? target : dirname(target), libraryRoots),
    status,
    reason,
    notes: [...new Set(group.filter((row) => NOTE_STATUSES.has(row.status) && row.reason !== '').map((row) => row.reason))].filter(
      (note) => note !== reason,
    ),
    steps: stepsOf(group),
    episode: anchor?.episode ?? null,
  }
}

// A movie's folder names it without the release tags its file may carry.
function titleOf(kind: PlanItemKind, anchor: PlanRow | undefined, target: string): string {
  const name = basename(target)
  if (kind === 'folder') return name
  const baseName = basename(name, extname(name))
  if (anchor?.mediaType === 'TV') return episodeTitleFromName(baseName)
  const folder = basename(dirname(target))
  return anchor?.mediaType === 'Movie' && folder !== '' && baseName.startsWith(folder) ? folder : baseName
}

// A season poster and an episode thumbnail have other file names.
function posterUrlOf(group: readonly PlanRow[]): string | null {
  for (const { status, destination, payload } of group) {
    if (status === 'Planned' && payload?.kind === 'artwork' && basename(destination) === POSTER_FILE) return payload.previewUrl
  }
  return null
}

function stepsOf(group: readonly PlanRow[]): PlanItem['steps'] {
  return STEP_ORDER.map((action) => ({
    action,
    count: group.filter((row) => row.action === action && row.status === 'Planned').length,
  })).filter((step) => step.count > 0)
}

function shortFolder(folder: string, libraryRoots: readonly string[]): string {
  const root = libraryRoots.find((candidate) => candidate !== '' && isUnderPath(folder, candidate))
  return root === undefined ? folder : relative(root, folder)
}
