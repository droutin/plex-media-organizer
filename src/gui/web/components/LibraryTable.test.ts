import { expect, test } from 'bun:test'
import { isSameByValue } from './LibraryTable.tsx'

test('a row redraws when a value or a function it gets changes, not when an equal value is made anew', () => {
  const load = () => undefined
  const props = { row: { id: 'a', label: 'Alien' }, load }

  expect(isSameByValue(props, { row: { id: 'a', label: 'Alien' }, load })).toBe(true)
  expect(isSameByValue(props, { row: { id: 'a', label: 'Aliens' }, load })).toBe(false)
  expect(isSameByValue(props, { row: { id: 'a', label: 'Alien' }, load: () => undefined })).toBe(false)
})
