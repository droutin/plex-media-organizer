import { describe, expect, test } from 'bun:test'
import type { ActiveRun } from '../protocol.ts'
import { refreshDecision, startDecision, tabsTouchedBy, type RefreshDecision, type StartDecision } from './flow.ts'

describe('flow', () => {
  const libraryPlanning: ActiveRun = { kind: 'planning', slot: 'library', tab: 'movies', overwrite: 'all' }
  const libraryApplying: ActiveRun = { kind: 'applying', slot: 'library', tab: 'shows', overwrite: 'none' }
  const assigning: Extract<ActiveRun, { slot: 'unmatched' }> = { kind: 'applying', slot: 'unmatched', tab: 'movies' }
  const editingAudio: Extract<ActiveRun, { slot: 'audio' }> = { kind: 'applying', slot: 'audio', tab: 'shows' }
  const decisions: Array<[string, ActiveRun | null, StartDecision]> = [
    ['plans the inbox when nothing runs', null, { inbox: 'plan', library: null, assign: null, audio: null, open: null }],
    ['joins an inbox plan', { kind: 'planning', slot: 'inbox' }, { inbox: 'joinPlanning', library: null, assign: null, audio: null, open: 'inbox' }],
    ['joins an inbox run', { kind: 'applying', slot: 'inbox' }, { inbox: 'joinApply', library: null, assign: null, audio: null, open: 'inbox' }],
    ['joins a library plan, the inbox waits', libraryPlanning, { inbox: 'wait', library: libraryPlanning, assign: null, audio: null, open: 'movies' }],
    ['joins a library run, the inbox waits', libraryApplying, { inbox: 'wait', library: libraryApplying, assign: null, audio: null, open: 'shows' }],
    ['joins the run of an assigned video, the inbox waits', assigning, { inbox: 'wait', library: null, assign: assigning, audio: null, open: 'unmatched' }],
    ['joins a change of audio tracks, the inbox waits', editingAudio, { inbox: 'wait', library: null, assign: null, audio: editingAudio, open: 'shows' }],
    ['opens the undo, the inbox waits', { kind: 'undoing' }, { inbox: 'wait', library: null, assign: null, audio: null, open: 'processes' }],
  ]
  test.each(decisions)('start %s', (_case, activeRun, decision) => {
    expect(startDecision(activeRun)).toEqual(decision)
  })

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
    ['a library run that ends plans the waiting inbox', [library, 'finished', 'waiting'], { rescan: ['shows'], inbox: 'plan', libraryPlan: 'drop' }],
    ['a library run that ends reloads an inbox plan under review', [library, 'finished', 'ready'], { rescan: ['shows'], inbox: 'reload', libraryPlan: 'drop' }],
    ['a library run that ends leaves a cancelled inbox plan alone', [library, 'finished', 'cancelled'], { rescan: ['shows'], inbox: 'keep', libraryPlan: 'drop' }],
    ['a library run that fails reloads like one that ends', [library, 'failed', 'ready'], { rescan: ['shows'], inbox: 'reload', libraryPlan: 'drop' }],
    ['a change of audio tracks scans nothing again', [{ kind: 'audioApply' }, 'finished', 'cancelled'], { rescan: [], inbox: 'keep', libraryPlan: 'reload' }],
    ['an undo that ends reloads everything', [undo, 'finished', 'waiting'], everything],
    ['an undo that fails reloads everything', [undo, 'failed', 'waiting'], everything],
    ['an inbox run that fails reloads everything', [{ kind: 'inboxApply' }, 'failed', 'ready'], everything],
    ['a lost run only plans the waiting inbox', [undo, 'lost', 'waiting'], { ...nothing, inbox: 'plan' }],
    ['a lost run keeps an inbox plan under review', [library, 'lost', 'ready'], nothing],
    ['a run blocked by another one reloads nothing', [library, 'busy', 'waiting'], nothing],
  ]
  test.each(cases)('%s', (_case, input, decision) => {
    expect(refreshDecision(...input)).toEqual(decision)
  })
})
