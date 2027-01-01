import { describe, expect, test } from 'bun:test'
import { revalidatePlanRows } from './planRevalidate.ts'
import type { MetadataPayload, PlanAction, PlanRow } from './types.ts'

const CHANGED = 'Súbor sa medzitým zmenil; prepočítaj plán.'

function row(action: PlanAction, overrides: Partial<PlanRow> = {}): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action, mediaType: 'Movie',
    source: 'C:\Inbox\a.mkv', destination: 'C:\Movies\a.mkv', status: 'Planned', confidence: 'High', reason: 'ok',
    ...overrides,
  }
}

const nfo = (overwrite: boolean): MetadataPayload => ({ kind: 'nfo', content: 'x', videoPath: null, overwrite: overwrite ? 'any' : 'no' })
const artwork = (overwrite: boolean): MetadataPayload => ({ kind: 'artwork', url: 'u', hidden: false, previewUrl: 'p', overwrite })

const present = (...paths: string[]) => (path: string) => paths.includes(path)

describe('revalidatePlanRows', () => {
  test.each<PlanAction>(['Move', 'MoveSidecar', 'MoveUnmatched'])('%s with a missing source becomes a conflict', (action) => {
    const [result] = revalidatePlanRows([row(action)], present())
    expect(result).toMatchObject({ status: 'Conflict', reason: CHANGED })
  })

  test.each<PlanAction>(['Move', 'MoveSidecar', 'MoveUnmatched'])('%s onto an existing destination becomes a conflict', (action) => {
    const [result] = revalidatePlanRows([row(action)], present('C:\Inbox\a.mkv', 'C:\Movies\a.mkv'))
    expect(result).toMatchObject({ status: 'Conflict', reason: CHANGED })
  })

  test('a move with its source present and destination free stays planned', () => {
    const moved = row('Move')
    expect(revalidatePlanRows([moved], present('C:\Inbox\a.mkv'))).toEqual([moved])
  })

  test.each([
    ['WriteNfo', nfo(false)],
    ['SaveArtwork', artwork(false)],
  ] as const)('%s that must not overwrite becomes a conflict once its destination exists', (action, payload) => {
    const [result] = revalidatePlanRows([row(action, { payload })], present('C:\Movies\a.mkv'))
    expect(result).toMatchObject({ status: 'Conflict', reason: CHANGED })
  })

  test.each([
    ['WriteNfo', nfo(true)],
    ['SaveArtwork', artwork(true)],
  ] as const)('%s that overwrites stays planned when its destination exists', (action, payload) => {
    const planned = row(action, { payload })
    expect(revalidatePlanRows([planned], present('C:\Movies\a.mkv'))).toEqual([planned])
  })

  test.each([
    ['WriteNfo', nfo(true)],
    ['SaveArtwork', artwork(true)],
  ] as const)('%s becomes a conflict only when every video it is for is gone', (action, payload) => {
    const planned = row(action, { payload, videoSources: ['C:\\Movies\\a.mkv', 'C:\\Movies\\b.mkv'] })
    expect(revalidatePlanRows([planned], present('C:\\Movies\\b.mkv'))).toEqual([planned])
    expect(revalidatePlanRows([planned], present())[0]).toMatchObject({ status: 'Conflict', reason: CHANGED })
  })

  test('a non-overwriting write with a free destination stays planned', () => {
    const planned = row('WriteNfo', { payload: nfo(false) })
    expect(revalidatePlanRows([planned], present())).toEqual([planned])
  })

  test('WriteTags becomes a conflict when its video is gone and stays planned while it exists', () => {
    const tags = row('WriteTags', { source: 'C:\Movies\a.mkv', destination: 'C:\Movies\a.mkv' })
    expect(revalidatePlanRows([tags], present())[0]).toMatchObject({ status: 'Conflict', reason: CHANGED })
    expect(revalidatePlanRows([tags], present('C:\Movies\a.mkv'))).toEqual([tags])
  })

  test('WriteTags of a video that is still to be moved is checked at its source', () => {
    const tags = row('WriteTags')
    expect(revalidatePlanRows([tags], present('C:\Inbox\a.mkv'))).toEqual([tags])
  })

  test('rows that are not planned or have no disk assumption are returned untouched', () => {
    const rows = [
      row('Move', { status: 'Skipped' }),
      row('Move', { status: 'Conflict', reason: 'x' }),
      row('Skip'),
      row('Review', { status: 'NeedsReview' }),
      row('None'),
      row('RemoveDirectory'),
    ]
    expect(revalidatePlanRows(rows, present('C:\Movies\a.mkv'))).toEqual(rows)
  })
})
