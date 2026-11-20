import { describe, expect, test } from 'bun:test'
import { startSequence, tabsTouchedBy, tabStatusText } from './flow.ts'

describe('flow', () => {
  test('start runs the inbox plan and all three scans', () => {
    expect(startSequence()).toEqual([
      { kind: 'inboxPlan' },
      { kind: 'scan', tab: 'movies' },
      { kind: 'scan', tab: 'shows' },
      { kind: 'scan', tab: 'unmatched' },
    ])
  })

  test('a TV regenerate run touches Seriály only, an organize run touches every tab', () => {
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'shows' })).toEqual(['shows'])
    expect(tabsTouchedBy({ kind: 'libraryApply', tab: 'movies' })).toEqual(['movies'])
    expect(tabsTouchedBy({ kind: 'inboxApply' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
    expect(tabsTouchedBy({ kind: 'undo' })).toEqual(['inbox', 'movies', 'shows', 'unmatched'])
  })
})

describe('tabStatusText', () => {
  test('shows dots while busy, the count when ready, including zero, and a mark on error', () => {
    expect(tabStatusText({ kind: 'busy' })).toBe('…')
    expect(tabStatusText({ kind: 'ready', count: 12 })).toBe('12')
    expect(tabStatusText({ kind: 'ready', count: 0 })).toBe('0')
    expect(tabStatusText({ kind: 'error', reason: 'Priečinok neexistuje' })).toBe('!')
  })
})
