import { describe, expect, test } from 'bun:test'
import { isUnderPath, samePath, stripTrailingSep } from './paths.ts'

describe('stripTrailingSep', () => {
  test('removes trailing backslashes and slashes', () => {
    expect(stripTrailingSep('C:\\Movies\\')).toBe('C:\\Movies')
    expect(stripTrailingSep('C:\\Movies')).toBe('C:\\Movies')
  })
})

describe('isUnderPath', () => {
  test('true for a direct child, case-insensitive', () => {
    expect(isUnderPath('C:\\Library\\Movies\\Inception (2010)', 'c:\\library\\movies')).toBe(true)
  })

  test('true when candidate equals root', () => {
    expect(isUnderPath('C:\\Library\\Movies', 'C:\\Library\\Movies\\')).toBe(true)
  })

  test('false for a sibling with a shared prefix', () => {
    expect(isUnderPath('C:\\Library\\MoviesExtra', 'C:\\Library\\Movies')).toBe(false)
  })

  test('false for an unrelated path', () => {
    expect(isUnderPath('C:\\Inbox\\file.mkv', 'C:\\Library\\Movies')).toBe(false)
  })
})

describe('samePath', () => {
  test('true for same path with different casing and trailing separator', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'c:\\inbox\\movie.mkv')).toBe(true)
  })

  test('false for different paths', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'C:\\Inbox\\Other.mkv')).toBe(false)
  })
})
