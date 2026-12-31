import { describe, expect, test } from 'bun:test'
import type { ActiveRun } from '../protocol.ts'
import { startDecision, tabsTouchedBy, tabStatusText, type StartDecision } from './flow.ts'

describe('flow', () => {
  const libraryPlanning: ActiveRun = { kind: 'planning', slot: 'library', tab: 'movies', overwrite: 'all' }
  const libraryApplying: ActiveRun = { kind: 'applying', slot: 'library', tab: 'shows', overwrite: 'none' }
  const decisions: Array<[string, ActiveRun | null, StartDecision]> = [
    ['plans the inbox when nothing runs', null, { inbox: 'plan', library: null, open: null }],
    ['joins an inbox plan', { kind: 'planning', slot: 'inbox' }, { inbox: 'joinPlanning', library: null, open: 'inbox' }],
    ['joins an inbox run', { kind: 'applying', slot: 'inbox' }, { inbox: 'joinApply', library: null, open: 'inbox' }],
    ['joins a library plan, the inbox waits', libraryPlanning, { inbox: 'wait', library: libraryPlanning, open: 'movies' }],
    ['joins a library run, the inbox waits', libraryApplying, { inbox: 'wait', library: libraryApplying, open: 'shows' }],
    ['opens the undo, the inbox waits', { kind: 'undoing' }, { inbox: 'wait', library: null, open: 'undo' }],
  ]
  test.each(decisions)('start %s', (_case, activeRun, decision) => {
    expect(startDecision(activeRun)).toEqual(decision)
  })

  test('a TV regenerate run touches Seriály only, an organize run touches every tab', () => {
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'shows' })).toEqual(['shows'])
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'movies' })).toEqual(['movies'])
    expect(tabsTouchedBy({ kind: 'inboxApply' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
    expect(tabsTouchedBy({ kind: 'undo' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
  })
})

describe('tabStatusText', () => {
  test('shows dots while busy, a dash without content, the count when ready, including zero, and a mark on error', () => {
    expect(tabStatusText({ kind: 'none' })).toBe('–')
    expect(tabStatusText({ kind: 'busy' })).toBe('…')
    expect(tabStatusText({ kind: 'ready', count: 12 })).toBe('12')
    expect(tabStatusText({ kind: 'ready', count: 0 })).toBe('0')
    expect(tabStatusText({ kind: 'error', reason: 'Priečinok neexistuje' })).toBe('!')
  })
})
