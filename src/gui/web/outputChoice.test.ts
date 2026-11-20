import { describe, expect, test } from 'bun:test'
import { initialOutputs } from './outputChoice.ts'

const allOn = { writeNfo: true, downloadArtwork: true, writeFileTags: true }

describe('initialOutputs', () => {
  test('starts with every output the settings enable when nothing was chosen yet', () => {
    expect(initialOutputs(allOn, null)).toEqual({ nfo: true, artwork: true, tags: true })
    expect(initialOutputs({ ...allOn, writeFileTags: false }, null)).toEqual({ nfo: true, artwork: true, tags: false })
  })

  test('repeats the last choice', () => {
    expect(initialOutputs(allOn, { nfo: true, artwork: false, tags: false })).toEqual({ nfo: true, artwork: false, tags: false })
  })

  test('drops a last-chosen output the settings have since turned off', () => {
    expect(initialOutputs({ ...allOn, downloadArtwork: false }, { nfo: false, artwork: true, tags: true })).toEqual({
      nfo: false,
      artwork: false,
      tags: true,
    })
  })
})
