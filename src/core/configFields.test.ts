import { describe, expect, test } from 'bun:test'
import { CONFIG_FIELDS, CONFIG_SECTIONS, DEFAULT_CONFIG_DRAFT, fieldPrompt } from './configFields.ts'

describe('fieldPrompt', () => {
  test('asks a yes/no setting as a question and keeps its hint', () => {
    expect(fieldPrompt({ section: 'Rozpoznávanie', kind: 'boolean', key: 'skipSamples', label: 'Preskočiť ukážky', hint: 'Malé súbory.' })).toEqual({
      prompt: 'Preskočiť ukážky?',
      hint: 'Malé súbory.',
    })
  })

  test('ends a value prompt with a colon and has no hint when the field has none', () => {
    expect(fieldPrompt({ section: 'Priečinky', kind: 'text', key: 'moviesPath', label: 'Priečinok filmov' })).toEqual({
      prompt: 'Priečinok filmov:',
      hint: null,
    })
  })
})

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

  test('keeps the fields of each section together, sections in form order', () => {
    const sectionRuns = CONFIG_FIELDS.map((field) => field.section).filter((section, index, all) => section !== all[index - 1])
    expect(sectionRuns).toEqual([...CONFIG_SECTIONS])
  })
})
