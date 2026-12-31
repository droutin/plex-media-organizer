import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyRows,
  assertTagConfigured,
  finishApplyRun,
  loadPlan,
  makeRunId,
  RUN_STOPPED_REASON,
  runLogName,
  TagNotConfiguredError,
  WriterDisposeError,
} from './applyRun.ts'
import { baseConfig } from './testing/baseConfig.ts'
import { fakeMetadataWriter, matrixFields } from './testing/metadataFakes.ts'
import type { Checkpoint } from './runControl.ts'
import type { PlanRow } from './types.ts'
import { groupRowsByVideo } from './videoOrder.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-run-'))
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

const taggingConfig = { enableOnlineLookup: true, tmdbApiKey: 'key', writeNfo: true }

describe('run naming', () => {
  test('makeRunId formats local date and time with zero padding', () => {
    expect(makeRunId(new Date(2026, 0, 2, 3, 4, 5))).toBe('20260102-030405')
  })

  test('runLogName lowercases the mode', () => {
    expect(runLogName('20260102-030405', 'Apply')).toBe('plex-organizer-20260102-030405-apply.csv')
    expect(runLogName('20260102-030405', 'Tag')).toBe('plex-organizer-20260102-030405-tag.csv')
  })
})

describe('tag guard', () => {
  test('assertTagConfigured throws without metadata outputs', () => {
    expect(() => assertTagConfigured(baseConfig())).toThrow(TagNotConfiguredError)
    expect(() => assertTagConfigured(baseConfig({ enableOnlineLookup: true, tmdbApiKey: 'key' }))).toThrow(
      'Doplnenie metadát potrebuje zapnuté enableOnlineLookup',
    )
  })

  test('assertTagConfigured passes with lookup and an output', () => {
    expect(() => assertTagConfigured(baseConfig(taggingConfig))).not.toThrow()
  })

  test('loadPlan builds an organize plan for Apply', async () => {
    await writeFile(join(dir, 'Heat.1995.1080p.mkv'), 'x'.repeat(10))
    const config = baseConfig({ sourcePath: dir, moviesPath: join(dir, 'Movies'), minimumVideoSizeMB: 0 })
    const plan = await loadPlan(config, 'r1', 't1', {}, false)
    expect(plan.map((planned) => planned.mode)).toEqual(['Apply'])
  })
})

const noSteps = { onStart: () => undefined, onActivity: () => undefined }
const goOn: Checkpoint = async () => 'continue'
const videosOf = (...rows: PlanRow[]) => rows.map((single) => [single])
const noJournal = { record: () => undefined }

describe('applyRows', () => {
  test('records each finished row in the journal as soon as it is done', async () => {
    const skipRow = row({ status: 'Skipped', reason: 'kept' })
    const recorded: string[] = []
    const reported: string[] = []
    await applyRows(videosOf(skipRow, { ...skipRow, reason: 'second' }), fakeMetadataWriter(), {
      ...noSteps,
      onRow: (reportedRow) => reported.push(`${reportedRow.reason} after ${recorded.length}`),
      checkpoint: goOn,
      journal: { record: (recordedRow) => recorded.push(recordedRow.reason) },
    })
    expect(recorded).toEqual(['kept', 'second'])
    expect(reported).toEqual(['kept after 1', 'second after 2'])
  })

  test('keeps running when the journal cannot write and reports it once', async () => {
    const skipRow = row({ status: 'Skipped', reason: 'kept' })
    const reported = spyOn(console, 'error').mockImplementation(() => undefined)
    const { rows: results } = await applyRows(videosOf(skipRow, skipRow, skipRow), fakeMetadataWriter(), {
      ...noSteps,
      onRow: () => undefined,
      checkpoint: goOn,
      journal: {
        record: () => {
          throw new Error('disk plný')
        },
      },
    })
    expect(results).toHaveLength(3)
    expect(reported).toHaveBeenCalledTimes(1)
    reported.mockRestore()
  })

  test('a throwing writer marks the row Failed with the message and continues', async () => {
    const nfoPath = join(dir, 'movie.nfo')
    const nfoRow = row({
      action: 'WriteNfo', source: 'movie.mkv', destination: nfoPath,
      payload: { kind: 'nfo', content: '<movie/>', videoPath: null, overwrite: 'no' },
    })
    const skipRow = row({ status: 'Skipped', reason: 'kept' })
    const writer = fakeMetadataWriter({ writeNfo: async () => { throw new Error('disk gone') } })

    const { rows: results } = await applyRows(videosOf(nfoRow, skipRow), writer, { ...noSteps, onRow: () => undefined, checkpoint: goOn, journal: noJournal })

    expect(results[0]).toEqual({ ...nfoRow, status: 'Failed', reason: 'disk gone' })
    expect(results[1]).toEqual(skipRow)
  })

  test('stopping after the first row skips the rest and still reports every row', async () => {
    const source = join(dir, 'a.mkv')
    await writeFile(source, 'content')
    const first = row({ source, destination: join(dir, 'out', 'a.mkv') })
    const second = row({ source: join(dir, 'b.mkv'), destination: join(dir, 'out', 'b.mkv') })
    const third = row({ source: join(dir, 'c.mkv'), destination: join(dir, 'out', 'c.mkv') })
    const reported: Array<[number, string]> = []
    const started: number[] = []
    let stop = false

    const { rows: results } = await applyRows(videosOf(first, second, third), fakeMetadataWriter(), {
      ...noSteps,
      onStart: (_row, index) => started.push(index),
      onRow: (reportedRow, index) => {
        reported.push([index, reportedRow.status])
        stop = true
      },
      checkpoint: async () => (stop ? 'stop' : 'continue'),
      journal: noJournal,
    })

    expect(results.map((result) => result.status)).toEqual(['Moved', 'Skipped', 'Skipped'])
    expect(results[1]?.reason).toBe(RUN_STOPPED_REASON)
    expect(results[2]?.reason).toBe(RUN_STOPPED_REASON)
    expect(started).toEqual([0])
    expect(reported).toEqual([[0, 'Moved'], [1, 'Skipped'], [2, 'Skipped']])
  })

  test('a video whose target appeared before the run keeps its subtitle and gets no tags', async () => {
    const source = join(dir, 'film.mkv')
    const subtitle = join(dir, 'film.srt')
    const taken = join(dir, 'out', 'Film (2000).mkv')
    await mkdir(join(dir, 'out'))
    await Promise.all([source, subtitle, taken].map((path) => writeFile(path, path)))
    const plan = [
      row({ source, destination: taken }),
      row({ action: 'MoveSidecar', mediaType: 'Sidecar', source: subtitle, destination: join(dir, 'out', 'Film (2000).srt'), videoSources: [source] }),
      row({
        action: 'WriteTags', source, destination: taken, videoSources: [source],
        payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null, fields: matrixFields() },
      }),
    ]

    const { rows: results } = await applyRows(groupRowsByVideo(plan), fakeMetadataWriter(), {
      ...noSteps,
      onRow: () => undefined,
      checkpoint: goOn,
      journal: noJournal,
    })

    expect(results.map((result) => result.status)).toEqual(['Conflict', 'Skipped', 'Skipped'])
    expect(await readFile(subtitle, 'utf8')).toBe(subtitle)
    expect(await readFile(taken, 'utf8')).toBe(taken)
  })
})

describe('steps several videos share', () => {
  const inbox = (name: string) => join(dir, 'inbox', `${name}.mkv`)
  const library = (name: string) => join(dir, 'Show', `${name}.mkv`)
  const move = (name: string) => row({ mediaType: 'TV', source: inbox(name), destination: library(name) })
  const showNfo = () =>
    row({
      action: 'WriteNfo', mediaType: 'TV', source: join(dir, 'Show'), destination: join(dir, 'Show', 'tvshow.nfo'),
      videoSources: [inbox('1'), inbox('2'), inbox('3')],
      payload: { kind: 'nfo', content: '', videoPath: null, overwrite: 'no' },
    })

  // the library folder exists from earlier runs, so only the owners decide
  async function runShow(present: string[], taken: string[], checkpoint: Checkpoint) {
    await mkdir(join(dir, 'inbox'))
    await mkdir(join(dir, 'Show'))
    for (const name of present) await writeFile(inbox(name), '')
    for (const name of taken) await writeFile(library(name), '')
    const plan = [move('1'), move('2'), move('3'), showNfo()]
    const reported: number[] = []
    const run = await applyRows(groupRowsByVideo(plan), fakeMetadataWriter(), {
      ...noSteps,
      onRow: (_row, index) => reported.push(index),
      checkpoint,
      journal: noJournal,
    })
    expect(reported).toEqual([0, 1, 2, 3])
    return { ...run, steps: run.rows.map((result) => `${result.action} ${result.status}`) }
  }

  test.each<[string, string[], string[], string[]]>([
    ['with the first video', ['1', '2', '3'], [], ['Move Moved', 'WriteNfo Written', 'Move Moved', 'Move Moved']],
    ['with the second when the first failed', ['2', '3'], [], ['Move Failed', 'Move Moved', 'WriteNfo Written', 'Move Moved']],
    ['with the last when the others failed or conflict', ['2', '3'], ['2'], ['Move Failed', 'Move Conflict', 'Move Moved', 'WriteNfo Written']],
    ['never when no video got in place', [], [], ['Move Failed', 'Move Failed', 'Move Failed', 'WriteNfo Skipped']],
  ])('run %s', async (_case, present, taken, steps) => {
    const run = await runShow(present, taken, goOn)
    expect(run.steps).toEqual(steps)
    expect(run).toMatchObject({ stopped: false, finishedVideos: 3, remainingVideos: 0 })
  })

  test('are left out by a stop that comes before the next video takes them over', async () => {
    let videos = 0
    const run = await runShow(['2', '3'], [], async ({ startsVideo }) => (startsVideo && ++videos > 1 ? 'stop' : 'continue'))
    expect(run.steps).toEqual(['Move Failed', 'Move Skipped', 'WriteNfo Skipped', 'Move Skipped'])
    expect(run.rows.slice(1).map(({ reason }) => reason)).toEqual(Array(3).fill(RUN_STOPPED_REASON))
    expect(run).toMatchObject({ stopped: true, finishedVideos: 1, remainingVideos: 2 })
  })
})

describe('applyRows steps', () => {
  test('announces a row before its activity and its result', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'x')
    const tagsRow = row({
      action: 'WriteTags', source: video, destination: video,
      payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null, fields: matrixFields() },
    })
    const writer = fakeMetadataWriter({
      writeMatroskaTags: async (_path, _payload, onActivity) => {
        onActivity({ kind: 'rewriting', percent: 43 })
        return { status: 'Written', reason: '', backupPath: null }
      },
    })
    const events: string[] = []
    await applyRows(videosOf(tagsRow), writer, {
      onStart: (startedRow, index) => events.push(`start ${index} ${startedRow.status}`),
      onActivity: (activity) => events.push(`${activity.kind} ${activity.kind === 'rewriting' ? activity.percent : ''}`),
      onRow: (finishedRow, index) => events.push(`row ${index} ${finishedRow.status}`),
      checkpoint: goOn,
      journal: noJournal,
    })
    expect(events).toEqual(['start 0 Planned', 'rewriting 43', 'row 0 Written'])
  })
})

describe('finishApplyRun', () => {
  async function sourceWithEmptyFolder(): Promise<string> {
    const source = join(dir, 'source')
    await mkdir(join(source, 'empty'), { recursive: true })
    return source
  }

  test('Apply with removeEmptyFolders logs the removed folder', async () => {
    const source = await sourceWithEmptyFolder()
    const config = baseConfig({ sourcePath: source, logsPath: join(dir, 'logs'), removeEmptyFolders: true })

    const logPath = await finishApplyRun({
      config, writer: fakeMetadataWriter(), rows: [], runId: 'r1', timestamp: 't1', mode: 'Apply',
    })

    expect(logPath).toBe(join(dir, 'logs', 'plex-organizer-r1-apply.csv'))
    const csv = await readFile(logPath, 'utf8')
    expect(csv).toContain('RemoveDirectory')
    expect(csv).toContain('Removed')
  })

  test('Tag mode does not remove folders', async () => {
    const source = await sourceWithEmptyFolder()
    const config = baseConfig({ sourcePath: source, logsPath: join(dir, 'logs'), removeEmptyFolders: true })

    const logPath = await finishApplyRun({
      config, writer: fakeMetadataWriter(), rows: [], runId: 'r1', timestamp: 't1', mode: 'Tag',
    })

    expect(await readFile(logPath, 'utf8')).not.toContain('RemoveDirectory')
  })

  test('a save failure is rethrown after the writer is disposed', async () => {
    const logsPath = join(dir, 'not-a-folder')
    await writeFile(logsPath, 'file')
    let disposed = false
    const writer = fakeMetadataWriter({ dispose: async () => { disposed = true } })

    const failure = finishApplyRun({
      config: baseConfig({ logsPath }), writer, rows: [], runId: 'r1', timestamp: 't1', mode: 'Apply',
    })

    await expect(failure).rejects.not.toBeInstanceOf(AggregateError)
    expect(disposed).toBe(true)
  })

  test('a dispose failure alone is thrown after the log is saved', async () => {
    const logsPath = join(dir, 'logs')
    const original = new Error('rm failed')
    const writer = fakeMetadataWriter({ dispose: async () => { throw original } })

    const failure = finishApplyRun({
      config: baseConfig({ logsPath }), writer, rows: [], runId: 'r1', timestamp: 't1', mode: 'Apply',
    })

    await expect(failure).rejects.toThrow('Upratanie dočasných súborov zlyhalo: rm failed')
    const thrown = await failure.catch((error: unknown) => error)
    expect(thrown).toBeInstanceOf(WriterDisposeError)
    expect(thrown).toHaveProperty('cause', original)
    expect(thrown).toHaveProperty('logPath', join(logsPath, 'plex-organizer-r1-apply.csv'))
    expect(await readFile(join(logsPath, 'plex-organizer-r1-apply.csv'), 'utf8')).toContain('RunId')
  })

  test('save and dispose failures are both kept in an AggregateError', async () => {
    const logsPath = join(dir, 'not-a-folder')
    await writeFile(logsPath, 'file')
    const writer = fakeMetadataWriter({ dispose: async () => { throw new Error('rm failed') } })

    const failure = finishApplyRun({
      config: baseConfig({ logsPath }), writer, rows: [], runId: 'r1', timestamp: 't1', mode: 'Apply',
    }).then(
      () => null,
      (error: unknown) => error,
    )

    const error = await failure
    expect(error).toBeInstanceOf(AggregateError)
    if (!(error instanceof AggregateError)) return
    expect(error.errors).toHaveLength(2)
    expect(error.errors[1]).toBeInstanceOf(Error)
    expect(error.errors[1]?.message).toContain('rm failed')
  })
})
