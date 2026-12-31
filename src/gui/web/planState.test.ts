import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '../../core/planItems.ts'
import { inboxSelectionAfter, libraryPlanAfter, libraryPlanOf, PLANNING_STARTED, planStateAfter, type InboxState, type LibraryPlan, type LibraryPlanChange } from './planState.ts'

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
    ['keeps the choice while the plan is made again', { kind: 'planning', progress: null, control: 'running' }, ['alien']],
    ['keeps the choice while the plan waits for another run', { kind: 'waiting' }, ['alien']],
    ['keeps the choice when planning fails', { kind: 'error', message: 'offline' }, ['alien']],
    ['keeps the choice when planning is cancelled', { kind: 'cancelled' }, ['alien']],
    ['keeps an unticked video unticked in the new plan and ticks a new one', { kind: 'ready', items: [heat, dune] }, ['dune']],
  ])('%s', (_case, state, ticked) => {
    expect([...inboxSelectionAfter(heatUnticked, state).selected]).toEqual(ticked)
  })
})

test('a new library plan starts with everything ticked', () => {
  const items = [heat, alien]
  expect(libraryPlanOf({ kind: 'ready', items })).toEqual({ kind: 'ready', items, selected: new Set(['heat', 'alien']) })
})

describe('libraryPlanAfter', () => {
  const items = [heat, alien]
  const reloaded = [heat, alien, dune]
  const ready: LibraryPlan = { kind: 'ready', items, selected: new Set(['alien']) }
  const closing: LibraryPlan = { ...ready, kind: 'closing' }
  const planning: LibraryPlan = { kind: 'planning', progress: null, control: 'running' }

  test.each<[string, LibraryPlan, LibraryPlanChange, LibraryPlan]>([
    ['takes over what the user ticked', ready, { type: 'selected', selected: new Set() }, { ...ready, selected: new Set() }],
    ['keeps the choice while the plan is closing', ready, { type: 'closing' }, closing],
    ['gives the choice back when closing is refused', closing, { type: 'closeRefused' }, ready],
    [
      'keeps an unticked video unticked after a reload',
      ready,
      { type: 'reloaded', items: reloaded },
      { ...ready, items: reloaded, selected: new Set(['alien', 'dune']) },
    ],
    ['ignores a late reload while another plan is made', planning, { type: 'reloaded', items: reloaded }, planning],
  ])('%s', (_case, plan, change, expected) => {
    expect(libraryPlanAfter(plan, change)).toEqual(expected)
  })
})

test('a paused plan stays paused while lookups already sent report progress', () => {
  const paused = planStateAfter(PLANNING_STARTED, { type: 'control', state: 'paused' })

  const state = planStateAfter(paused, { type: 'progress', done: 2, total: 5 })

  expect(state).toEqual({ kind: 'planning', progress: { done: 2, total: 5 }, control: 'paused' })
})
