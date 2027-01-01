import { describe, expect, test } from 'bun:test'
import {
  applyRequestSchema,
  assignPreviewRequestSchema,
  configDraftSchema,
  encodeEvent,
  libraryPlanRequestSchema,
  planEventSchema,
  planItemDetailSchema,
  readEvents,
  toPlanRowView,
  undoRowSchema,
  type PlanEvent,
} from './protocol.ts'
import { DEFAULT_CONFIG_DRAFT } from '../core/configFields.ts'
import { matrixFields } from '../core/testing/metadataFakes.ts'
import { buildPlanItemDetail } from '../core/planDetail.ts'
import type { PlanRow } from '../core/types.ts'
import type { UndoRow } from '../core/undoPlan.ts'

test.each<[string, number, number, boolean]>([
  ['an episode of the specials', 0, 1, true],
  ['the episode zero', 1, 0, false],
  ['a negative season', -1, 1, false],
])('assigning %s: season %d, episode %d, accepted %p', (_case, season, episode, isAccepted) => {
  const media = { kind: 'episode', tmdbId: 1399, season, episode, query: 'thrones' }
  expect(assignPreviewRequestSchema.safeParse({ assignment: { video: 'C:\\x.mkv', media } }).success).toBe(isAccepted)
})

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  })
}

async function collect<T>(events: AsyncGenerator<T>): Promise<T[]> {
  const items: T[] = []
  for await (const event of events) items.push(event)
  return items
}

const slovakRow: PlanRow = {
  runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
  source: 'C:\Inbox\Kráľ lev.mkv', destination: 'C:\Movies\Kráľ lev (1994).mkv',
  status: 'Planned', confidence: 'High', reason: 'Žiadny konflikt',
  payload: { kind: 'nfo', content: 'x', videoPath: null, overwrite: 'no' },
}

describe('NDJSON events', () => {
  test('round-trips events across chunks cut mid-line and mid-character', async () => {
    const events: PlanEvent[] = [
      { type: 'progress', done: 1, total: 2 },
      {
        type: 'plan',
        place: { slot: 'inbox' },
        planId: 'p1',
        mode: 'Apply',
        items: [
          {
            key: slovakRow.source,
            kind: 'video',
            name: 'Žltý kôň.mkv',
            title: 'Žltý kôň',
            posterUrl: null,
            from: 'zlty.kon.mkv',
            folder: 'Žltý kôň (2020)',
            status: 'Planned',
            reason: 'Žiadny konflikt',
            notes: [],
            steps: [{ action: 'Move', count: 1 }],
            episode: { show: 'Žltý kôň (2020)', season: 1, episode: 2, episodeEnd: null },
          },
        ],
      },
    ]
    const bytes = new TextEncoder().encode(events.map(encodeEvent).join(''))
    const inChar = bytes.indexOf(0xc5) + 1
    const inFirstLine = 10
    const chunks = [bytes.slice(0, inFirstLine), bytes.slice(inFirstLine, inChar), bytes.slice(inChar)]
    expect(inChar).toBeGreaterThan(inFirstLine)

    expect(await collect(readEvents(streamOf(chunks), planEventSchema))).toEqual(events)
  })

  test('skips empty lines', async () => {
    const bytes = new TextEncoder().encode(`\n${encodeEvent({ type: 'progress', done: 0, total: 1 })}\n\n`)
    expect(await collect(readEvents(streamOf([bytes]), planEventSchema))).toEqual([
      { type: 'progress', done: 0, total: 1 },
    ])
  })

  test('throws on a line the schema rejects', async () => {
    const bytes = new TextEncoder().encode('{"type":"progress","done":"one","total":2}\n')
    await expect(collect(readEvents(streamOf([bytes]), planEventSchema))).rejects.toThrow()
  })

  test('throws on a line that is not JSON', async () => {
    const bytes = new TextEncoder().encode('not json\n')
    await expect(collect(readEvents(streamOf([bytes]), planEventSchema))).rejects.toThrow()
  })
})

describe('toPlanRowView', () => {
  test('drops the payload and run identity', () => {
    expect(toPlanRowView(slovakRow)).toEqual({
      action: 'Move', mediaType: 'Movie', source: slovakRow.source, destination: slovakRow.destination,
      status: 'Planned', confidence: 'High', reason: 'Žiadny konflikt',
    })
  })

  test('keeps a change of audio tracks, which a page that joins the run cannot know', () => {
    const edit = { video: slovakRow.source, tracks: [], mainId: 2, removedIds: [3] }
    expect(toPlanRowView({ ...slovakRow, action: 'EditAudio', payload: { kind: 'audio', edit } }).audioEdit).toEqual(edit)
  })
})

describe('request schemas', () => {
  test('configDraftSchema accepts a full draft', () => {
    expect(configDraftSchema.parse(DEFAULT_CONFIG_DRAFT)).toEqual(DEFAULT_CONFIG_DRAFT)
  })

  test('configDraftSchema rejects a wrong field type', () => {
    expect(configDraftSchema.safeParse({ ...DEFAULT_CONFIG_DRAFT, minimumVideoSizeMB: '20' }).success).toBe(false)
  })

  test('configDraftSchema rejects an unknown contentType', () => {
    expect(configDraftSchema.safeParse({ ...DEFAULT_CONFIG_DRAFT, contentType: 'Anime' }).success).toBe(false)
  })

  test('applyRequestSchema rejects a non-array excludedKeys', () => {
    expect(applyRequestSchema.safeParse({ slot: 'inbox', planId: 'p1', excludedKeys: 'a.mkv' }).success).toBe(false)
  })

  test('applyRequestSchema accepts an empty list for a known slot and rejects an unknown slot', () => {
    expect(applyRequestSchema.parse({ slot: 'library', planId: 'p1', excludedKeys: [] })).toEqual({ slot: 'library', planId: 'p1', excludedKeys: [] })
    expect(applyRequestSchema.safeParse({ slot: 'trash', planId: 'p1', excludedKeys: [] }).success).toBe(false)
  })

  test('libraryPlanRequestSchema accepts none and all and rejects own', () => {
    const request = { tab: 'movies', videos: ['a.mkv'], refresh: false, outputs: { nfo: true, artwork: true, tags: true } }
    expect(libraryPlanRequestSchema.safeParse({ ...request, overwrite: 'none' }).success).toBe(true)
    expect(libraryPlanRequestSchema.safeParse({ ...request, overwrite: 'all' }).success).toBe(true)
    expect(libraryPlanRequestSchema.safeParse({ ...request, overwrite: 'own' }).success).toBe(false)
  })

  test('libraryPlanRequestSchema requires outputs with at least one chosen', () => {
    const request = { tab: 'movies', videos: ['a.mkv'], refresh: false, overwrite: 'none' }
    const none = { nfo: false, artwork: false, tags: false }
    expect(libraryPlanRequestSchema.safeParse(request).success).toBe(false)
    expect(libraryPlanRequestSchema.safeParse({ ...request, outputs: { ...none, tags: true } }).success).toBe(true)
    const refused = libraryPlanRequestSchema.safeParse({ ...request, outputs: none })
    expect(refused.success).toBe(false)
    expect(refused.error?.issues[0]?.message).toBe('Vyber aspoň jeden výstup.')
  })
})

describe('undoRowSchema', () => {
  test('accepts a restore row and rejects one without a backup path', () => {
    const restore: UndoRow = {
      kind: 'restore',
      target: 'C:\\Library\\a.nfo',
      backupPath: 'C:\\Backup\\a.nfo',
      status: 'Restored',
      reason: '',
    }
    expect(undoRowSchema.parse(restore)).toEqual(restore)
    expect(undoRowSchema.safeParse({ ...restore, backupPath: undefined }).success).toBe(false)
  })
})

describe('planItemDetailSchema', () => {
  const moveRow: PlanRow = { ...slovakRow, payload: undefined }
  const mkvTags: PlanRow = {
    ...slovakRow,
    action: 'WriteTags',
    videoSources: [slovakRow.source],
    payload: {
      kind: 'matroskaTags',
      segmentTitle: 'Kráľ lev',
      tagsXml: '',
      coverUrl: null,
      fields: matrixFields(),
    },
  }
  const detail = () => {
    const built = buildPlanItemDetail([moveRow, mkvTags], moveRow.source)
    if (built === null) throw new Error('expected a detail')
    return built
  }

  test('accepts a built detail', () => {
    expect(planItemDetailSchema.parse(detail())).toEqual(detail())
  })

  test('rejects an MKV tags block without coverUrl', () => {
    const { tags } = detail()
    if (tags?.container !== 'MKV') throw new Error('expected MKV tags')
    const { coverUrl: _coverUrl, ...withoutCover } = tags
    expect(planItemDetailSchema.safeParse({ ...detail(), tags: withoutCover }).success).toBe(false)
  })
})
