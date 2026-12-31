import { expect, test } from 'bun:test'
import { navigate, type Screen } from './screen.ts'

const tabs: Screen = { kind: 'tabs' }
const quitting: Screen = { kind: 'quitting' }
const closed: Screen = { kind: 'closed', runError: null }

test.each<[string, Screen, Screen, Screen]>([
  ['opens another screen', { kind: 'settings', firstRun: false }, tabs, tabs],
  ['does not leave the quit screen when a save finishes late', quitting, tabs, quitting],
  ['does not leave the closed screen', closed, { kind: 'processes' }, closed],
])('%s', (_case, current, next, shown) => {
  expect(navigate(current, next)).toEqual(shown)
})
