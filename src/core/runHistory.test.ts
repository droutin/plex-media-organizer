import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RUN_STOPPED_REASON, runLogName } from './applyRun.ts'
import { saveRunLog } from './csvLog.ts'
import { listProcesses, processDetail, writeRunRecord, writeUndoInfo, type ActiveLogs } from './runHistory.ts'
import type { PlanRow } from './types.ts'

let dir: string
const idle = (): ActiveLogs => ({ writing: null, undoing: null })
const runStart = { startedAt: '2026-12-31T10:00:00.000Z', videosTotal: 1, leftOut: 0, review: 0 }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-history-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: '20261231-100000', timestamp: '', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: 'a', destination: 'b', status: 'Moved', confidence: 'High', reason: '',
    ...overrides,
  }
}

const logOf = (rows: PlanRow[]) => saveRunLog(dir, runLogName('20261231-100000', 'Apply'), rows, 'w')

describe('listProcesses', () => {
  test.each<[string, Partial<PlanRow>, object]>([
    ['stopped', { status: 'Skipped', reason: RUN_STOPPED_REASON }, { kind: 'legacy', isStopped: true, failedSteps: 0 }],
    ['failed', { status: 'Failed' }, { kind: 'legacy', isStopped: false, failedSteps: 1 }],
  ])('reads a %s run without a record from its log', async (_case, overrides, run) => {
    await logOf([row(overrides)])

    expect(await listProcesses(dir, idle)).toMatchObject([{ run }])
  })

  test('leaves out a saved plan that never ran', async () => {
    await logOf([row({ status: 'Planned' })])

    expect(await listProcesses(dir, idle)).toEqual([])
  })

  test('reads the log when the record is damaged', async () => {
    const logPath = await logOf([row({})])
    await writeFile(logPath.replace('.csv', '.json'), '{ "run":')
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(await listProcesses(dir, idle)).toMatchObject([{ run: { kind: 'legacy' } }])
    warned.mockRestore()
  })

  test('shows a run still recorded as running as interrupted unless it is being written', async () => {
    const logPath = await logOf([row({})])
    await writeRunRecord(logPath, { run: { kind: 'running', ...runStart }, undo: null })

    expect(await listProcesses(dir, idle)).toMatchObject([{ run: { kind: 'interrupted' }, undoBlock: null }])
    expect(await listProcesses(dir, () => ({ writing: logPath, undoing: null }))).toEqual([])
  })

  test('shows an undo still recorded as running as interrupted unless it goes on', async () => {
    const logPath = await logOf([row({})])
    await writeUndoInfo(logPath, { kind: 'running', startedAt: runStart.startedAt })

    expect(await listProcesses(dir, idle)).toMatchObject([{ undo: { kind: 'interrupted' }, undoBlock: null }])
    expect(await listProcesses(dir, () => ({ writing: null, undoing: logPath }))).toMatchObject([{ undo: { kind: 'running' } }])
  })

  test.each([
    ['only wrote tags', 'Written', 'tagsOnly'],
    ['failed at everything', 'Failed', 'nothing'],
  ] as const)('offers no undo for a run that %s', async (_case, status, undoBlock) => {
    await logOf([row({ action: 'WriteTags', status })])

    expect(await listProcesses(dir, idle)).toMatchObject([{ undoBlock }])
  })

  test('lists a change of audio tracks, which cannot be undone', async () => {
    await saveRunLog(dir, runLogName('20261231-100000', 'Audio'), [row({ mode: 'Audio', action: 'EditAudio', status: 'Written' })], 'w')

    expect(await listProcesses(dir, idle)).toMatchObject([{ mode: 'Audio', undoBlock: 'audio' }])
  })
})

test('details a run by its finished steps and the files with a problem', async () => {
  const logPath = await logOf([row({}), row({ action: 'WriteTags', destination: '', status: 'Failed', reason: 'zamknutý' }), row({ status: 'Skipped' })])

  expect(await processDetail(logPath)).toEqual({ written: { Move: 1 }, problems: [{ file: 'a', action: 'WriteTags', reason: 'zamknutý' }] })
})

test('a record that cannot be written is only logged', async () => {
  const logPath = await logOf([row({})])
  await mkdir(logPath.replace('.csv', '.json'))
  const logged = spyOn(console, 'error').mockImplementation(() => undefined)

  await writeRunRecord(logPath, { run: { kind: 'running', ...runStart }, undo: null })

  expect(logged).toHaveBeenCalled()
  logged.mockRestore()
})
