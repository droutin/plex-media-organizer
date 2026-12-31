import { expect, test } from 'bun:test'
import { PICTURE_ITEMS } from './planFixtures.ts'

// the API client reads the page's address as soon as it is imported
Object.assign(globalThis, { location: new URL('http://localhost/') })
const { tabStatusOf } = await import('./useWorkspace.ts')

test('counts only the videos of the inbox plan in the navigation', () => {
  const folder = { ...PICTURE_ITEMS[0]!, key: 'art', kind: 'folder' as const, from: 'The Bear (2022)' }
  const scan = { kind: 'scanning' as const }
  const workspace = { inbox: { kind: 'ready' as const, items: [PICTURE_ITEMS[0]!, folder] }, movies: scan, shows: scan, unmatched: scan }

  expect(tabStatusOf('inbox', workspace)).toEqual({ kind: 'ready', count: 1 })
})
