import { canExclude, isVideoItem } from '../../core/planSummary.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { RunState } from './runState.ts'
import { videoCountLabel } from './runText.ts'
import { emptyCells, itemProgress, PLAN_COLUMNS, plannedProgress, type ItemProgress } from './runView.ts'
import { inboxTree, visibleRows, type TreeNode } from './tree.ts'

export type PlanColumn = 'move' | 'sidecar' | 'tags' | 'nfo' | 'artwork' | 'audio'

export type CellState = 'none' | 'planned' | 'running' | 'done' | 'failed'

/** `review` covers an item that needs review and one in conflict. */
export type ItemState = 'planned' | 'unchanged' | 'leftOut' | 'waiting' | 'running' | 'done' | 'review' | 'failed'

export type PlanFilter = 'all' | 'movies' | 'shows' | 'review' | 'done' | 'waiting' | 'failed' | 'planned' | 'leftOut'

export interface PlanTableRow {
  id: string
  kind: 'title' | 'season' | 'item'
  depth: number
  label: string
  /** Title rows only. */
  posterUrl: string | null
  /** The file of an item, the number of videos under a parent. */
  source: string
  cells: Record<PlanColumn, CellState>
  /** Null for a season. */
  state: ItemState | null
  reason: string
  leafKeys: string[]
  isSelectable: boolean
  /** False while a search or filter holds every group open. */
  isExpandable: boolean
  isShow: boolean
}

/** What the plan table shows; during and after a run `items` are the run's. */
export interface PlanTableInput {
  items: readonly PlanItem[]
  selected: ReadonlySet<string>
  expanded: ReadonlySet<string>
  filter: PlanFilter
  query: string
  run: RunState | null
}

const FILTER_LABELS: Record<PlanFilter, string> = {
  all: 'Všetky',
  movies: 'Filmy',
  shows: 'Seriály',
  review: 'Na kontrolu',
  done: 'Hotové',
  waiting: 'Čaká',
  failed: 'Zlyhalo',
  planned: 'Naplánované',
  leftOut: 'Vynechané',
}

/** `isInShow` says the row stands under a show, which a video does when it has an episode. */
type FilterPredicate = (item: PlanItem, state: ItemState, isInShow: boolean) => boolean

const inState =
  (wanted: ItemState): FilterPredicate =>
  (_item, state) =>
    state === wanted

const FILTER_PREDICATES: Record<PlanFilter, FilterPredicate> = {
  all: () => true,
  movies: (item) => item.kind === 'video' && item.episode === null,
  shows: (_item, _state, isInShow) => isInShow,
  review: inState('review'),
  done: inState('done'),
  waiting: inState('waiting'),
  failed: inState('failed'),
  planned: inState('planned'),
  leftOut: inState('leftOut'),
}

const SEASONS_OPEN_VIDEO_LIMIT = 30
const CELL_ORDER: readonly CellState[] = ['failed', 'running', 'planned', 'done']
const PLAN_STATE_ORDER: readonly ItemState[] = ['failed', 'review', 'planned', 'leftOut']
const RUN_STATE_ORDER: readonly ItemState[] = ['failed', 'running', 'waiting', 'planned', 'done', 'review', 'leftOut']

export function planTable({ items, selected, expanded, filter, query, run }: PlanTableInput): PlanTableRow[] {
  const byKey = new Map(items.map((item) => [item.key, item]))
  const progress = progressByKey(items, selected, run)
  const tree = inboxTree(items)
  const posters = new Map(
    tree.map((node) => [node.id, node.leafKeys.map((key) => byKey.get(key)!.posterUrl).find((url) => url !== null) ?? null]),
  )
  const needle = searchable(query.trim())
  const matches = (node: TreeNode, show: TreeNode | null): boolean => {
    const item = byKey.get(node.id)!
    const isKept = FILTER_PREDICATES[filter](item, progress.get(item.key)!.state, show !== null)
    return isKept && [node.label, item.title, show?.label ?? '', item.from].some((text) => searchable(text).includes(needle))
  }
  const narrow = (nodes: readonly TreeNode[], show: TreeNode | null): TreeNode[] =>
    nodes.flatMap((node) => {
      if (node.children.length === 0) return matches(node, show) ? [node] : []
      const children = narrow(node.children, show ?? node)
      return children.length === 0 ? [] : [{ ...node, children, leafKeys: children.flatMap((child) => child.leafKeys) }]
    })
  const shown = narrow(tree, null)
  const isNarrowed = filter !== 'all' || needle !== ''
  return visibleRows(shown, isNarrowed ? parentIds(shown) : expanded).map(({ node, depth }) => {
    const isParent = node.children.length > 0
    const kind = depth === 0 ? 'title' : isParent ? 'season' : 'item'
    const leaves = node.leafKeys.map((key) => byKey.get(key)!)
    const views = node.leafKeys.map((key) => progress.get(key)!)
    const item = isParent ? null : leaves[0]!
    return {
      id: node.id,
      kind,
      depth,
      label: item === null ? node.label : itemLabel(node, item, depth),
      posterUrl: kind === 'title' ? posters.get(node.id)! : null,
      source: item === null ? videoCountLabel(leaves.filter(isVideoItem).length) : item.from,
      cells: item === null ? parentCells(views) : views[0]!.cells,
      state: kind === 'season' ? null : item === null ? parentState(views, run) : views[0]!.state,
      reason: item === null ? '' : views[0]!.reason,
      leafKeys: node.leafKeys,
      isSelectable: run === null && leaves.some(canExclude),
      isExpandable: isParent && !isNarrowed,
      isShow: kind === 'title' && isParent,
    }
  })
}

/** The groups open before the user touches any: shows, and their seasons too while the plan is small. */
export function defaultExpanded(items: readonly PlanItem[]): Set<string> {
  const tree = inboxTree(items)
  if (items.filter(isVideoItem).length <= SEASONS_OPEN_VIDEO_LIMIT) return parentIds(tree)
  return new Set(tree.filter((node) => node.children.length > 0).map((node) => node.id))
}

/** The groups that have to be open for the item's row to show. */
export function groupsOf(items: readonly PlanItem[], key: string): string[] {
  const tree = inboxTree(items)
  return [...parentIds(tree)].filter((id) => findNode(tree, id)!.leafKeys.includes(key))
}

/** The filters offered over the table, each with its number of videos. */
export function filtersOf({
  items,
  selected,
  run,
}: Pick<PlanTableInput, 'items' | 'selected' | 'run'>): Array<{ id: PlanFilter; label: string; count: number }> {
  const progress = progressByKey(items, selected, run)
  const videos = items.filter(isVideoItem)
  const count = (id: PlanFilter): number =>
    videos.filter((item) => FILTER_PREDICATES[id](item, progress.get(item.key)!.state, item.episode !== null)).length
  const ids: PlanFilter[] =
    run === null
      ? ['all', 'movies', 'shows', 'review']
      : run.outcome === null
        ? ['all', 'done', 'waiting', 'review']
        : ['all', ...(['done', 'failed', 'planned', 'leftOut', 'review'] as const).filter((id) => count(id) > 0)]
  return ids.map((id) => ({ id, label: FILTER_LABELS[id], count: count(id) }))
}

function progressByKey(items: readonly PlanItem[], selected: ReadonlySet<string>, run: RunState | null): Map<string, ItemProgress> {
  const ran = run === null ? null : itemProgress(run)
  return new Map(
    items.map((item) => [item.key, ran?.get(item.key) ?? plannedProgress(item, canExclude(item) && !selected.has(item.key))]),
  )
}

function findNode(nodes: readonly TreeNode[], id: string): TreeNode | undefined {
  for (const node of nodes) {
    const found = node.id === id ? node : findNode(node.children, id)
    if (found !== undefined) return found
  }
  return undefined
}

// The tree names an episode by its file; the table shows the number with the episode title.
function itemLabel(node: TreeNode, item: PlanItem, depth: number): string {
  if (item.kind === 'folder') return depth === 0 ? item.name : node.label
  if (item.kind === 'video' && item.episode !== null) return `${node.label.slice(0, -item.name.length)}${item.title}`
  return item.title
}

function parentCells(views: readonly ItemProgress[]): Record<PlanColumn, CellState> {
  const cells = emptyCells()
  for (const column of PLAN_COLUMNS) cells[column] = CELL_ORDER.find((state) => views.some((view) => view.cells[column] === state)) ?? 'none'
  return cells
}

function parentState(views: readonly ItemProgress[], run: RunState | null): ItemState {
  const order = run === null ? PLAN_STATE_ORDER : RUN_STATE_ORDER
  return order.find((state) => views.some((view) => view.state === state)) ?? 'unchanged'
}

export function parentIds(nodes: readonly TreeNode[]): Set<string> {
  return new Set(nodes.flatMap((node) => (node.children.length > 0 ? [node.id, ...parentIds(node.children)] : [])))
}

export function searchable(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
