import { describe, expect, test } from 'bun:test'
import type { MovieNode, ShowNode } from '../../core/library/libraryTypes.ts'
import type { PlanItem } from '../../core/planItems.ts'
import { excludedFromSelection, expandedDefault, inboxTree, moviesTree, nodeState, refreshSelection, seasonId, showsTree, toggleNode, visibleRows } from './tree.ts'

function item(overrides: Partial<PlanItem>): PlanItem {
  return {
    key: 'k',
    kind: 'video',
    name: 'n.mkv',
    from: 'n.mkv',
    folder: 'f',
    status: 'Planned',
    reason: '',
    notes: [],
    steps: [{ action: 'Move', count: 1 }],
    sources: ['k'],
    episode: null,
    title: 'k',
    posterUrl: null,
    ...overrides,
  }
}

function episodeItem(key: string, season: number, episode: number, episodeEnd: number | null = null): PlanItem {
  return item({ key, name: `${key}.mkv`, sources: [key], episode: { show: 'Show', season, episode, episodeEnd } })
}

describe('inboxTree', () => {
  test('inbox tree groups episodes by show and season with specials last', () => {
    const tree = inboxTree([episodeItem('s0e1', 0, 1), episodeItem('s1e2', 1, 2), episodeItem('s1e1', 1, 1), episodeItem('s1e3', 1, 3, 4)])
    expect(tree).toHaveLength(1)
    expect(tree[0]?.label).toBe('Show')
    expect(tree[0]?.children.map((season) => season.label)).toEqual(['Séria 1', 'Špeciálne'])
    expect(tree[0]?.children[0]?.children.map((episode) => episode.label)).toEqual(['E01 s1e1.mkv', 'E02 s1e2.mkv', 'E03–E04 s1e3.mkv'])
    expect(tree[0]?.leafKeys.toSorted()).toEqual(['s0e1', 's1e1', 's1e2', 's1e3'])
  })

  test('shared show artwork sits under its show', () => {
    const shared = item({ key: 'art', kind: 'folder', folder: 'Show', sources: ['art'] })
    const tree = inboxTree([shared, episodeItem('e1', 1, 1)])
    expect(tree).toHaveLength(1)
    expect(tree[0]?.children.map((child) => child.label)).toEqual(['Séria 1', 'Spoločné pre seriál'])
    expect(tree[0]?.leafKeys).toEqual(['e1', 'art'])
  })

  test('a season folder sits last under the season whose episodes it holds', () => {
    const season = item({ key: 'poster', kind: 'folder', folder: 'Show\\Season 01', name: 'Season 01' })
    const inSeason = { ...episodeItem('e1', 1, 1), folder: 'Show\\Season 01' }
    const [show] = inboxTree([season, inSeason])
    expect(show?.children[0]?.children.map((child) => child.label)).toEqual(['E01 e1.mkv', 'Spoločné pre sériu'])
  })

  test('movies stay top-level after shows', () => {
    const movie = item({ key: 'm', name: 'Movie.mkv' })
    const other = item({ key: 'o', kind: 'other', name: 'o.txt' })
    const tree = inboxTree([movie, episodeItem('e1', 1, 1), other])
    expect(tree.map((node) => node.id)).toEqual(['show:Show', 'm', 'o'])
    expect(tree[1]?.leafKeys).toEqual(['m'])
  })

  test('a folder item of an unknown show stays top-level', () => {
    const tree = inboxTree([item({ key: 'art', kind: 'folder', folder: 'Nobody' })])
    expect(tree.map((node) => node.id)).toEqual(['art'])
  })
})

describe('selection', () => {
  test('selecting a season selects its episodes and marks the show mixed', () => {
    const [show] = inboxTree([episodeItem('s1e1', 1, 1), episodeItem('s1e2', 1, 2), episodeItem('s2e1', 2, 1)])
    const [season1, season2] = show?.children ?? []
    if (!show || !season1 || !season2) throw new Error('tree shape')
    const selected = toggleNode(season1, new Set())
    expect([...selected].toSorted()).toEqual(['s1e1', 's1e2'])
    expect(nodeState(show, selected)).toBe('some')
    expect(nodeState(season1, selected)).toBe('all')
    expect(nodeState(season2, selected)).toBe('none')
    expect(toggleNode(show, selected).size).toBe(3)
    expect(toggleNode(show, toggleNode(show, selected)).size).toBe(0)
  })

  test('excluded sources are the sources of runnable items that are not selected', () => {
    const items = [
      item({ key: 'a', sources: ['a', 'a.nfo'] }),
      item({ key: 'b', sources: ['b'] }),
      item({ key: 'c', sources: ['c'], steps: [] }),
    ]
    expect(excludedFromSelection(items, new Set(['b'])).toSorted()).toEqual(['a', 'a.nfo'])
    expect(excludedFromSelection(items, new Set(['a', 'b']))).toEqual([])
  })
})

describe('refreshSelection', () => {
  test('keeps what the user unticked, ticks new items and drops the ones that are gone', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((key) => item({ key }))
    const shown = { items: [a!, b!, c!], selected: new Set(['a', 'c']) }
    const reloaded = [item({ key: 'a' }), item({ key: 'b' }), d!]
    expect(refreshSelection(shown, reloaded)).toEqual({ items: reloaded, selected: new Set(['a', 'd']) })
  })
})

describe('visibleRows', () => {
  test('lists open nodes depth first with their depth and hides the children of closed ones', () => {
    const tree = inboxTree([episodeItem('s1e1', 1, 1), episodeItem('s2e1', 2, 1)])
    const ids = (expanded: string[]) => visibleRows(tree, new Set(expanded)).map(({ node, depth }) => `${depth}:${node.id}`)
    expect(ids([])).toEqual(['0:show:Show'])
    expect(ids(['show:Show'])).toEqual(['0:show:Show', `1:${seasonId('Show', 1)}`, `1:${seasonId('Show', 2)}`])
    expect(ids(['show:Show', seasonId('Show', 2)])).toEqual([
      '0:show:Show',
      `1:${seasonId('Show', 1)}`,
      `1:${seasonId('Show', 2)}`,
      '2:s2e1',
    ])
  })
})

describe('expandedDefault', () => {
  test('expands shows up to three and none beyond', () => {
    const show = (name: string) => item({ key: name, episode: { show: name, season: 1, episode: 1, episodeEnd: null } })
    expect(expandedDefault(inboxTree(['A', 'B', 'C'].map(show)))).toEqual(new Set(['show:A', 'show:B', 'show:C']))
    expect(expandedDefault(inboxTree(['A', 'B', 'C', 'D'].map(show))).size).toBe(0)
  })
})

describe('library trees', () => {
  const nfo = { kind: 'missing' } as const
  const poster = { fileName: 'p.jpg', path: 'p.jpg', present: false }

  test('shows tree nests seasons and episodes keyed by video path', () => {
    const show: ShowNode = {
      kind: 'show',
      id: 'sh',
      directory: 'd',
      name: 'Show',
      year: 2020,
      nfo,
      images: [],
      seasons: [
        { kind: 'season', id: 's1', season: 1, poster, plexPoster: null, episodes: [{ kind: 'episode', id: 'e1', videoPath: 'v1', season: 1, episode: 1, episodeEnd: null, label: 'Pilot', nfo, thumb: poster }] },
      ],
    }
    const [node] = showsTree([show])
    expect(node?.label).toBe('Show (2020)')
    expect(node?.children[0]?.children[0]).toMatchObject({ id: 'v1', label: 'E01 Pilot', leafKeys: ['v1'] })
  })

  test('a movie with two videos has two leaves', () => {
    const movie = (id: string, paths: string[]): MovieNode => ({
      kind: 'movie',
      id,
      directory: 'd',
      name: id,
      year: null,
      videos: paths.map((path) => ({ path, nfo })),
      extras: [],
      images: [],
    })
    const [single, double] = moviesTree([movie('One', ['C:\\m\\one.mkv']), movie('Two', ['C:\\m\\two-a.mkv', 'C:\\m\\two-b.mkv'])])
    expect(single).toMatchObject({ id: 'C:\\m\\one.mkv', children: [], leafKeys: ['C:\\m\\one.mkv'] })
    expect(double?.leafKeys).toEqual(['C:\\m\\two-a.mkv', 'C:\\m\\two-b.mkv'])
    expect(double?.children.map((child) => child.label)).toEqual(['two-a.mkv', 'two-b.mkv'])
  })
})
