import { describe, expect, test } from 'bun:test'
import { startSequence, tabsTouchedBy } from './flow.ts'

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
