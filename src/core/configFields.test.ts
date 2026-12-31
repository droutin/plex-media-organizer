import { describe, expect, test } from 'bun:test'
import { CONFIG_FIELDS, CONFIG_SECTIONS, DEFAULT_CONFIG_DRAFT } from './configFields.ts'

describe('CONFIG_FIELDS', () => {
  test('covers every draft key exactly once except the cache path the settings form never shows', () => {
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

  test('keeps the fields of each section together, sections in form order', () => {
    const sectionRuns = CONFIG_FIELDS.map((field) => field.section).filter((section, index, all) => section !== all[index - 1])
    expect(sectionRuns).toEqual([...CONFIG_SECTIONS])
  })
})
