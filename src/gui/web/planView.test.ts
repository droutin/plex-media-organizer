import { describe, expect, test } from 'bun:test'
import { end, endStep, finish, leaveOut, PICTURE_ITEMS, pictureKey, pictureRun, RUN_ORDER, runningRun, send } from './planFixtures.ts'
import { defaultExpanded, filtersOf, groupsOf, planTable, type PlanTableInput, type PlanTableRow } from './planView.ts'
import type { RunState } from './runState.ts'

const EXPANDED = new Set(['show:The Mentalist (2008)', 'show:The Bear (2022)', 'The Mentalist (2008)/season:1', 'The Bear (2022)/season:3'])
const NEXT = pictureKey('The Bear (2022) E02')
const VIOLET = pictureKey('The Bear (2022) E04')
const E11 = pictureKey('The Mentalist (2008) E11')

function table(input: Partial<PlanTableInput> = {}): PlanTableRow[] {
  const selected = new Set(PICTURE_ITEMS.map((item) => item.key))
  return planTable({ items: PICTURE_ITEMS, selected, expanded: EXPANDED, filter: 'all', query: '', run: null, ...input })
}

function rowOf(rows: PlanTableRow[], id: string): PlanTableRow {
  return rows.find((row) => row.id === id)!
}

function chips(run: RunState | null): string[] {
  const selected = new Set(PICTURE_ITEMS.map((item) => item.key))
  return filtersOf({ items: PICTURE_ITEMS, selected, run }).map((filter) => `${filter.label} ${filter.count}`)
}

const stateOf = (rows: PlanTableRow[], id: string) => rowOf(rows, id).state

describe('planTable before a run', () => {
  test('shows titles, seasons and episodes with their counts, numbers and states', () => {
    const rows = table()
    expect(rowOf(rows, 'show:The Bear (2022)')).toMatchObject({ kind: 'title', source: '4 videá', state: 'review', isExpandable: true })
    expect(rowOf(rows, 'The Bear (2022)/season:3')).toMatchObject({ kind: 'season', state: null, source: '4 videá' })
    expect(rowOf(rows, 'show:The Mentalist (2008)')).toMatchObject({ source: '8 videí', state: 'planned' })
    expect(rowOf(rows, NEXT)).toMatchObject({ kind: 'item', depth: 2, label: 'E02 Diel 2', source: 'The Bear (2022) E02.mkv' })
    expect(rowOf(rows, pictureKey('Arrival'))).toMatchObject({ kind: 'title', label: 'Arrival', isExpandable: false })
    expect(rowOf(rows, 'show:The Bear (2022)').cells).toEqual({ move: 'planned', sidecar: 'none', tags: 'planned', nfo: 'planned', artwork: 'planned' })
    expect(rowOf(rows, VIOLET)).toMatchObject({ state: 'review', isSelectable: false, reason: 'Cieľ už existuje.' })
  })

  test('an unticked video is left out and has nothing to do', () => {
    const rows = table({ selected: new Set(PICTURE_ITEMS.map((item) => item.key).filter((key) => key !== NEXT)) })
    expect(rowOf(rows, NEXT)).toMatchObject({ state: 'leftOut', cells: { move: 'none', tags: 'none' } })
  })

  test('a filter keeps the parents of what is left, open and counting only that', () => {
    const rows = table({ filter: 'review', expanded: new Set() })
    expect(rows.map((row) => [row.id, row.source])).toEqual([
      ['show:The Bear (2022)', '1 video'],
      ['The Bear (2022)/season:3', '1 video'],
      [VIOLET, 'The Bear (2022) E04.mkv'],
    ])
    expect(rows[0]?.cells.move).toBe('none')
  })

  test('a search offers no group to close, and a show stays a show', () => {
    const rows = table({ query: 'bear', expanded: new Set() })
    expect(rows.map((row) => row.isExpandable)).not.toContain(true)
    expect(rowOf(rows, 'show:The Bear (2022)').isShow).toBe(true)
  })

  test.each([
    ['a title without diacritics and in other case', 'DIÉL 4', [VIOLET]],
    ['a file name', 'dune.mkv', [pictureKey('Dune')]],
    ['a show name', 'bear', [1, 2, 3, 4].map((episode) => pictureKey(`The Bear (2022) E0${episode}`))],
  ])('a query matches %s', (_case, query, keys) => {
    expect(table({ query }).filter((row) => !row.isShow && row.kind !== 'season').map((row) => row.id)).toEqual(keys)
  })

  test('the shared show folder gives the show its poster and counts as no video', () => {
    const shared = { ...PICTURE_ITEMS[0]!, key: 'art', kind: 'folder' as const, folder: 'The Bear (2022)', sources: ['art'], posterUrl: 'poster.jpg' }
    const rows = table({ items: [...PICTURE_ITEMS, shared] })
    expect(rowOf(rows, 'show:The Bear (2022)')).toMatchObject({ posterUrl: 'poster.jpg', source: '4 videá' })
    expect(rowOf(rows, 'art')).toMatchObject({ kind: 'item', label: 'Spoločné pre seriál', posterUrl: null })
  })
})

describe('open groups', () => {
  test('a plan of up to 30 videos opens shows and seasons, a bigger one shows only', () => {
    const episode = PICTURE_ITEMS.find((item) => item.key === NEXT)!
    const plan = (count: number) => Array.from({ length: count }, (_, index) => ({ ...episode, key: `e${index}` }))
    const show = `show:${episode.episode!.show}`
    expect(defaultExpanded(plan(30))).toEqual(new Set([show, `${episode.episode!.show}/season:3`]))
    expect(defaultExpanded(plan(31))).toEqual(new Set([show]))
  })

  test('an episode needs its show and season open', () => {
    expect(groupsOf(PICTURE_ITEMS, NEXT)).toEqual(['show:The Bear (2022)', 'The Bear (2022)/season:3'])
  })
})

describe('planTable of a run', () => {
  test('shows the step in work up to its title', () => {
    const rows = table({ run: runningRun() })
    expect(rowOf(rows, E11)).toMatchObject({ state: 'running', cells: { move: 'done', tags: 'running', nfo: 'planned' } })
    expect(rowOf(rows, 'show:The Mentalist (2008)')).toMatchObject({ state: 'running', cells: { move: 'planned', tags: 'running' }, isSelectable: false })
    expect(stateOf(rows, 'show:The Bear (2022)')).toBe('waiting')
    expect(stateOf(rows, NEXT)).toBe('leftOut')
  })

  test('a paused run shows its half done video as waiting', () => {
    let run = endStep(runningRun(), 'The Mentalist (2008) E11', 'WriteTags')
    run = send(run, { type: 'control', state: 'paused' })
    const rows = table({ run })
    expect(rowOf(rows, E11)).toMatchObject({ state: 'waiting', cells: { tags: 'done', nfo: 'planned' } })
    expect(stateOf(rows, 'show:The Mentalist (2008)')).toBe('waiting')
  })

  test('after a stop the videos not started are planned again', () => {
    const run = end(leaveOut(finish(pictureRun(), ...RUN_ORDER.slice(0, 7)), ...RUN_ORDER.slice(7)), true)
    const rows = table({ run })
    expect(stateOf(rows, E11)).toBe('done')
    expect(rowOf(rows, 'show:The Mentalist (2008)')).toMatchObject({ state: 'planned', cells: { move: 'planned' } })
  })

  test('a failed step fails its cell, video and show', () => {
    const name = 'The Mentalist (2008) E09'
    let run = finish(pictureRun(), ...RUN_ORDER.filter((video) => video !== name))
    run = endStep(run, name, 'Move')
    run = end(endStep(run, name, 'WriteTags', 'Failed', 'Súbor používa iný program.'))
    const rows = table({ run })
    expect(rowOf(rows, pictureKey(name))).toMatchObject({ state: 'failed', reason: 'Súbor používa iný program.', cells: { tags: 'failed', nfo: 'none' } })
    expect(rowOf(rows, 'show:The Mentalist (2008)')).toMatchObject({ state: 'failed', cells: { tags: 'failed' } })
  })
})

describe('filtersOf', () => {
  test.each([
    ['before a run', null, ['Všetky 14', 'Filmy 2', 'Seriály 12', 'Na kontrolu 1']],
    ['during a run', runningRun(), ['Všetky 14', 'Hotové 6', 'Čaká 5', 'Na kontrolu 1']],
    ['after a finished run', end(finish(pictureRun(), ...RUN_ORDER)), ['Všetky 14', 'Hotové 12', 'Vynechané 1', 'Na kontrolu 1']],
    [
      'after a stopped run',
      end(leaveOut(finish(pictureRun(), ...RUN_ORDER.slice(0, 7)), ...RUN_ORDER.slice(7)), true),
      ['Všetky 14', 'Hotové 7', 'Naplánované 5', 'Vynechané 1', 'Na kontrolu 1'],
    ],
  ])('counts the videos %s', (_case, run, expected) => {
    expect(chips(run)).toEqual(expected)
  })
})
