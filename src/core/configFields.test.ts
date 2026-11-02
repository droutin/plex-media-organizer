import { describe, expect, test } from 'bun:test'
import { CONFIG_FIELDS, DEFAULT_CONFIG_DRAFT } from './configFields.ts'

describe('CONFIG_FIELDS', () => {
  test('covers every draft key exactly once except the cache path the wizard never asks for', () => {
    const fieldKeys: string[] = CONFIG_FIELDS.map((field) => field.key)
    const expectedKeys = Object.keys(DEFAULT_CONFIG_DRAFT).filter((key) => key !== 'tmdbCachePath')
    expect(fieldKeys.sort()).toEqual(expectedKeys.sort())
  })

  test('offers a select option for every contentType value', () => {
    const field = CONFIG_FIELDS.find((candidate) => candidate.kind === 'select')
    expect(field?.kind === 'select' ? field.options.map((option) => option.value) : []).toEqual([
      'Auto',
      'Movies',
      'TV',
    ])
  })
})
