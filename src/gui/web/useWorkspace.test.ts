import { expect, test } from 'bun:test'
import type { WaitingRun } from '../protocol.ts'
import { PICTURE_ITEMS } from './planFixtures.ts'

// the API client reads the page's address as soon as it is imported
Object.assign(globalThis, { location: new URL('http://localhost/') })
const { processCount, tabsShowing, tabStatusOf } = await import('./useWorkspace.ts')

test('counts only the videos of the inbox plan in the navigation', () => {
  const folder = { ...PICTURE_ITEMS[0]!, key: 'art', kind: 'folder' as const, from: 'The Bear (2022)' }
  const scan = { kind: 'scanning' as const }
  const workspace = { inbox: { kind: 'ready' as const, planId: 'p', items: [PICTURE_ITEMS[0]!, folder] }, movies: scan, shows: scan, unmatched: scan }

  expect(tabStatusOf('inbox', workspace)).toEqual({ kind: 'ready', count: 1 })
})

const waiting = (id: string, state: WaitingRun['state']): WaitingRun => ({ id, state, what: { kind: 'inbox', videos: 1, excludedKeys: [] } })
const idle = { isRunning: false, isPlanning: false, waiting: [] }

test.each([
  ['nothing', idle, null],
  ['a run', { ...idle, isRunning: true }, 1],
  ['a plan in the making', { ...idle, isPlanning: true }, 1],
  ['a run and those behind it', { ...idle, isRunning: true, waiting: [waiting('a', { kind: 'starting' }), waiting('b', { kind: 'waiting' })] }, 3],
  ['no run that could not begin', { ...idle, waiting: [waiting('a', { kind: 'failed', reason: '' })] }, null],
])('counts %s at Procesy', (_case, workspace, count) => {
  expect(processCount(workspace)).toBe(count)
})

test('an undo closes only the result of the run it undid', () => {
  expect(tabsShowing({ inbox: 'a.csv', movies: 'b.csv', shows: null, unmatched: 'c.csv' }, 'b.csv')).toEqual(['movies'])
  expect(tabsShowing({ inbox: 'a.csv', movies: 'b.csv', shows: null, unmatched: 'c.csv' }, 'c.csv')).toEqual(['unmatched'])
})
