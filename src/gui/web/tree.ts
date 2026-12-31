import type { MovieNode, ShowNode } from '../../core/library/libraryTypes.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { EpisodeRef } from '../../core/types.ts'
import { canExclude, fileName, withItemsExcluded } from './runText.ts'

/** A row of a checkable tree; `leafKeys` holds every leaf key at or under the node, a leaf holding its own. */
export interface TreeNode {
  id: string
  label: string
  detail: string | null
  children: TreeNode[]
  leafKeys: string[]
}

type SelectionState = 'all' | 'some' | 'none'

const SPECIALS_SEASON = 0
const SHOWS_EXPANDED_LIMIT = 3

/** TV videos under show and season, a shared folder under the season or show it belongs to; movies and other items follow the shows. */
export function inboxTree(items: readonly PlanItem[]): TreeNode[] {
  const episodeItems = items.filter((item) => item.kind === 'video' && item.episode !== null)
  const showNames = [...new Set(episodeItems.flatMap((item) => (item.episode ? [item.episode.show] : [])))]
  const shared = new Map<PlanItem, { show: string; season: number | null }>()
  for (const item of items) {
    if (item.kind !== 'folder') continue
    const episode = episodeItems.find((candidate) => candidate.folder === item.folder)?.episode
    if (showNames.includes(item.folder)) shared.set(item, { show: item.folder, season: null })
    else if (episode) shared.set(item, { show: episode.show, season: episode.season })
    else {
      const show = showNames.find((name) => item.folder.startsWith(`${name}\\`) || item.folder.startsWith(`${name}/`))
      if (show !== undefined) shared.set(item, { show, season: null })
    }
  }
  const sharedLeaves = (show: string, season: number | null, label: string) =>
    [...shared].filter(([, place]) => place.show === show && place.season === season).map(([item]) => leaf(item.key, label, null))
  const shows = showNames.map((name) => {
    const seasons = seasonsOf(
      name,
      episodeItems.flatMap((item) =>
        item.episode?.show === name ? [{ season: item.episode.season, episode: item.episode.episode, leaf: episodeLeaf(item.episode, item.name, item.key) }] : [],
      ),
      (season) => sharedLeaves(name, season, 'Spoločné pre sériu'),
    )
    return parent(`show:${name}`, name, null, [...seasons, ...sharedLeaves(name, null, 'Spoločné pre seriál')])
  })
  const rest = items.filter((item) => !episodeItems.includes(item) && !shared.has(item)).map((item) => leaf(item.key, item.name, item.folder))
  return [...shows, ...rest]
}

export function showsTree(nodes: readonly ShowNode[]): TreeNode[] {
  return nodes.map((show) => {
    const leaves = show.seasons.flatMap((season) =>
      season.episodes.map((episode) => ({
        season: season.season,
        leaf: episodeLeaf(episode, episode.label, episode.videoPath),
        episode: episode.episode,
      })),
    )
    return parent(show.id, show.year === null ? show.name : `${show.name} (${show.year})`, null, seasonsOf(show.id, leaves))
  })
}

export function moviesTree(nodes: readonly MovieNode[]): TreeNode[] {
  return nodes.map((movie) => {
    const label = movie.year === null ? movie.name : `${movie.name} (${movie.year})`
    const [only, ...more] = movie.videos
    if (only !== undefined && more.length === 0) return leaf(only.path, label, null)
    return parent(movie.id, label, null, movie.videos.map((video) => leaf(video.path, fileName(video.path), null)))
  })
}

/** The id of a season row under a show row; the library view reads season info through it. */
export function seasonId(showId: string, season: number): string {
  return `${showId}/season:${season}`
}

/** The rows shown for the open nodes, depth first, each with its depth. */
export function visibleRows(nodes: readonly TreeNode[], expanded: ReadonlySet<string>, depth = 0): Array<{ node: TreeNode; depth: number }> {
  return nodes.flatMap((node) => [
    { node, depth },
    ...(expanded.has(node.id) ? visibleRows(node.children, expanded, depth + 1) : []),
  ])
}

export function nodeState(node: TreeNode, selected: ReadonlySet<string>): SelectionState {
  const chosen = node.leafKeys.filter((key) => selected.has(key)).length
  if (chosen === 0) return 'none'
  return chosen === node.leafKeys.length ? 'all' : 'some'
}

/** From a partial selection it selects everything under the node; only a full selection clears it. */
export function toggleNode(node: TreeNode, selected: ReadonlySet<string>): Set<string> {
  const next = new Set(selected)
  const clear = nodeState(node, selected) === 'all'
  for (const key of node.leafKeys) {
    if (clear) next.delete(key)
    else next.add(key)
  }
  return next
}

/** The apply request's `excludedSources`: every source of each runnable item whose key is not selected. */
export function excludedFromSelection(items: readonly PlanItem[], selected: ReadonlySet<string>): string[] {
  const left = items.filter((item) => canExclude(item) && !selected.has(item.key))
  return [...withItemsExcluded(new Set(), left, true)]
}

/** The plan items on the screen and the keys of the ticked ones. */
export interface PlanSelection {
  items: readonly PlanItem[]
  selected: ReadonlySet<string>
}

/** The selection after the plan was loaded or made again: unticked items stay unticked, new ones start ticked. */
export function refreshSelection(shown: PlanSelection, items: readonly PlanItem[]): PlanSelection {
  const unticked = new Set(shown.items.map((item) => item.key).filter((key) => !shown.selected.has(key)))
  return { items, selected: new Set(items.map((item) => item.key).filter((key) => !unticked.has(key))) }
}

/** Ids of the nodes shown open at first: the shows, unless the tree has many of them; seasons stay closed. */
export function expandedDefault(tree: readonly TreeNode[]): Set<string> {
  const shows = tree.filter((node) => node.children.length > 0)
  return shows.length <= SHOWS_EXPANDED_LIMIT ? new Set(shows.map((show) => show.id)) : new Set()
}

function leaf(key: string, label: string, detail: string | null): TreeNode {
  return { id: key, label, detail, children: [], leafKeys: [key] }
}

function parent(id: string, label: string, detail: string | null, children: TreeNode[]): TreeNode {
  return { id, label, detail, children, leafKeys: children.flatMap((child) => child.leafKeys) }
}

function episodeLeaf(episode: Pick<EpisodeRef, 'episode' | 'episodeEnd'>, name: string, key: string): TreeNode {
  const number = (value: number) => `E${String(value).padStart(2, '0')}`
  const range = episode.episodeEnd === null ? number(episode.episode) : `${number(episode.episode)}–${number(episode.episodeEnd)}`
  return leaf(key, `${range} ${name}`, null)
}

function seasonsOf(
  showId: string,
  leaves: ReadonlyArray<{ season: number; episode: number; leaf: TreeNode }>,
  lastLeaves: (season: number) => TreeNode[] = () => [],
): TreeNode[] {
  const seasons = [...new Set(leaves.map((entry) => entry.season))].sort(bySeason)
  return seasons.map((season) => {
    const children = leaves
      .filter((entry) => entry.season === season)
      .sort((a, b) => a.episode - b.episode)
      .map((entry) => entry.leaf)
    const label = season === SPECIALS_SEASON ? 'Špeciálne' : `Séria ${season}`
    return parent(seasonId(showId, season), label, null, [...children, ...lastLeaves(season)])
  })
}

function bySeason(a: number, b: number): number {
  if (a === SPECIALS_SEASON || b === SPECIALS_SEASON) return Number(a === SPECIALS_SEASON) - Number(b === SPECIALS_SEASON)
  return a - b
}
