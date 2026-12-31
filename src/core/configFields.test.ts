import { describe, expect, test } from 'bun:test'
import { CONFIG_FIELDS, CONFIG_GROUPS, CONFIG_TABS, DEFAULT_CONFIG_DRAFT } from './configFields.ts'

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

  test('keeps the fields of each group and the groups of each tab together, in form order', () => {
    const groupRuns: string[] = CONFIG_FIELDS.map((field) => field.group).filter((group, index, all) => group !== all[index - 1])
    expect(groupRuns).toEqual(Object.keys(CONFIG_GROUPS))
    const tabRuns = Object.values(CONFIG_GROUPS).map((group) => group.tab).filter((tab, index, all) => tab !== all[index - 1])
    expect(tabRuns).toEqual(CONFIG_TABS.map((tab) => tab.id))
  })
})
