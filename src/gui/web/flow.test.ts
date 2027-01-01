import { describe, expect, test } from 'bun:test'
import type { ActiveRun, WaitingRun } from '../protocol.ts'
import {
  inboxStep,
  isPlaceLocked,
  joinDecision,
  openedPlace,
  refreshDecision,
  tabsTouchedBy,
  waitingLibraryChoice,
  waitingWith,
  type InboxStep,
  type PlaceKey,
  type QueueStatus,
  type RefreshDecision,
  type RunPlace,
} from './flow.ts'
import { audioEdit } from './planFixtures.ts'

const WAITING: WaitingRun['state'] = { kind: 'waiting' }
const STARTING: WaitingRun['state'] = { kind: 'starting' }
const FAILED: WaitingRun['state'] = { kind: 'failed', reason: 'Návrh sa medzitým zmenil.' }

const FIRST = audioEdit(1, { mainId: 2, removedIds: [] })
const SECOND = audioEdit(2, { mainId: 2, removedIds: [] })

const audio = (id: string, state: WaitingRun['state'] = WAITING, edit = FIRST): WaitingRun => ({ id, state, what: { kind: 'audio', tab: 'shows', edits: [edit] } })
const inbox = (id: string, state: WaitingRun['state'] = WAITING): WaitingRun => ({ id, state, what: { kind: 'inbox', videos: 3, excludedKeys: ['heat'] } })
const audioPlace: RunPlace = { kind: 'audio', tab: 'shows', videos: [FIRST.video] }
const runningAudio = (id: string): ActiveRun => ({ kind: 'applying', id, slot: 'audio', tab: 'shows' })

const queue = (activeRun: ActiveRun | null, waiting: WaitingRun[] = [], quitting = false): QueueStatus => ({ activeRun, waiting, quitting })

describe('joinDecision', () => {
  const page = (known: Partial<Parameters<typeof joinDecision>[1]> = {}) => ({
    expected: new Map<string, RunPlace>(),
    joined: new Set<string>(),
    removed: new Set<string>(),
    occupied: new Set<PlaceKey>(),
    ...known,
  })

  test('joins an active run of another tab once', () => {
    const status = queue(runningAudio('a'), [])
    expect(joinDecision(status, page()).join).toEqual([{ id: 'a', place: { kind: 'audio', tab: 'shows', videos: [] } }])
    expect(joinDecision(status, page({ joined: new Set(['a']) })).join).toEqual([])
  })

  test('joins a waiting run with what it is known to work on once it has begun', () => {
    const before = joinDecision(queue({ kind: 'undoing', id: 'u' }, [audio('a')]), page({ joined: new Set(['u']) }))
    expect(before.join).toEqual([])

    const after = joinDecision(queue(runningAudio('a'), []), page({ expected: before.expected }))
    expect(after).toEqual({ join: [{ id: 'a', place: audioPlace }], expected: new Map() })
  })

  test('joins a run that began and ended between two statuses', () => {
    const { join } = joinDecision(queue(null), page({ expected: new Map([['a', audioPlace]]) }))
    expect(join).toEqual([{ id: 'a', place: audioPlace }])
  })

  test('does not join a run the user took out of the queue', () => {
    const removed = new Set(['a'])
    expect(joinDecision(queue(null), page({ expected: new Map([['a', audioPlace]]), removed })).join).toEqual([])
    // the status was asked for before the server took it out
    expect(joinDecision(queue(null, [audio('a')]), page({ removed })).expected.size).toBe(0)
  })

  test('does not join a run that could not begin, also after it was dismissed elsewhere', () => {
    const { join, expected } = joinDecision(queue(null, [audio('a', FAILED)]), page({ expected: new Map([['a', audioPlace]]) }))
    expect(join).toEqual([])
    expect(joinDecision(queue(null), page({ expected })).join).toEqual([])
  })

  test('joins the second of two runs of one place only after the first one is over', () => {
    const occupied = new Set<PlaceKey>(['audio'])
    const during = joinDecision(queue(runningAudio('b'), []), page({ expected: new Map([['b', audioPlace]]), joined: new Set(['a']), occupied }))
    expect(during.join).toEqual([])

    const after = joinDecision(queue(null), page({ expected: during.expected, joined: new Set(['a']) }))
    expect(after.join).toEqual([{ id: 'b', place: audioPlace }])
  })

  test('joins nothing while the server quits, as it has dropped what waited', () => {
    const expected = new Map([['a', audioPlace]])
    expect(joinDecision(queue(runningAudio('b'), [], true), page({ expected }))).toEqual({ join: [], expected: new Map() })
  })

  test('joins two short runs of one place one by one, the older first', () => {
    const expected = new Map([['a', audioPlace], ['b', audioPlace]])
    const first = joinDecision(queue(null), page({ expected }))
    expect(first.join.map(({ id }) => id)).toEqual(['a'])
    expect([...first.expected.keys()]).toEqual(['b'])
  })
})

test.each<[string, Parameters<typeof inboxStep>[0], InboxStep]>([
  ['makes the plan when nothing goes on', queue(null), { kind: 'plan' }],
  ['makes the plan beside a run that could not begin', queue(null, [inbox('i', FAILED)]), { kind: 'plan' }],
  ['gets no plan while the server quits', queue(null, [], true), { kind: 'wait' }],
  ['waits for an active run', queue(runningAudio('a'), []), { kind: 'wait' }],
  ['waits for a run in the queue', queue(null, [audio('a', STARTING)]), { kind: 'wait' }],
  ['reads the plan a waiting run was confirmed with', queue(runningAudio('a'), [inbox('i')]), { kind: 'reload', excludedKeys: ['heat'] }],
])('the source folder %s', (_case, status, step) => {
  expect(inboxStep(status)).toEqual(step)
})

test.each<[string, WaitingRun[], boolean, boolean]>([
  ['nothing', [], false, false],
  ['a start on its way', [], true, true],
  ['a waiting run', [inbox('i')], false, true],
  ['a run being checked', [inbox('i', STARTING)], false, true],
  ['a run that could not begin', [inbox('i', FAILED)], false, false],
])('a place with %s is locked: %p', (_case, entries, isStarting, isLocked) => {
  expect(isPlaceLocked({ entries, isStarting })).toBe(isLocked)
})

test('a page opened later finds the choice of the library plan that waits, not of one that could not begin', () => {
  const library = (id: string, state: WaitingRun['state'], excludedKeys: string[]): WaitingRun => ({
    id, state, what: { kind: 'library', tab: 'movies', overwrite: 'all', videos: 1, excludedKeys },
  })
  expect(waitingLibraryChoice([library('a', FAILED, ['dune']), inbox('i'), library('b', WAITING, ['ran'])])).toEqual(['ran'])
  expect(waitingLibraryChoice([library('a', FAILED, ['dune']), inbox('i')])).toBeNull()
})

test('a waiting change of audio tracks concerns only its own videos', () => {
  const waiting = [audio('a', WAITING, FIRST), audio('b', WAITING, SECOND), inbox('i')]
  expect(waitingWith(waiting, [SECOND.video]).map(({ id }) => id)).toEqual(['b'])
})

test.each<[string, ActiveRun | null, ReturnType<typeof openedPlace>]>([
  ['no page when nothing runs', null, null],
  ['new videos for their plan', { kind: 'planning', id: 'r', slot: 'inbox' }, 'inbox'],
  ['the library of its plan', { kind: 'planning', id: 'r', slot: 'library', tab: 'movies', overwrite: 'all' }, 'movies'],
  ['unrecognized videos for an assignment', { kind: 'applying', id: 'r', slot: 'unmatched', tab: 'movies' }, 'unmatched'],
  ['the library of an audio change', runningAudio('r'), 'shows'],
  ['the processes for an undo', { kind: 'undoing', id: 'r' }, 'processes'],
])('the program opens on %s', (_case, activeRun, place) => {
  expect(openedPlace(activeRun)).toBe(place)
})

describe('flow', () => {
  test('a run touches the tabs whose files it changes', () => {
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'shows' })).toEqual(['shows'])
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'movies' })).toEqual(['movies'])
    expect(tabsTouchedBy({ kind: 'assignApply', tab: 'shows' })).toEqual(['unmatched', 'shows'])
    expect(tabsTouchedBy({ kind: 'inboxApply' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
    expect(tabsTouchedBy({ kind: 'undo' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
  })
})

describe('refreshDecision', () => {
  const library = { kind: 'libraryApply', tab: 'shows' } as const
  const undo = { kind: 'undo' } as const
  const everything: RefreshDecision = { rescan: ['movies', 'shows', 'unmatched'], inbox: 'plan', libraryPlan: 'reload' }
  const nothing: RefreshDecision = { rescan: [], inbox: 'keep', libraryPlan: 'keep' }
  const cases: Array<[string, Parameters<typeof refreshDecision>, RefreshDecision]> = [
    ['a library run that ends leaves the waiting inbox to the next status', [library, 'finished', 'waiting'], { rescan: ['shows'], inbox: 'keep', libraryPlan: 'drop' }],
    ['a library run that ends reloads an inbox plan under review', [library, 'finished', 'ready'], { rescan: ['shows'], inbox: 'reload', libraryPlan: 'drop' }],
    ['a library run that ends leaves a cancelled inbox plan alone', [library, 'finished', 'cancelled'], { rescan: ['shows'], inbox: 'keep', libraryPlan: 'drop' }],
    ['a library run that fails reloads like one that ends', [library, 'failed', 'ready'], { rescan: ['shows'], inbox: 'reload', libraryPlan: 'drop' }],
    ['a change of audio tracks scans nothing again', [{ kind: 'audioApply' }, 'finished', 'cancelled'], { rescan: [], inbox: 'keep', libraryPlan: 'reload' }],
    ['an undo that ends reloads everything', [undo, 'finished', 'waiting'], everything],
    ['an undo that fails reloads everything', [undo, 'failed', 'waiting'], everything],
    ['an inbox run that fails reloads everything', [{ kind: 'inboxApply' }, 'failed', 'ready'], everything],
    ['a lost run keeps an inbox plan under review', [library, 'lost', 'ready'], nothing],
  ]
  test.each(cases)('%s', (_case, input, decision) => {
    expect(refreshDecision(...input)).toEqual(decision)
  })
})
