import { describe, expect, test } from 'bun:test'
import { groupTagsSummary, groupTagsView, videoTagsView } from './libraryTags.ts'
import type { TagReading } from './tagQueue.ts'

const tags = (...values: Array<[string, string]>): TagReading => ({
  kind: 'ok',
  container: 'MKV',
  fields: values.map(([label, value]) => ({ label, value })),
  other: [],
  hasCover: false,
  audio: null,
})

describe('videoTagsView', () => {
  test.each([
    [false, 'V súbore nie sú žiadne tagy. Zapíše ich Doplniť chýbajúce.'],
    [true, 'V súbore nie sú žiadne tagy. Zapíše ich Pregenerovať.'],
  ])('advises on a video without tags, having an nfo: %p', (hasNfo, text) => {
    expect(videoTagsView(tags(), hasNfo)).toMatchObject({ kind: 'notice', text })
  })
})

describe('tags of a show', () => {
  test('shows what all read videos share and how many have tags', () => {
    const view = groupTagsView([tags(['Rok', '2022'], ['Názov', 'System']), tags(['Rok', '2022'], ['Názov', 'Hands'])], 'show')
    expect(view.fields).toEqual([
      { label: 'S tagmi', value: '2 z 2 videí' },
      { label: 'Rok', value: '2022' },
    ])
    expect(view.status).toBeNull()
  })

  test('counts tags only among the videos that can hold them', () => {
    expect(groupTagsSummary([tags(['Rok', '2022']), { kind: 'unsupported' }])).toBe('1 z 1 videa')
  })

  test('says how far the reading is', () => {
    expect(groupTagsSummary([tags(), { kind: 'reading' }, { kind: 'reading' }])).toBe('Číta sa, 1 z 3 videí')
  })
})
