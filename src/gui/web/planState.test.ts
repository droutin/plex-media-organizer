import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanItems } from '../protocol.ts'
import {
  inboxSelectionAfter,
  libraryPlanAfter,
  libraryPlanFrom,
  libraryPlanOf,
  libraryPlanReloaded,
  PLANNING_STARTED,
  planStateAfter,
  selectionWithout,
  type InboxState,
  type LibraryPlan,
  type LibraryPlanChange,
  type LibraryPlanState,
} from './planState.ts'

function item(key: string): PlanItem {
  return {
    key,
    kind: 'video',
    name: key,
    from: key,
    folder: 'f',
    status: 'Planned',
    reason: '',
    notes: [],
    steps: [{ action: 'Move', count: 1 }],
    episode: null,
    title: key,
    posterUrl: null,
  }
}

const heat = item('heat')
const alien = item('alien')
const dune = item('dune')

describe('inboxSelectionAfter', () => {
  const heatUnticked = { items: [heat, alien], selected: new Set(['alien']) }

  test.each<[string, InboxState, string[]]>([
    ['keeps the choice while the plan is made again', PLANNING_STARTED, ['alien']],
    ['keeps the choice while the plan waits for another run', { kind: 'waiting' }, ['alien']],
    ['keeps the choice when planning fails', { kind: 'error', message: 'offline' }, ['alien']],
    ['keeps the choice when planning is cancelled', { kind: 'cancelled' }, ['alien']],
    ['keeps an unticked video unticked in the new plan and ticks a new one', { kind: 'ready', planId: 'p2', items: [heat, dune] }, ['dune']],
  ])('%s', (_case, state, ticked) => {
    expect([...inboxSelectionAfter(heatUnticked, state).selected]).toEqual(ticked)
  })
})

test('a new library plan starts with everything ticked', () => {
  const items = [heat, alien]
  expect(libraryPlanOf({ kind: 'ready', planId: 'p1', items })).toEqual({ kind: 'ready', planId: 'p1', items, selected: new Set(['heat', 'alien']) })
})

test('a plan read again for a waiting run has the choice it was confirmed with', () => {
  expect([...selectionWithout(['heat'], [heat, alien]).selected]).toEqual(['alien'])
})

test('a plan can be steered by the id of its first event while it goes on', () => {
  const started = planStateAfter(PLANNING_STARTED, { type: 'started', runId: 'r1' })

  expect(planStateAfter(started, { type: 'progress', done: 1, total: 5 })).toMatchObject({ kind: 'planning', runId: 'r1' })
})

describe('libraryPlanAfter', () => {
  const items = [heat, alien]
  const ready: LibraryPlan = { kind: 'ready', planId: 'p1', items, selected: new Set(['alien']) }
  const closing: LibraryPlan = { ...ready, kind: 'closing' }

  test.each<[string, LibraryPlan, LibraryPlanChange, LibraryPlan]>([
    ['takes over what the user ticked', ready, { type: 'selected', selected: new Set() }, { ...ready, selected: new Set() }],
    ['keeps the choice while the plan is closing', ready, { type: 'closing' }, closing],
    ['gives the choice back when closing is refused', closing, { type: 'closeRefused' }, ready],
  ])('%s', (_case, plan, change, expected) => {
    expect(libraryPlanAfter(plan, change)).toEqual(expected)
  })
})

describe('a library plan read from the server', () => {
  const answer: PlanItems = { planId: 'p2', place: { slot: 'library', tab: 'movies', overwrite: 'none' }, mode: 'Tag', items: [heat, alien, dune] }
  const shown: LibraryPlanState = { tab: 'movies', overwrite: 'none', plan: { kind: 'ready', planId: 'p1', items: [heat, alien], selected: new Set(['alien']) } }
  const planning: LibraryPlanState = { ...shown, plan: PLANNING_STARTED }

  test.each<[string, LibraryPlanState, PlanItems, LibraryPlanState | null]>([
    ['keeps an unticked video unticked', shown, answer, { ...shown, plan: { kind: 'ready', planId: 'p2', items: answer.items, selected: new Set(['alien', 'dune']) } }],
    ['is not taken over when another window made one that overwrites', shown, { ...answer, place: { slot: 'library', tab: 'movies', overwrite: 'all' } }, null],
    ['is not taken over when another window made one for the other tab', shown, { ...answer, place: { slot: 'library', tab: 'shows', overwrite: 'none' } }, null],
    ['is ignored while another plan is made', planning, answer, planning],
  ])('%s', (_case, open, held, expected) => {
    expect(libraryPlanReloaded(open, held)).toEqual(expected)
  })

  test('has the tab, the mode and the choice a waiting run was confirmed with after the page was loaded again', () => {
    const held: PlanItems = { ...answer, place: { slot: 'library', tab: 'shows', overwrite: 'all' } }
    expect(libraryPlanFrom(held, ['heat'])).toEqual({
      tab: 'shows',
      overwrite: 'all',
      plan: { kind: 'ready', planId: 'p2', items: held.items, selected: new Set(['alien', 'dune']) },
    })
  })
})

test('a paused plan stays paused while lookups already sent report progress', () => {
  const paused = planStateAfter(PLANNING_STARTED, { type: 'control', state: 'paused' })

  const state = planStateAfter(paused, { type: 'progress', done: 2, total: 5 })

  expect(state).toEqual({ kind: 'planning', runId: null, progress: { done: 2, total: 5 }, control: 'paused' })
})
