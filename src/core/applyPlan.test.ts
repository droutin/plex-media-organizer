import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlan, removeEmptyFolders } from './applyPlan.ts'
import { baseConfig } from './testing/baseConfig.ts'
import { matrixFields } from './testing/metadataFakes.ts'
import { createMetadataWriter, type MetadataWriter, type WriteOutcome } from './metadata/metadataWriter.ts'
import type { PlanRow } from './types.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-apply-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: '', destination: '', status: 'Planned', confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('applyPlan', () => {
  test('moves a Planned file and marks it Moved', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'out', 'movie.mkv')
    await writeFile(source, 'content')

    const [result] = await applyPlan([row({ source, destination })], createMetadataWriter(baseConfig(), { backupDir: join(dir, 'backup') }))
    expect(result?.status).toBe('Moved')
    await expect(access(destination)).resolves.toBeDefined()
    await expect(access(source)).rejects.toThrow()
  })

  test('leaves non-Planned rows untouched', async () => {
    const skipped = row({ status: 'Skipped', source: join(dir, 'nope.mkv') })
    const [result] = await applyPlan([skipped], createMetadataWriter(baseConfig(), { backupDir: join(dir, 'backup') }))
    expect(result).toEqual(skipped)
  })

  test('marks Failed when the source no longer exists', async () => {
    const [result] = await applyPlan(
      [row({ source: join(dir, 'missing.mkv'), destination: join(dir, 'out', 'missing.mkv') })],
      createMetadataWriter(baseConfig(), { backupDir: join(dir, 'backup') }),
    )
    expect(result?.status).toBe('Failed')
    expect(result?.reason).toContain('neexistuje')
  })

  test('marks Conflict when the destination appeared during the run', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'movie-out.mkv')
    await writeFile(source, 'content')
    await writeFile(destination, 'already here')

    const [result] = await applyPlan([row({ source, destination })], createMetadataWriter(baseConfig(), { backupDir: join(dir, 'backup') }))
    expect(result?.status).toBe('Conflict')
  })
})

function recordingWriter(outcome: WriteOutcome): MetadataWriter & { calls: string[] } {
  const calls: string[] = []
  const record = async (name: string, path: string) => {
    calls.push(`${name}:${path}`)
    return outcome
  }
  return {
    calls,
    writeMatroskaTags: (path) => record('mkv', path),
    writeMp4Properties: (path) => record('mp4', path),
    writeNfo: (path) => record('nfo', path),
    saveArtwork: (path) => record('artwork', path),
    editAudio: (edit) => record('audio', edit.video),
    dispose: async () => {},
  }
}

describe('applyPlan metadata rows', () => {
  test('writes tags to the moved video and keeps the planned reason', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'x')
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const [result] = await applyPlan(
      [
        row({
          action: 'WriteTags',
          destination: video,
          reason: 'Tagy do MKV: The Matrix.',
          payload: { kind: 'matroskaTags', segmentTitle: 'The Matrix', tagsXml: '<Tags/>', coverUrl: null, fields: matrixFields() },
        }),
      ],
      writer,
    )
    expect(result).toMatchObject({ status: 'Written', reason: 'Tagy do MKV: The Matrix.' })
    expect(writer.calls).toEqual([`mkv:${video}`])
  })

  test('replaces the reason with a writer warning', async () => {
    const video = join(dir, 'movie.mp4')
    await writeFile(video, 'x')
    const writer = recordingWriter({ status: 'Written', reason: 'Explorer tagy nevidí (prečítané: "").', backupPath: null })
    const [result] = await applyPlan(
      [row({ action: 'WriteTags', destination: video, payload: { kind: 'mp4Properties', values: {}, expectedTitle: 'X', fields: matrixFields() } })],
      writer,
    )
    expect(result?.reason).toContain('Explorer tagy nevidí')
    expect(writer.calls).toEqual([`mp4:${video}`])
  })

  test('skips tags when the video was not moved', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const [result] = await applyPlan(
      [
        row({
          action: 'WriteTags',
          destination: join(dir, 'missing.mkv'),
          payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null, fields: matrixFields() },
        }),
      ],
      writer,
    )
    expect(result?.status).toBe('Skipped')
    expect(writer.calls).toEqual([])
  })

  test('skips tags and NFO when the video move ended in a conflict', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'out', 'movie.mkv')
    await writeFile(source, 'ours')
    await mkdir(join(dir, 'out'))
    await writeFile(destination, 'foreign')
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const results = await applyPlan(
      [
        row({ source, destination }),
        row({
          action: 'WriteTags',
          source,
          destination,
          payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null, fields: matrixFields() },
        }),
        row({
          action: 'WriteNfo',
          source,
          destination: join(dir, 'out', 'movie.nfo'),
          payload: { kind: 'nfo', content: '', videoPath: destination, overwrite: 'no' },
        }),
      ],
      writer,
    )
    expect(results.map((result) => result?.status)).toEqual(['Conflict', 'Skipped', 'Skipped'])
    expect(writer.calls).toEqual([])
  })

  test('writes tags after a successful move', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'out', 'movie.mkv')
    await writeFile(source, 'ours')
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const results = await applyPlan(
      [
        row({ source, destination }),
        row({
          action: 'WriteTags',
          source,
          destination,
          payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null, fields: matrixFields() },
        }),
      ],
      writer,
    )
    expect(results.map((result) => result?.status)).toEqual(['Moved', 'Written'])
    expect(writer.calls).toEqual([`mkv:${destination}`])
  })

  test('skips a video NFO when its video is missing, but writes a show NFO into an existing folder', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const results = await applyPlan(
      [
        row({
          action: 'WriteNfo',
          destination: join(dir, 'episode.nfo'),
          payload: { kind: 'nfo', content: '', videoPath: join(dir, 'episode.mkv'), overwrite: 'no' },
        }),
        row({
          action: 'WriteNfo',
          destination: join(dir, 'tvshow.nfo'),
          payload: { kind: 'nfo', content: '', videoPath: null, overwrite: 'no' },
        }),
      ],
      writer,
    )
    expect(results.map((result) => result?.status)).toEqual(['Skipped', 'Written'])
    expect(writer.calls).toEqual([`nfo:${join(dir, 'tvshow.nfo')}`])
  })

  test('skips artwork for a folder that does not exist', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '', backupPath: null })
    const [result] = await applyPlan(
      [
        row({
          action: 'SaveArtwork',
          destination: join(dir, 'missing', 'poster.jpg'),
          payload: { kind: 'artwork', url: 'https://x/y.jpg', previewUrl: 'https://x/y-small.jpg', hidden: false, overwrite: false },
        }),
      ],
      writer,
    )
    expect(result?.status).toBe('Skipped')
  })

  test.each<[WriteOutcome['status'], string, string]>([
    ['Written', '', 'Zmazať: Nemčina.'],
    ['Failed', 'Disk je plný.', 'Zmazať: Nemčina. Disk je plný.'],
    ['Conflict', 'Stopy sa zmenili.', 'Zmazať: Nemčina. Stopy sa zmenili.'],
  ])('keeps the names of the tracks in the reason of an audio edit that ends as %s', async (status, reason, expected) => {
    const video = join(dir, 'movie.mkv')
    const edit = { video, tracks: [], mainId: null, removedIds: [2] }
    const writer = recordingWriter({ status, reason, backupPath: null })

    const [result] = await applyPlan(
      [row({ action: 'EditAudio', source: video, destination: video, reason: 'Zmazať: Nemčina.', payload: { kind: 'audio', edit } })],
      writer,
    )

    expect(result).toMatchObject({ status, reason: expected })
    expect(writer.calls).toEqual([`audio:${video}`])
  })

  test('fails a metadata row without a payload', async () => {
    const [result] = await applyPlan(
      [row({ action: 'WriteNfo', destination: join(dir, 'x.nfo') })],
      recordingWriter({ status: 'Written', reason: '', backupPath: null }),
    )
    expect(result?.status).toBe('Failed')
  })

  test('passes a writer failure through', async () => {
    const [result] = await applyPlan(
      [
        row({
          action: 'SaveArtwork',
          destination: join(dir, 'poster.jpg'),
          payload: { kind: 'artwork', url: 'https://x/y.jpg', previewUrl: 'https://x/y-small.jpg', hidden: false, overwrite: false },
        }),
      ],
      recordingWriter({ status: 'Failed', reason: 'HTTP 500', backupPath: null }),
    )
    expect(result).toMatchObject({ status: 'Failed', reason: 'HTTP 500' })
    expect(result?.backupPath).toBeUndefined()
  })

  test('records the backup path the writer reports on the row', async () => {
    const backupPath = join(dir, 'backup', 'poster.jpg')
    const [result] = await applyPlan(
      [
        row({
          action: 'SaveArtwork',
          destination: join(dir, 'poster.jpg'),
          payload: { kind: 'artwork', url: 'https://x/y.jpg', previewUrl: 'https://x/y-small.jpg', hidden: false, overwrite: true },
        }),
      ],
      recordingWriter({ status: 'Written', reason: 'Prepísané; pôvodný súbor je v záloze.', backupPath }),
    )
    expect(result?.backupPath).toBe(backupPath)
  })
})

describe('removeEmptyFolders', () => {
  test('removes empty directories deepest-first and reports them', async () => {
    await mkdir(join(dir, 'a', 'b'), { recursive: true })
    await writeFile(join(dir, 'a', 'keep.txt'), 'x')

    const rows = await removeEmptyFolders(dir, { runId: 'r1', timestamp: 't1', mode: 'Apply' })
    expect(rows.some((r) => r.source === join(dir, 'a', 'b') && r.status === 'Removed')).toBe(true)

    const remaining = await readdir(join(dir, 'a'))
    expect(remaining).toEqual(['keep.txt'])
  })
})
