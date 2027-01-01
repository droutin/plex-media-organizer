import { afterEach, beforeEach, describe, expect, jest, setSystemTime, spyOn, test } from 'bun:test'
import { appendFileSync, chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createCrashLog } from '../core/crashLog.ts'
import { fakeCrashLog } from '../core/testing/crashLogFakes.ts'
import { access, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { RUN_STOPPED_REASON } from '../core/applyRun.ts'
import { saveConfigDraft } from '../core/configDraft.ts'
import type { AudioEdit } from '../core/audioTracks.ts'
import { DEFAULT_CONFIG_DRAFT, type ConfigDraft } from '../core/configFields.ts'
import { readRunLog } from '../core/csvLog.ts'
import type { VideoReader } from '../core/library/videoTags.ts'
import type { MetadataWriter } from '../core/metadata/metadataWriter.ts'
import { loadJsonFixture } from '../core/metadata/fixtures/fixtures.ts'
import { fakeAudioEdit } from '../core/testing/audioFakes.ts'
import { fakeMetadataEnvironment, fakeMetadataWriter } from '../core/testing/metadataFakes.ts'
import { fakeTmdbCache, fakeTmdbClient } from '../core/testing/tmdbFakes.ts'
import { openTmdbCache, type TmdbCache } from '../core/tmdbCache.ts'
import { TmdbNetworkError, type TmdbClient } from '../core/tmdbClient.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from '../core/tmdbSchemas.ts'
import type { NfoPayload } from '../core/types.ts'
import {
  applyEventSchema,
  undoEventSchema,
  type ApplyEvent,
  type ApplyRequest,
  type AudioApplyRequest,
  type LibraryPlanRequest,
  type PlanEvent,
  type PreparedSlot,
  type RunEvent,
  type StartedRun,
  type UndoEvent,
} from './protocol.ts'
import { GuiSession, SessionError } from './session.ts'

let dir: string
let disposed: number
let crashLog: ReturnType<typeof fakeCrashLog>
const noFailure = (error: unknown) => {
  throw error
}

const MOVIES = ['Alien.1979.mkv', 'Heat.1995.mkv', 'Inception.2010.mkv']

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-gui-'))
  disposed = 0
  crashLog = fakeCrashLog()
  await mkdir(join(dir, 'inbox'), { recursive: true })
  for (const name of MOVIES) await writeFile(join(dir, 'inbox', name), '')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const configPath = () => join(dir, 'organizer.config.json')

function draft(overrides: Partial<ConfigDraft> = {}): ConfigDraft {
  return {
    ...DEFAULT_CONFIG_DRAFT,
    sourcePath: join(dir, 'inbox'),
    moviesPath: join(dir, 'Movies'),
    tvShowsPath: join(dir, 'TV Shows'),
    unmatchedPath: '',
    logsPath: join(dir, 'logs'),
    tmdbCachePath: join(dir, 'tmdb-cache.sqlite'),
    minimumVideoSizeMB: 0,
    enableOnlineLookup: true,
    tmdbApiKey: 'key',
    writeFileTags: false,
    writeNfo: false,
    downloadArtwork: false,
    ...overrides,
  }
}

async function session(configOverrides: Partial<ConfigDraft> = {}, writer: Partial<MetadataWriter> = {}) {
  await saveConfigDraft(configPath(), draft(configOverrides))
  return newSession(writer)
}

function newSession(writer: Partial<MetadataWriter> = {}): GuiSession {
  return new GuiSession({
    configPath: configPath(),
    planOptions: { client: fakeTmdbClient(), cache: fakeTmdbCache() },
    createWriter: () => fakeMetadataWriter({ dispose: async () => { disposed += 1 }, ...writer }),
    crashLog,
  })
}

function collector<T>() {
  const events: T[] = []
  return { events, emit: (event: T) => void events.push(event) }
}

const planned = (events: PlanEvent[]) => events.flatMap((event) => (event.type === 'plan' ? [event] : []))
const applyRowsOf = (events: ApplyEvent[]) => events.flatMap((event) => (event.type === 'row' ? [event] : []))
const undoRowsOf = (events: UndoEvent[]) => events.flatMap((event) => (event.type === 'row' ? [event] : []))

/** Follows a started run to its end; one that is still being checked is joined as soon as it begins. */
async function follow(target: GuiSession, { id }: StartedRun, emit: (event: RunEvent) => void): Promise<void> {
  while (target.status().waiting.some((entry) => entry.id === id && entry.state.kind !== 'failed')) await setTimeout(1)
  await target.followRun(id, emit)
}

const asApply = (emit: (event: ApplyEvent) => void) => (event: RunEvent) => emit(applyEventSchema.parse(event))

async function runPlan(target: GuiSession, slot: PreparedSlot, excludedKeys: string[], emit: (event: ApplyEvent) => void): Promise<void> {
  await follow(target, target.apply({ slot, planId: target.planItems(slot).planId, excludedKeys }), asApply(emit))
}

async function runAssign(target: GuiSession, previewId: string, emit: (event: ApplyEvent) => void): Promise<void> {
  await follow(target, target.applyAssign(previewId), asApply(emit))
}

async function runAudio(target: GuiSession, request: AudioApplyRequest, emit: (event: ApplyEvent) => void): Promise<void> {
  await follow(target, await target.applyAudio(request), asApply(emit))
}

async function runUndo(target: GuiSession, logPath: string, emit: (event: UndoEvent) => void): Promise<void> {
  await follow(target, target.applyUndo(logPath), (event) => emit(undoEventSchema.parse(event)))
}

function activeId(target: GuiSession): string {
  const { activeRun } = target.status()
  if (activeRun === null) throw new Error('expected an active run')
  return activeRun.id
}

async function planAndApply(target: GuiSession, excluded: string[] = []): Promise<ApplyEvent[]> {
  await target.buildInboxPlan({ refresh: false }, () => undefined)
  const apply = collector<ApplyEvent>()
  await runPlan(target, 'inbox', excluded, apply.emit)
  return apply.events
}

async function applyDoneLog(target: GuiSession): Promise<string> {
  const done = (await planAndApply(target)).at(-1)
  if (done?.type !== 'done') throw new Error('expected a done event')
  return done.logPath
}

const exists = (path: string) => access(path).then(() => true, () => false)
const logFiles = () => readdir(join(dir, 'logs'))

describe('buildInboxPlan', () => {
  test('emits progress with totals, then the plan of the inbox slot', async () => {
    const target = await session()
    const plan = collector<PlanEvent>()

    await target.buildInboxPlan({ refresh: false }, plan.emit)

    const progress = plan.events.filter((event) => event.type === 'progress')
    expect(progress.length).toBeGreaterThan(0)
    expect(progress.at(-1)).toEqual({ type: 'progress', done: MOVIES.length, total: MOVIES.length })
    expect(plan.events.at(-1)?.type).toBe('plan')
    const [event] = planned(plan.events)
    expect(event?.mode).toBe('Apply')
    expect(event?.items).toHaveLength(MOVIES.length)
    expect(event?.items.every((item) => item.kind === 'video' && item.status === 'Planned')).toBe(true)
    expect(event?.items.every((item) => !('payload' in item))).toBe(true)
    expect(target.planItems('inbox').items).toEqual(event?.items ?? [])
  })

  test('is busy while a plan is being built', async () => {
    const target = await session()
    const first = target.buildInboxPlan({ refresh: false }, () => undefined)

    await expect(target.buildInboxPlan({ refresh: false }, () => undefined)).rejects.toMatchObject({ code: 'busy' })
    await first
  })

  test('rejects with config-missing when there is no config file', async () => {
    const target = newSession()
    await expect(target.buildInboxPlan({ refresh: false }, () => undefined)).rejects.toMatchObject({ code: 'config-missing' })
  })

  test('reports a plan that fails to load as an internal error and leaves the session idle', async () => {
    const target = await session({ sourcePath: 'CHANGE_ME' })
    const plan = collector<PlanEvent>()
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)

    await target.buildInboxPlan({ refresh: false }, plan.emit)

    expect(plan.events).toMatchObject([{ type: 'started' }, { type: 'error', code: 'internal' }])
    expect(logged).toHaveBeenCalledTimes(1)
    expect(logged.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    expect(await target.closePlan('inbox')).toBe('nothing-to-save')
    logged.mockRestore()
  })
})

test('a plan that breaks for its own reason after a cancel reports the error', async () => {
  // one lookup only: another one would end with the cancel first
  for (const name of MOVIES.slice(1)) await rm(join(dir, 'inbox', name))
  await saveConfigDraft(configPath(), draft())
  const reported = spyOn(console, 'error').mockImplementation(() => undefined)
  const target: GuiSession = new GuiSession({
    configPath: configPath(),
    planOptions: {
      cache: fakeTmdbCache(),
      client: fakeTmdbClient({
        searchMovie: async () => {
          target.cancelRun(activeId(target))
          throw new Error('cache je poškodená')
        },
      }),
    },
    createWriter: () => fakeMetadataWriter(),
    crashLog,
  })
  const plan = collector<PlanEvent>()
  await target.buildInboxPlan({ refresh: false }, plan.emit)
  expect(plan.events.at(-1)).toMatchObject({ type: 'error', message: 'cache je poškodená' })
  expect(reported).toHaveBeenCalledTimes(1)
  reported.mockRestore()
})

describe('apply', () => {
  test('writes each finished row to the run log while the run goes on and records the run in the crash log', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const logLinesSeen: number[] = []
    await runPlan(target, 'inbox', [], (event) => {
      if (event.type !== 'row') return
      const [logName] = readdirSync(join(dir, 'logs')).filter((name) => name.endsWith('-apply.csv'))
      logLinesSeen.push(readFileSync(join(dir, 'logs', logName!), 'utf8').trimEnd().split('\r\n').length)
    })
    expect(logLinesSeen).toEqual([2, 3, 4])
    expect(crashLog.events).toEqual([
      `dir ${join(dir, 'logs')}`,
      'started run Usporiadať 3',
      'step 1',
      'step 2',
      'step 3',
      'finished Moved: 3',
    ])
  })

  test('is rejected with wrong-state before any plan exists', async () => {
    const target = await session()
    expect(() => target.apply({ slot: 'inbox', planId: 'none', excludedKeys: [] })).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  test('emits rows in order, moves files, skips the excluded source in the log and refuses a second apply', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const excluded = join(dir, 'inbox', 'Heat.1995.mkv')
    const apply = collector<ApplyEvent>()

    await runPlan(target, 'inbox', [excluded], apply.emit)

    const rows = applyRowsOf(apply.events)
    expect(rows.map((event) => event.index)).toEqual([0, 1, 2])
    expect(rows.every((event) => event.total === 3)).toBe(true)
    const done = apply.events.at(-1)
    if (done?.type !== 'done') throw new Error('expected a done event')
    expect(done.summary).toEqual([['Moved', 2], ['Skipped', 1]])
    expect(await exists(excluded)).toBe(true)
    expect(await exists(join(dir, 'Movies', 'Alien (1979)', 'Alien (1979).mkv'))).toBe(true)
    expect(done.logPath.endsWith('-apply.csv')).toBe(true)
    const log = await readRunLog(done.logPath)
    expect(log.find((row) => row.source === excluded)?.status).toBe('Skipped')
    expect(() => target.apply({ slot: 'inbox', planId: 'none', excludedKeys: [] })).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  test('leaves the subtitles of an excluded video where they are', async () => {
    for (const name of ['Alien.1979.srt', 'Heat.1995.srt']) await writeFile(join(dir, 'inbox', name), '')
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const apply = collector<ApplyEvent>()

    await runPlan(target, 'inbox', [join(dir, 'inbox', 'Heat.1995.mkv')], apply.emit)

    expect((await readdir(join(dir, 'inbox'))).sort()).toEqual(['Heat.1995.mkv', 'Heat.1995.srt'])
    const subtitle = applyRowsOf(apply.events).find(({ row }) => row.source.endsWith('Heat.1995.srt'))
    expect(subtitle?.row).toMatchObject({ status: 'Skipped', reason: 'Vylúčené používateľom v náhľade.' })
  })

  test('refuses a plan other than the one the user confirmed', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const { planId } = target.planItems('inbox')
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    expect(() => target.apply({ slot: 'inbox', planId, excludedKeys: [] })).toThrow(expect.objectContaining({ code: 'plan-changed' }))
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('rejects an excluded source missing from the plan and changes nothing', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const rejection = runPlan(target, 'inbox', ['C:\\nowhere\\ghost.mkv'], () => undefined)

    await expect(rejection).rejects.toMatchObject({ code: 'unknown-source' })
    await expect(rejection).rejects.toThrow('ghost.mkv')
    expect(await exists(join(dir, 'inbox', 'Alien.1979.mkv'))).toBe(true)
    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('allows planning again after an apply', async () => {
    const target = await session()
    await planAndApply(target)

    await target.buildInboxPlan({ refresh: false }, () => undefined)

    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('reports a log that cannot be saved as an internal error, disposes the writer and consumes the plan', async () => {
    await writeFile(join(dir, 'logs-file'), '')
    const target = await session({ logsPath: join(dir, 'logs-file') })
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)

    const events = await planAndApply(target)

    const last = events.at(-1)
    expect(last).toMatchObject({ type: 'error', code: 'internal' })
    expect(last?.type === 'error' && last.message !== '').toBe(true)
    expect(logged).toHaveBeenCalledTimes(1)
    expect(disposed).toBe(1)
    logged.mockRestore()
  })

  test('puts the inner messages of an aggregated finish failure into the error event', async () => {
    const target = await session({}, { dispose: async () => { throw new Error('rm failed') } })
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    let logPath = ''
    const apply = collector<ApplyEvent>()

    await runPlan(target, 'inbox', [], (event) => {
      // A run log that turns read-only mid-run makes the final save fail as well as the writer cleanup.
      if (event.type === 'row' && logPath === '') {
        const [name] = readdirSync(join(dir, 'logs')).filter((file) => file.endsWith('-apply.csv'))
        logPath = join(dir, 'logs', name!)
        chmodSync(logPath, 0o444)
      }
      apply.emit(event)
    })

    chmodSync(logPath, 0o644)
    const last = apply.events.at(-1)
    expect(last?.type === 'error' && last.message.includes('rm failed')).toBe(true)
    logged.mockRestore()
  })

  test('moves nothing when the run log cannot be created and says so', async () => {
    await writeFile(join(dir, 'logs-file'), '')
    const target = await session({ logsPath: join(dir, 'logs-file') })
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)

    const events = await planAndApply(target)

    expect(events.map((event) => event.type)).toEqual(['started', 'error'])
    for (const name of MOVIES) expect(await exists(join(dir, 'inbox', name))).toBe(true)
    expect(crashLog.events.some((event) => event.startsWith('started'))).toBe(false)
    logged.mockRestore()
  })

  test('still reports done with the log path when only the writer cleanup fails', async () => {
    const target = await session({}, { dispose: async () => { throw new Error('rm failed') } })
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)

    const done = (await planAndApply(target)).at(-1)

    if (done?.type !== 'done') throw new Error('expected a done event')
    expect(await exists(done.logPath)).toBe(true)
    expect(warned).toHaveBeenCalledTimes(1)
    warned.mockRestore()
  })

  test('keeps running when the emit callback throws and warns once', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)

    await runPlan(target, 'inbox', [], () => { throw new Error('client gone') })
    await target.whenIdle()

    expect(warned).toHaveBeenCalledTimes(1)
    expect(await exists(join(dir, 'Movies', 'Inception (2010)', 'Inception (2010).mkv'))).toBe(true)
    expect((await logFiles()).some((name) => name.endsWith('-apply.csv'))).toBe(true)
    warned.mockRestore()
  })
})

describe('planDetail', () => {
  async function matrixSession(): Promise<{ target: GuiSession; source: string }> {
    const inbox = join(dir, 'matrix-inbox')
    await mkdir(inbox, { recursive: true })
    const source = join(inbox, 'The.Matrix.1999.mkv')
    await writeFile(source, '')
    await saveConfigDraft(configPath(), draft({ sourcePath: inbox, writeFileTags: true }))
    const target = new GuiSession({
      configPath: configPath(),
      planOptions: {
        client: fakeTmdbClient({
          searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
          getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
        }),
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
      },
      createWriter: () => fakeMetadataWriter(),
      crashLog,
    })
    return { target, source }
  }

  test('returns the tags of a video in the plan under review', async () => {
    const { target, source } = await matrixSession()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const detail = target.planDetail('inbox', source)

    expect(detail.name).toEqual({ from: 'The.Matrix.1999.mkv', to: 'The Matrix (1999).mkv' })
    expect(detail.tags?.container).toBe('MKV')
    expect(detail.tags?.fields).toContainEqual({ label: 'Názov', value: 'The Matrix' })
  })

  test('rejects with wrong-state when no plan is under review', async () => {
    const { target, source } = await matrixSession()
    expect(() => target.planDetail('inbox', source)).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  test('rejects with unknown-source for a source outside the plan', async () => {
    const { target } = await matrixSession()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    expect(() => target.planDetail('inbox', 'nowhere.mkv')).toThrow(expect.objectContaining({ code: 'unknown-source' }))
  })
})

describe('closePlan', () => {
  test('saves the plan log once and then has nothing to save', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    expect(await target.closePlan('inbox')).toBe('saved')

    expect((await logFiles()).some((name) => name.endsWith('-apply.csv'))).toBe(true)
    expect(await target.closePlan('inbox')).toBe('nothing-to-save')
  })

  test('rejects an apply started while the log is still being saved', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const closing = target.closePlan('inbox')
    const apply = collector<ApplyEvent>()

    await expect(runPlan(target, 'inbox', [], apply.emit)).rejects.toMatchObject({ code: 'busy' })
    expect(await closing).toBe('saved')
  })

  test('rejects a second close while the first is still saving', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const first = target.closePlan('inbox')

    await expect(target.closePlan('inbox')).rejects.toMatchObject({ code: 'busy' })
    expect(await first).toBe('saved')
  })

  test('keeps the plan under review when the log cannot be saved, so a retry works', async () => {
    await writeFile(join(dir, 'logs'), '')
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await expect(target.closePlan('inbox')).rejects.toThrow()

    await rm(join(dir, 'logs'))
    const apply = collector<ApplyEvent>()
    await runPlan(target, 'inbox', [], apply.emit)
    expect(apply.events.at(-1)?.type).toBe('done')
  })

  test('leaves the log of an earlier run alone when a clock put back gives the plan the same id', async () => {
    setSystemTime(new Date(2026, 9, 25, 2, 30))
    try {
      const runLog = await applyDoneLog(await session())
      await writeFile(join(dir, 'inbox', MOVIES[0]!), '')
      // a program started again in the hour the clock repeats
      const target = newSession()
      await target.buildInboxPlan({ refresh: false }, () => undefined)

      expect(await target.closePlan('inbox')).toBe('saved')

      expect((await readRunLog(runLog)).map((row) => row.status)).toEqual(['Moved', 'Moved', 'Moved'])
      const planLog = (await logFiles()).filter((name) => name.endsWith('-apply.csv') && name !== basename(runLog))
      expect(planLog).toEqual(['plex-organizer-20261025-023001-apply.csv'])
      expect((await readRunLog(join(dir, 'logs', planLog[0]!))).map((row) => row.runId)).toEqual(['20261025-023001'])
    } finally {
      setSystemTime()
    }
  })

  test('whenIdle resolves only after the log is written', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const closing = target.closePlan('inbox')
    const logsAtIdle = target.whenIdle().then(logFiles)
    await closing

    expect((await logsAtIdle).some((name) => name.endsWith('-apply.csv'))).toBe(true)
  })
})

describe('leaving a plan under review', () => {
  const savedPlanLogs = async () => (await logFiles()).filter((name) => name.endsWith('-apply.csv'))

  test('buildPlan saves the unapplied plan log and plans again', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await target.buildInboxPlan({ refresh: false }, () => undefined)

    expect(await savedPlanLogs()).toHaveLength(1)
  })

  test('buildPlan rejects and keeps the plan under review when its log cannot be saved', async () => {
    await writeFile(join(dir, 'logs'), '')
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await expect(target.buildInboxPlan({ refresh: false }, () => undefined)).rejects.toThrow()

    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('previewUndo leaves an open plan in place and does not save its log', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await target.previewUndo(logPath)

    expect(await savedPlanLogs()).toEqual([basename(logPath)])
    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('saveConfig saves the unapplied plan log and writes the config', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await target.saveConfig(draft({ minimumVideoSizeMB: 7 }))

    expect(await savedPlanLogs()).toHaveLength(1)
    expect(() => target.planItems('inbox')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    expect((await target.configState()).draft.minimumVideoSizeMB).toBe(7)
  })
})

describe('status', () => {
  test('reports a run that never finished once, with the errors log path', async () => {
    const logs = join(dir, 'logs')
    createCrashLog(logs, () => new Date(2026, 10, 9, 18, 30), noFailure).runStarted({ kind: 'run', label: 'Usporiadať', runId: 'r1', total: 3, logPath: 'x.csv' })
    crashLog = fakeCrashLog(logs)
    const target = await session()
    expect(target.status()).toEqual({
      errorsLogPath: join(logs, 'plexmo-errors.log'),
      unfinishedRun: { kind: 'run', label: 'Usporiadať', runId: 'r1', total: 3, logPath: 'x.csv', startedAt: new Date(2026, 10, 9, 18, 30).toISOString() },
      activeRun: null,
      waiting: [],
      quitting: false,
    })
    const first = target.status().unfinishedRun
    expect(target.status().unfinishedRun).toEqual(first)
    expect(newSession().status().unfinishedRun).toBeNull()
  })

  test('does not take the marker of a run that starts after the session', async () => {
    const logs = join(dir, 'logs')
    crashLog = fakeCrashLog(logs)
    const target = await session()
    createCrashLog(logs, () => new Date(), noFailure).runStarted({ kind: 'run', label: 'Usporiadať', runId: 'r2', total: 1, logPath: 'y.csv' })
    expect(target.status().unfinishedRun).toBeNull()
    expect(existsSync(join(logs, 'plexmo-unfinished-run.json'))).toBe(true)
  })
})

describe('undo', () => {
  test('moves the crash log to the logs folder a saved config names', async () => {
    const target = await session()
    await target.saveConfig(draft({ logsPath: join(dir, 'other-logs') }))
    expect(crashLog.events.at(-1)).toBe(`dir ${join(dir, 'other-logs')}`)
  })

  test('records the undo run in the crash log', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)
    crashLog.events.length = 0
    await runUndo(target, logPath, () => undefined)
    expect(crashLog.events.filter((event) => !event.startsWith('step'))).toEqual([
      'started undo Vrátiť beh 3',
      'finished Moved: 3',
    ])
  })

  test('previewUndo rejects a path that is not an undoable log', async () => {
    const target = await session()
    await applyDoneLog(target)
    await expect(target.previewUndo(join(dir, 'logs', 'other.csv'))).rejects.toMatchObject({ code: 'unknown-log' })
  })

  test('previews an undo and moves the files back', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)

    const preview = await target.previewUndo(logPath)
    expect(preview).toMatchObject({ logPath, mode: 'Apply', counts: { moves: 3, videos: 3, subtitles: 0, deletes: 0, restores: 0, retainedTagWrites: 0 } })

    const undo = collector<UndoEvent>()
    await runUndo(target, logPath, undo.emit)

    expect(undoRowsOf(undo.events).map((event) => event.index)).toEqual([0, 1, 2])
    expect(undo.events.at(-1)).toMatchObject({ type: 'done', summary: { moved: 3, deleted: 0, restored: 0, skipped: 0, conflicts: 0 }, cancelled: false })
    for (const name of MOVIES) expect(await exists(join(dir, 'inbox', name))).toBe(true)
  })

  test('lets the user leave an undo preview for a new plan or a settings save', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)

    await target.saveConfig((await target.configState()).draft)
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('applyUndo is rejected outside undo review', async () => {
    const target = await session()
    await expect(runUndo(target, 'run.csv', () => undefined)).rejects.toMatchObject({ code: 'wrong-state' })
  })

  test('applyUndo refuses a log other than the previewed one and moves nothing', async () => {
    const target = await session()
    await target.previewUndo(await applyDoneLog(target))

    await expect(runUndo(target, join(dir, 'logs', 'other.csv'), () => undefined)).rejects.toMatchObject({ code: 'wrong-state' })

    for (const name of MOVIES) expect(await exists(join(dir, 'inbox', name))).toBe(false)
  })
})

describe('run records', () => {
  const only = async (target: GuiSession) => {
    const [entry, ...rest] = await target.processes()
    if (entry === undefined || rest.length > 0) throw new Error('expected one process')
    return entry
  }

  test('a finished run is on record by the time done arrives', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const [first] = target.planItems('inbox').items
    let recordAtDone = ''

    await runPlan(target, 'inbox', [first!.key], (event) => {
      // read at once, so a record written after the event would not be there
      if (event.type === 'done') recordAtDone = readFileSync(event.logPath.replace('.csv', '.json'), 'utf8')
    })

    expect(JSON.parse(recordAtDone)).toMatchObject({ run: { kind: 'done' } })
    expect(await only(target)).toMatchObject({
      mode: 'Apply',
      run: { kind: 'done', videosTotal: 2, videosFinished: 2, leftOut: 1, review: 0, failedSteps: 0 },
      undo: null,
      undoBlock: null,
    })
  })

  test('records a stopped run', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await runPlan(target, 'inbox', [], (event) => {
      if (event.type === 'row' && event.index === 0) target.cancelRun(activeId(target))
    })

    expect((await only(target)).run).toMatchObject({ kind: 'stopped', videosTotal: 3, videosFinished: 1 })
  })

  test('records a run that crashed', async () => {
    const target = await session()
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)
    crashLog.runStep = () => {
      throw new Error('disk on fire')
    }

    await planAndApply(target)

    expect((await only(target)).run).toMatchObject({ kind: 'crashed', error: 'disk on fire' })
    logged.mockRestore()
  })

  test.each<[string, (target: GuiSession) => Promise<void>, (event: UndoEvent, target: GuiSession) => void, object]>([
    ['a complete undo', async () => undefined, () => undefined, { undo: { kind: 'done', isStopped: false, problems: [] }, undoBlock: 'undone' }],
    [
      'an undo with a conflict',
      async () => writeFile(join(dir, 'inbox', MOVIES[0]!), 'taken'),
      () => undefined,
      { undo: { kind: 'done', summary: { conflicts: 1 }, problems: [{ reason: 'Pôvodná cesta už existuje.' }] }, undoBlock: null },
    ],
    [
      'a stopped undo',
      async () => undefined,
      (event, target) => {
        if (event.type === 'row' && event.index === 0) target.cancelRun(activeId(target))
      },
      { undo: { kind: 'done', isStopped: true }, undoBlock: null },
    ],
    [
      'an undo that crashed',
      async () => {
        crashLog.runStep = () => {
          throw new Error('disk on fire')
        }
      },
      () => undefined,
      { undo: { kind: 'crashed', error: 'disk on fire' }, undoBlock: null },
    ],
  ])('records %s', async (_case, before, onEvent, expected) => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)
    await target.previewUndo(logPath)
    await before(target)

    await runUndo(target, logPath, (event) => onEvent(event, target))

    expect(await only(target)).toMatchObject({ run: { kind: 'done' }, ...expected })
    logged.mockRestore()
  })

  test('a second undo does only what the first one left and then the run is undone', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)
    await runUndo(target, logPath, (event) => {
      if (event.type === 'row' && event.index === 0) target.cancelRun(activeId(target))
    })

    expect((await target.previewUndo(logPath)).counts).toMatchObject({ moves: 2, videos: 2 })
    await runUndo(target, logPath, () => undefined)

    expect(await only(target)).toMatchObject({ undo: { kind: 'done', summary: { moved: 3, conflicts: 0 } }, undoBlock: 'undone' })
    await expect(target.previewUndo(logPath)).rejects.toMatchObject({ code: 'wrong-state' })
  })

  test('an undo after a crashed one leaves out the step that was finished', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)
    await target.previewUndo(logPath)
    crashLog.runStep = () => {
      throw new Error('disk on fire')
    }
    await runUndo(target, logPath, () => undefined)

    expect((await target.previewUndo(logPath)).counts.moves).toBe(2)
    logged.mockRestore()
  })

  test('an undo after one cut short by a killed program leaves out what was finished', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    const record = logPath.replace('.csv', '.json')
    await target.previewUndo(logPath)
    let atKill = ''
    await runUndo(target, logPath, (event) => {
      if (event.type !== 'row' || event.index !== 0) return
      atKill = readFileSync(record, 'utf8')
      target.cancelRun(activeId(target))
    })
    // what a kill after the first step leaves: the start of the undo, and a line cut in half
    writeFileSync(record, atKill)
    appendFileSync(logPath.replace('.csv', '.undone'), 'move:C:')

    expect((await target.previewUndo(logPath)).counts.moves).toBe(2)
    await runUndo(target, logPath, () => undefined)
    expect(await only(target)).toMatchObject({ undoBlock: 'undone' })
  })

  test('refuses an undo when the list of finished steps cannot be read', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await mkdir(logPath.replace('.csv', '.undone'))

    await expect(target.previewUndo(logPath)).rejects.toThrow()
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(await only(target)).toMatchObject({ undoBlock: 'unreadable' })
    warned.mockRestore()
  })

  test('an undo that found nothing to move back can be tried again', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    const library = join(dir, 'movies')
    await rename(library, `${library}-away`)
    await target.previewUndo(logPath)
    await runUndo(target, logPath, () => undefined)

    expect(await only(target)).toMatchObject({ undo: { kind: 'done', summary: { moved: 0 } }, undoBlock: null })
  })

  test('keeps the run being undone in the list and tells a joining page what is undone', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)
    const joined = collector<RunEvent>()
    let listed: ReturnType<typeof only> | null = null
    let following: Promise<void> | null = null

    await runUndo(target, logPath, (event) => {
      if (event.type !== 'row' || event.index !== 0) return
      following = target.followRun(activeId(target), joined.emit)
      target.pauseRun(activeId(target))
      listed = only(target)
      void listed.finally(() => target.resumeRun(activeId(target)))
    })
    await following

    expect(await listed!).toMatchObject({ logPath, undo: { kind: 'running' } })
    expect(joined.events[0]).toMatchObject({ type: 'started', mode: 'Apply', logPath, counts: { moves: 3, deletes: 0, restores: 0 } })
  })
})

describe('pausing a plan in preparation', () => {
  async function pausedPlanning() {
    await saveConfigDraft(configPath(), draft())
    const searched: string[] = []
    const target = new GuiSession({
      configPath: configPath(),
      planOptions: {
        client: fakeTmdbClient({
          searchMovie: async (title) => {
            searched.push(title)
            return []
          },
        }),
        cache: fakeTmdbCache(),
      },
      createWriter: () => fakeMetadataWriter(),
      crashLog,
    })
    const paused = Promise.withResolvers<void>()
    const events: PlanEvent[] = []
    const planning = target.buildInboxPlan({ refresh: false }, (event) => {
      events.push(event)
      if (event.type === 'progress' && event.done === 0) {
        target.pauseRun(activeId(target))
        paused.resolve()
      }
    })
    await paused.promise
    await setTimeout(20)
    return { target, searched, events, planning }
  }

  test('sends no lookup until resumed', async () => {
    const { target, searched, events, planning } = await pausedPlanning()
    expect(searched).toEqual([])
    expect(target.isBusy()).toBe(false)
    const joined = collector<RunEvent>()
    const following = target.followRun(activeId(target), joined.emit)
    expect(joined.events).toContainEqual({ type: 'control', state: 'paused' })

    target.resumeRun(activeId(target))
    await Promise.all([planning, following])

    expect(searched).toHaveLength(MOVIES.length)
    expect(events.at(-1)?.type).toBe('plan')
  })

  test('pauses before the source folder is read', async () => {
    const target = await session()
    const events: PlanEvent[] = []
    const planning = target.buildInboxPlan({ refresh: false }, (event) => events.push(event))
    while (target.status().activeRun === null) await setTimeout(1)
    target.pauseRun(activeId(target))
    await setTimeout(50)
    expect(events).toEqual([{ type: 'started', runId: activeId(target) }, { type: 'control', state: 'paused' }])

    target.resumeRun(activeId(target))
    await planning

    expect(events.at(-1)?.type).toBe('plan')
  })

  test.each<[string, (target: GuiSession) => void]>([
    ['cancel', (target) => target.cancelRun(activeId(target))],
    ['quit', (target) => void target.requestQuit()],
  ])('%s ends a paused plan', async (_case, end) => {
    const { target, events, planning } = await pausedPlanning()

    end(target)
    await planning

    expect(events.slice(-2)).toEqual([{ type: 'control', state: 'cancelling' }, { type: 'cancelled' }])
  })
})

test('is busy while a plan is prepared or a run goes on, not while the run is paused', async () => {
  const target = await session()
  const building = target.buildInboxPlan({ refresh: false }, () => undefined)
  const whilePlanning = target.isBusy()
  await building
  const whileReviewing = target.isBusy()
  const whileApplying: boolean[] = []

  await runPlan(target, 'inbox', [], (event) => {
    if (event.type !== 'row' || event.index !== 0) return
    whileApplying.push(target.isBusy())
    target.pauseRun(activeId(target))
    whileApplying.push(target.isBusy())
    target.resumeRun(activeId(target))
  })

  expect([whilePlanning, whileReviewing, ...whileApplying]).toEqual([true, false, true, false])
})

describe('requestQuit', () => {
  test('stops an apply after the current video, saves the log and disposes before it resolves', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    let quit: Promise<void> | null = null
    let disposedWhenQuitResolved = -1
    const apply = collector<ApplyEvent>()

    await runPlan(target, 'inbox', [], (event) => {
      apply.emit(event)
      if (event.type === 'row' && event.index === 0) {
        quit = target.requestQuit().then(() => { disposedWhenQuitResolved = disposed })
      }
    })
    await quit

    expect(disposedWhenQuitResolved).toBe(1)
    const done = apply.events.at(-1)
    if (done?.type !== 'done') throw new Error('expected a done event')
    const log = await readRunLog(done.logPath)
    expect(log.map((row) => row.status)).toEqual(['Moved', 'Skipped', 'Skipped'])
    expect(log.slice(1).every((row) => row.reason === RUN_STOPPED_REASON)).toBe(true)
  })

  test('saves the plan log when quitting while reviewing', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    await target.requestQuit()

    expect((await logFiles()).some((name) => name.endsWith('-apply.csv'))).toBe(true)
  })

  test('cancels a plan that is being prepared and leaves no plan', async () => {
    const target = await session()
    const plan = collector<PlanEvent>()
    const building = target.buildInboxPlan({ refresh: false }, plan.emit)

    await target.requestQuit()
    await building

    expect(plan.events.at(-1)).toEqual({ type: 'cancelled' })
    expect(() => target.planItems('inbox')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  test('refuses to start or prepare anything once quitting began', async () => {
    const target = await session()
    await target.previewUndo(await applyDoneLog(target))
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const quit = target.requestQuit()

    const refused = { code: 'wrong-state', message: 'Program sa ukončuje.' }
    await expect(runPlan(target, 'inbox', [], () => undefined)).rejects.toMatchObject(refused)
    await quit
    await expect(runUndo(target, 'run.csv', () => undefined)).rejects.toMatchObject(refused)
    await expect(target.buildInboxPlan({ refresh: false }, () => undefined)).rejects.toMatchObject(refused)
    await expect(target.saveConfig(draft())).rejects.toMatchObject(refused)
    await expect(target.clearTmdbCache()).rejects.toMatchObject(refused)
  })

  test('refuses a cache clearing that was waiting for the config to load', async () => {
    await saveConfigDraft(configPath(), draft())
    const target = new GuiSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog })

    const clearing = target.clearTmdbCache()
    const quit = target.requestQuit()

    await expect(clearing).rejects.toMatchObject({ code: 'wrong-state' })
    await quit
  })

  test('refuses a plan and a settings save that were waiting for a plan to close', async () => {
    for (const start of [
      (target: GuiSession) => target.buildInboxPlan({ refresh: false }, () => undefined),
      (target: GuiSession) => target.saveConfig(draft({ minimumVideoSizeMB: 7 })),
    ]) {
      const target = await session()
      await target.buildInboxPlan({ refresh: false }, () => undefined)

      const waiting = start(target)
      const quit = target.requestQuit()

      await expect(waiting).rejects.toMatchObject({ code: 'wrong-state' })
      await quit
      expect((await target.configState()).draft.minimumVideoSizeMB).toBe(0)
    }
  })

  test('resolves a second concurrent quit only after the plan log is saved', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const first = target.requestQuit()
    const logsAtSecond = target.requestQuit().then(logFiles)
    await first

    expect((await logsAtSecond).filter((name) => name.endsWith('-apply.csv'))).toHaveLength(1)
  })

  test('is reported by the status as soon as it is asked for', async () => {
    const target = await session()
    expect(target.status().quitting).toBe(false)

    const quit = target.requestQuit()

    expect(target.status().quitting).toBe(true)
    await quit
  })

  test('stops an undo between rows', async () => {
    const target = await session()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)
    let quit: Promise<void> | null = null
    const undo = collector<UndoEvent>()

    await runUndo(target, logPath, (event) => {
      undo.emit(event)
      if (event.type === 'row' && event.index === 0) quit = target.requestQuit()
    })
    await quit

    expect(undoRowsOf(undo.events).map((event) => event.row.status)).toEqual(['Moved', 'Skipped', 'Skipped'])
    expect(undoRowsOf(undo.events).map((event) => event.isLeftOut)).toEqual([false, true, true])
    expect(undo.events.at(-1)).toMatchObject({ type: 'done', summary: { moved: 1, deleted: 0, restored: 0, skipped: 2, conflicts: 0 }, cancelled: true })
  })
})

describe('config', () => {
  test('configState reports a missing file with the default draft and no cache file', async () => {
    expect(await newSession().configState()).toEqual({ exists: false, draft: DEFAULT_CONFIG_DRAFT, tmdbCacheFile: null })
  })

  test('saveConfig writes the draft that configState then returns with the resolved cache file', async () => {
    const target = newSession()
    await target.saveConfig(draft({ minimumVideoSizeMB: 7 }))
    expect(await target.configState()).toEqual({
      exists: true,
      draft: draft({ minimumVideoSizeMB: 7 }),
      tmdbCacheFile: join(dir, 'tmdb-cache.sqlite'),
    })
  })

  test('configState shows the sqlite file a .json cache path resolves to', async () => {
    const target = await session({ tmdbCachePath: join(dir, 'old-cache.json') })
    expect((await target.configState()).tmdbCacheFile).toBe(join(dir, 'old-cache.sqlite'))
  })

  test('configState has no cache file while the saved config does not load', async () => {
    const target = await session({ sourcePath: join(dir, 'missing-inbox') })
    expect(await target.configState()).toMatchObject({ exists: true, tmdbCacheFile: null })
  })

  test('saveConfig refuses a wrong draft, writes nothing and keeps the plan', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)

    const result = await target.saveConfig(draft({ sourcePath: join(dir, 'missing'), minimumVideoSizeMB: 7 }))

    expect(result).toMatchObject({ kind: 'invalid', errors: [{ key: 'sourcePath' }] })
    expect((await target.configState()).draft).toEqual(draft())
    expect(() => target.planItems('inbox')).not.toThrow()
  })

  test('saveConfig cancels a plan in preparation, and no plan starts before the new settings are written', async () => {
    const target = await session()
    const plan = collector<PlanEvent>()
    const building = target.buildInboxPlan({ refresh: false }, plan.emit)

    const saving = target.saveConfig(draft({ minimumVideoSizeMB: 7 }))
    await building

    expect(plan.events.at(-1)).toEqual({ type: 'cancelled' })
    await expect(target.buildInboxPlan({ refresh: false }, () => undefined)).rejects.toMatchObject({ code: 'busy' })
    expect(await saving).toEqual({ kind: 'saved' })
    expect((await target.configState()).draft.minimumVideoSizeMB).toBe(7)
    await target.buildInboxPlan({ refresh: false }, () => undefined)
  })

  test('saveConfig is busy while a run writes', async () => {
    const target = await session()
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    const running = runPlan(target, 'inbox', [], () => undefined)
    await expect(target.saveConfig(draft())).rejects.toMatchObject({ code: 'busy' })
    await running
  })
})

describe('assign', () => {
  const VIDEO = 'pulp_cz_final'
  const MOVIE = { kind: 'movie', tmdbId: 603 } as const
  const EPISODE = { kind: 'episode', tmdbId: 1399, season: 1, episode: 2, query: 'thrones' } as const
  const MATRIX = () => join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999)')
  const review = (name: string) => join(dir, 'Review', name)
  const nothing = () => undefined

  async function assignSession(overrides: Partial<TmdbClient> = {}, config: Partial<ConfigDraft> = {}, writer: Partial<MetadataWriter> = {}) {
    await mkdir(join(dir, 'Review'), { recursive: true })
    await writeFile(review(`${VIDEO}.mkv`), 'video')
    await writeFile(review(`${VIDEO}.srt`), 'subtitle')
    await saveConfigDraft(configPath(), draft({ unmatchedPath: join(dir, 'Review'), ...config }))
    const client = fakeTmdbClient({
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
      getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
      getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
      ...overrides,
    })
    const target = new GuiSession({ configPath: configPath(), planOptions: { client, cache: fakeTmdbCache() }, createWriter: () => fakeMetadataWriter(writer), crashLog })
    await target.scanLibrary('unmatched')
    return target
  }

  const previewMovie = (target: GuiSession) => target.previewAssign({ video: review(`${VIDEO}.mkv`), media: MOVIE })

  async function readyPreview(target: GuiSession) {
    const preview = await previewMovie(target)
    if (preview.kind !== 'ready') throw new Error(`expected a ready preview, got ${preview.kind}`)
    return preview
  }

  /** A TMDb whose answer waits for `answer`, so something else can happen during a preview. */
  function slowTmdb() {
    const asked = Promise.withResolvers<void>()
    const answered = Promise.withResolvers<void>()
    const getMovieDetails: TmdbClient['getMovieDetails'] = async () => {
      asked.resolve()
      await answered.promise
      return TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
    }
    return { asked: asked.promise, answer: () => answered.resolve(), getMovieDetails }
  }

  test('moves the video with its subtitle, shows the run in Procesy and undo puts both back', async () => {
    const target = await assignSession()
    const preview = await readyPreview(target)
    expect(preview).toMatchObject({ source: review(`${VIDEO}.mkv`), destination: `${MATRIX()}.mkv`, conflicts: [], companions: 1, episodeCount: null, episodeName: null })

    const apply = collector<ApplyEvent>()
    await runAssign(target, preview.previewId, apply.emit)

    expect(readFileSync(`${MATRIX()}.mkv`, 'utf8')).toBe('video')
    expect(readFileSync(`${MATRIX()}.srt`, 'utf8')).toBe('subtitle')
    const done = apply.events.at(-1)
    if (done?.type !== 'done') throw new Error('expected a done event')
    expect((await target.processes()).map((run) => [run.logPath, run.mode])).toEqual([[done.logPath, 'Assign']])

    expect((await target.previewUndo(done.logPath)).mode).toBe('Assign')
    await runUndo(target, done.logPath, nothing)
    expect(readFileSync(review(`${VIDEO}.mkv`), 'utf8')).toBe('video')
    expect(readFileSync(review(`${VIDEO}.srt`), 'utf8')).toBe('subtitle')
  })

  test('does not overwrite a target that appeared after the preview', async () => {
    const target = await assignSession()
    const { previewId } = await readyPreview(target)
    await mkdir(dirname(MATRIX()), { recursive: true })
    await writeFile(`${MATRIX()}.mkv`, 'older')

    const apply = collector<ApplyEvent>()
    await runAssign(target, previewId, apply.emit)

    expect(readFileSync(`${MATRIX()}.mkv`, 'utf8')).toBe('older')
    expect(readFileSync(review(`${VIDEO}.mkv`), 'utf8')).toBe('video')
    expect(applyRowsOf(apply.events)[0]?.row.status).toBe('Conflict')
  })

  test('names the taken targets of the video and its subtitle', async () => {
    const target = await assignSession()
    await mkdir(dirname(MATRIX()), { recursive: true })
    await writeFile(`${MATRIX()}.srt`, 'older')
    expect(await readyPreview(target)).toMatchObject({ conflicts: [`${MATRIX()}.srt`], companions: 0 })
  })

  test('puts an episode into the folder the library has for the show, without a scan before', async () => {
    const show = join(dir, 'TV Shows', 'Hra o tróny')
    await mkdir(join(show, 'Season 01'), { recursive: true })
    await writeFile(join(show, 'Season 01', 'Hra o tróny - S01E01.mkv'), '')
    await writeFile(join(show, 'tvshow.nfo'), '<tvshow><title>Hra o tróny</title><uniqueid type="tmdb" default="true">1399</uniqueid></tvshow>')
    const target = await assignSession()

    expect(await target.previewAssign({ video: review(`${VIDEO}.mkv`), media: EPISODE })).toMatchObject({
      destination: join(show, 'Season 01', 'Hra o tróny - S01E02 - The Kingsroad.mkv'),
      episodeCount: 3,
      episodeName: 'The Kingsroad',
    })
  })

  test.each<[string, (show: string) => Promise<string>]>([
    [
      'renamed after the scan',
      async (show) => {
        const renamed = join(dirname(show), 'Hra o tróny CZ')
        await rename(show, renamed)
        return renamed
      },
    ],
    [
      'in a library the settings name since the scan',
      async (show) => {
        const library = join(dir, 'Seriály')
        await rename(dirname(show), library)
        await saveConfigDraft(configPath(), draft({ unmatchedPath: join(dir, 'Review'), tvShowsPath: library }))
        return join(library, basename(show))
      },
    ],
  ])('finds the folder of the show %s', async (_case, change) => {
    const show = join(dir, 'TV Shows', 'Hra o tróny')
    await mkdir(join(show, 'Season 01'), { recursive: true })
    await writeFile(join(show, 'Season 01', 'Hra o tróny - S01E01.mkv'), '')
    await writeFile(join(show, 'tvshow.nfo'), '<tvshow><uniqueid type="tmdb">1399</uniqueid></tvshow>')
    const target = await assignSession()
    await target.scanLibrary('shows')

    const expected = await change(show)

    const preview = await target.previewAssign({ video: review(`${VIDEO}.mkv`), media: EPISODE })
    if (preview.kind !== 'ready') throw new Error(`expected a ready preview, got ${preview.kind}`)
    expect(dirname(dirname(preview.destination))).toBe(expected)
  })

  test('refuses a preview made before a run', async () => {
    const target = await assignSession()
    const { previewId } = await readyPreview(target)

    await planAndApply(target)

    await expect(runAssign(target, previewId, nothing)).rejects.toMatchObject({ code: 'wrong-state' })
    expect(await exists(review(`${VIDEO}.mkv`))).toBe(true)
  })

  test('a preview made during an assign run is refused after it, one asked for again is not', async () => {
    await mkdir(join(dir, 'Review'))
    await writeFile(review('other.mkv'), 'other')
    const target = await assignSession()
    const first = await readyPreview(target)
    const previewOther = () => target.previewAssign({ video: review('other.mkv'), media: EPISODE })
    let during: ReturnType<typeof previewOther> | null = null
    await runAssign(target, first.previewId, (event) => {
      if (event.type !== 'row' || event.index !== 0) return
      target.pauseRun(activeId(target))
      during = previewOther()
      void during.finally(() => target.resumeRun(activeId(target)))
    })
    const early = await during!
    if (early.kind !== 'ready') throw new Error(`expected a ready preview, got ${early.kind}`)

    await expect(runAssign(target, early.previewId, nothing)).rejects.toMatchObject({ code: 'wrong-state' })
    const again = await previewOther()
    if (again.kind !== 'ready') throw new Error(`expected a ready preview, got ${again.kind}`)
    await runAssign(target, again.previewId, nothing)

    expect(readFileSync(again.destination, 'utf8')).toBe('other')
  })

  test('undo keeps the files of a show folder while another video is in it, and the run is still undone', async () => {
    const other = join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'other.mkv')
    const writer = {
      writeNfo: async (path: string, { content }: NfoPayload) => {
        await writeFile(path, content)
        return { status: 'Written', reason: '', backupPath: null } as const
      },
    }
    const target = await assignSession({}, { writeNfo: true }, writer)
    const preview = await target.previewAssign({ video: review(`${VIDEO}.mkv`), media: EPISODE })
    if (preview.kind !== 'ready') throw new Error(`expected a ready preview, got ${preview.kind}`)
    const apply = collector<ApplyEvent>()
    await runAssign(target, preview.previewId, apply.emit)
    const done = apply.events.at(-1)
    if (done?.type !== 'done') throw new Error('expected a done event')
    await writeFile(other, '')

    const undoPreview = await target.previewUndo(done.logPath)
    const undo = collector<UndoEvent>()
    await runUndo(target, done.logPath, undo.emit)

    const showNfo = join(dirname(dirname(other)), 'tvshow.nfo')
    const episodeNfo = preview.destination.replace('.mkv', '.nfo')
    expect(undoPreview.counts.deletes).toBe(1)
    expect(undoPreview.rows.flatMap((row) => (row.kind === 'delete' ? [row.path] : []))).toEqual([episodeNfo])
    expect(undoRowsOf(undo.events).at(-1)?.row).toMatchObject({ path: showNfo, status: 'Skipped', reason: 'Ostáva, v priečinku je ďalšie video.' })
    expect([await exists(showNfo), await exists(episodeNfo)]).toEqual([true, false])
    expect((await target.processes())[0]?.undoBlock).toBe('undone')
  })

  test('runs only the newest preview', async () => {
    const target = await assignSession()
    const older = await readyPreview(target)
    await readyPreview(target)

    await expect(runAssign(target, older.previewId, nothing)).rejects.toMatchObject({ code: 'wrong-state' })
    await expect(runAssign(target, 'foreign', nothing)).rejects.toMatchObject({ code: 'wrong-state' })
    expect(await exists(review(`${VIDEO}.mkv`))).toBe(true)
  })

  test.each<[string, (target: GuiSession) => Promise<unknown>]>([
    ['the settings were saved', (target) => target.saveConfig(draft({ unmatchedPath: join(dir, 'Review') }))],
    ['a run wrote', (target) => planAndApply(target)],
  ])('drops a preview that ends after %s', async (_case, change) => {
    const slow = slowTmdb()
    const target = await assignSession({ getMovieDetails: slow.getMovieDetails })
    const preview = previewMovie(target)
    await slow.asked
    await change(target)
    slow.answer()
    await expect(preview).rejects.toMatchObject({ code: 'wrong-state' })
  })

  test('refuses a video outside the last scan of unmatched files', async () => {
    const target = await assignSession()
    const video = join(dir, 'inbox', 'Heat.1995.mkv')
    await expect(target.previewAssign({ video, media: MOVIE })).rejects.toMatchObject({ code: 'unknown-source' })
  })

  test('tells a TMDb that does not answer from one that is off', async () => {
    const down = await assignSession({ searchMovie: () => Promise.reject(new TmdbNetworkError('TMDb neodpovedá')) })
    await expect(down.searchTmdb('movie', 'matrix')).rejects.toMatchObject({ code: 'tmdb-failed' })
    const off = await assignSession({}, { enableOnlineLookup: false })
    await expect(off.searchTmdb('movie', 'matrix')).rejects.toMatchObject({ code: 'tmdb-off' })
  })

  test('closing a preview forgets it and saves no log', async () => {
    const target = await assignSession()
    const { previewId } = await readyPreview(target)

    expect(await target.closePlan('unmatched')).toBe('nothing-to-save')

    expect(await exists(join(dir, 'logs'))).toBe(false)
    await expect(runAssign(target, previewId, nothing)).rejects.toMatchObject({ code: 'wrong-state' })
  })
})

describe('library flow', () => {
  const MATRIX_VIDEO = () => join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).mkv')
  const NO_REFRESH = { refresh: false }
  const nothing = () => undefined

  const ALL_OUTPUTS = { nfo: true, artwork: true, tags: true }
  const libraryPlan = (videos: string[]): LibraryPlanRequest => ({ tab: 'movies', videos, overwrite: 'none', refresh: false, outputs: ALL_OUTPUTS })

  function matrixClient(overrides: Partial<TmdbClient> = {}): TmdbClient {
    return fakeTmdbClient({
      searchMovie: async (query) => (query.toLowerCase().includes('matrix') ? [{ id: 603, title: 'The Matrix', releaseYear: 1999 }] : []),
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
      ...overrides,
    })
  }

  async function librarySession(
    options: { client?: TmdbClient; cache?: TmdbCache; config?: Partial<ConfigDraft> } = {},
  ): Promise<GuiSession> {
    await mkdir(dirname(MATRIX_VIDEO()), { recursive: true })
    await writeFile(MATRIX_VIDEO(), '')
    await saveConfigDraft(configPath(), draft({ writeNfo: true, ...options.config }))
    return new GuiSession({
      configPath: configPath(),
      planOptions: {
        client: options.client ?? matrixClient(),
        cache: options.cache ?? fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
      },
      createWriter: () => fakeMetadataWriter({ dispose: async () => { disposed += 1 } }),
      crashLog,
    })
  }

  async function sessionWithBothPlans(): Promise<GuiSession> {
    const target = await librarySession()
    await target.buildInboxPlan(NO_REFRESH, nothing)
    await target.scanLibrary('movies')
    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), nothing)
    return target
  }

  test('status names the tab and mode of a library plan while it is built and applied', async () => {
    const target = await librarySession()
    await target.scanLibrary('movies')
    const seen = new Set<string>()
    const look = () => void seen.add(JSON.stringify(target.status().activeRun))

    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), (event) => event.type === 'progress' && look())
    await runPlan(target, 'library', [], (event) => event.type === 'row' && look())

    const place = { slot: 'library', tab: 'movies', overwrite: 'none' }
    expect([...seen].map((run) => JSON.parse(run))).toMatchObject([{ kind: 'planning', ...place }, { kind: 'applying', ...place }])
  })

  test('a library plan does not close the inbox plan', async () => {
    const target = await librarySession()
    await target.buildInboxPlan(NO_REFRESH, nothing)
    await target.scanLibrary('movies')
    const library = collector<PlanEvent>()

    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), library.emit)

    expect(planned(library.events)[0]?.mode).toBe('Tag')
    expect(target.planItems('inbox').items).toHaveLength(MOVIES.length)
    expect(target.planItems('library').items.some((item) => item.key === MATRIX_VIDEO())).toBe(true)
    expect(await exists(join(dir, 'logs'))).toBe(false)

    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), nothing)

    expect(await logFiles()).toHaveLength(1)
    expect((await logFiles())[0]).toEndWith('-tag.csv')
    expect(target.planItems('inbox').items).toHaveLength(MOVIES.length)
  })

  test('inbox plan rows are revalidated after a library run', async () => {
    const target = await sessionWithBothPlans()
    const heat = join(dir, 'inbox', 'Heat.1995.mkv')
    await rm(heat)

    await runPlan(target, 'library', [], nothing)

    expect(target.planDetail('inbox', heat).row.status).toBe('Conflict')
    expect(target.planDetail('inbox', join(dir, 'inbox', 'Alien.1979.mkv')).row.status).toBe('Planned')
  })

  test('library plan rows are revalidated after an undo', async () => {
    const target = await librarySession()
    const logPath = await applyDoneLog(target)
    await target.scanLibrary('movies')
    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), nothing)
    await target.previewUndo(logPath)
    const nfo = MATRIX_VIDEO().replace('.mkv', '.nfo')

    await runUndo(target, logPath, (event) => {
      if (event.type === 'row' && event.index === 0) writeFileSync(nfo, '<movie/>')
    })

    expect(target.planDetail('library', MATRIX_VIDEO()).nfos[0]).toMatchObject({ destination: nfo, status: 'Conflict' })
  })

  test('the old image of a planned overwrite is served', async () => {
    const target = await librarySession({ config: { downloadArtwork: true } })
    await target.scanLibrary('movies')
    const poster = join(dirname(MATRIX_VIDEO()), 'poster.jpg')
    await writeFile(poster, 'old image')
    expect(() => target.imageFile(poster)).toThrow(expect.objectContaining({ code: 'unknown-source' }))

    await target.buildLibraryPlan({ tab: 'movies', videos: [MATRIX_VIDEO()], overwrite: 'all', refresh: false, outputs: ALL_OUTPUTS }, nothing)

    expect(target.imageFile(poster)).toEqual({ path: poster, contentType: 'image/jpeg' })
    expect(target.planDetail('library', MATRIX_VIDEO()).artwork.find((image) => image.destination === poster)?.previousPath).toBe(poster)
    expect(() => target.imageFile(join(dirname(MATRIX_VIDEO()), 'other.jpg'))).toThrow(expect.objectContaining({ code: 'unknown-source' }))
  })

  test('library plan rejects a video not in the last scan', async () => {
    const target = await librarySession()
    await target.buildInboxPlan(NO_REFRESH, nothing)

    await expect(target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), nothing)).rejects.toMatchObject({ code: 'unknown-source' })
    await target.scanLibrary('movies')
    const stranger = join(dir, 'Movies', 'Other (2001)', 'Other (2001).mkv')
    await expect(target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO(), stranger]), nothing)).rejects.toThrow(stranger)
    await expect(target.buildLibraryPlan(libraryPlan([]), nothing)).rejects.toMatchObject({ code: 'unknown-source' })

    expect(() => target.planItems('library')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    expect(await exists(join(dir, 'logs'))).toBe(false)
    await target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO().toUpperCase()]), nothing)
    expect(target.planItems('library').items.some((item) => item.key === MATRIX_VIDEO())).toBe(true)
  })

  test('library plan takes the show tmdb id from tvshow.nfo, not the episode nfo', async () => {
    const show = join(dir, 'TV Shows', 'Game of Thrones (2011)')
    const episode = join(show, 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv')
    await mkdir(dirname(episode), { recursive: true })
    await writeFile(episode, '')
    await writeFile(join(show, 'tvshow.nfo'), '<tvshow><title>Game of Thrones</title><uniqueid type="tmdb" default="true">1399</uniqueid></tvshow>')
    await writeFile(episode.replace('.mkv', '.nfo'), '<episodedetails><title>Winter Is Coming</title><uniqueid type="tmdb">63056</uniqueid></episodedetails>')
    const requested: number[] = []
    let searched = false
    const target = await librarySession({
      client: fakeTmdbClient({
        searchTv: async () => {
          searched = true
          return []
        },
        getTvDetails: async (id) => {
          requested.push(id)
          return TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
        },
        getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
      }),
    })
    await target.scanLibrary('shows')

    await target.buildLibraryPlan(libraryPlan([episode]), nothing)

    expect(requested).toEqual([1399])
    expect(searched).toBe(false)
  })

  test('a run of two videos sharing a show folder names the item of every step, also to a late joiner', async () => {
    const show = join(dir, 'TV Shows', 'Game of Thrones (2011)')
    const episodes = [1, 2].map((number) => join(show, 'Season 01', `Game of Thrones (2011) - S01E0${number}.mkv`))
    await mkdir(join(show, 'Season 01'), { recursive: true })
    for (const episode of episodes) await writeFile(episode, '')
    await writeFile(join(show, 'tvshow.nfo'), '<tvshow><uniqueid type="tmdb" default="true">1399</uniqueid></tvshow>')
    const target = await librarySession({
      config: { downloadArtwork: true },
      client: fakeTmdbClient({
        getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
        getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
      }),
    })
    await target.scanLibrary('shows')
    await target.buildLibraryPlan({ tab: 'shows', videos: episodes, overwrite: 'all', refresh: false, outputs: ALL_OUTPUTS }, nothing)
    const { items } = target.planItems('library')
    const excluded = [episodes[1]!]
    const run = collector<ApplyEvent>()
    const late = collector<RunEvent>()
    let following: Promise<void> | null = null

    await runPlan(target, 'library', excluded, (event) => {
      run.emit(event)
      if (event.type === 'step') following ??= target.followRun(activeId(target), late.emit)
    })
    await following

    expect(run.events[0]).toMatchObject({ type: 'started', items, excludedKeys: excluded })
    expect(late.events[0]).toEqual(run.events[0]!)
    const steps = run.events.flatMap((event) => (event.type === 'step' || event.type === 'row' ? [event] : []))
    for (const { itemKey, row } of steps) {
      expect(items.map((item) => item.key)).toContain(itemKey)
      if (episodes.includes(row.source)) expect(itemKey).toBe(row.source)
    }
    expect(steps.some(({ row }) => row.source === show)).toBe(true)
  })

  test('leaving out one episode skips none of the pictures of the others or of the season', async () => {
    const season = join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01')
    const episodes = [1, 2, 3].map((number) => join(season, `Game of Thrones (2011) - S01E0${number}.mkv`))
    await mkdir(season, { recursive: true })
    for (const episode of episodes) await writeFile(episode, '')
    await writeFile(join(season, '..', 'tvshow.nfo'), '<tvshow><uniqueid type="tmdb" default="true">1399</uniqueid></tvshow>')
    const tmdbSeason = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))
    const target = await librarySession({
      config: { downloadArtwork: true },
      client: fakeTmdbClient({
        getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
        getSeason: async () => ({ ...tmdbSeason, episodes: tmdbSeason.episodes.map((episode) => ({ ...episode, still_path: '/still.jpg' })) }),
      }),
    })
    await target.scanLibrary('shows')
    await target.buildLibraryPlan({ tab: 'shows', videos: episodes, overwrite: 'all', refresh: false, outputs: ALL_OUTPUTS }, nothing)
    const run = collector<ApplyEvent>()

    await runPlan(target, 'library', [episodes[0]!], run.emit)

    const rows = applyRowsOf(run.events).map((event) => event.row)
    const images = rows.filter((row) => row.action === 'SaveArtwork')
    const skipped = images.filter((row) => row.status === 'Skipped').map((row) => basename(row.destination))
    expect(skipped).toEqual(['Game of Thrones (2011) - S01E01.jpg'])
    expect(images.map((row) => basename(row.destination))).toEqual(
      expect.arrayContaining(['Season01.jpg', 'Game of Thrones (2011) - S01E02.jpg', 'Game of Thrones (2011) - S01E03.jpg']),
    )
    expect(rows.filter((row) => row.status === 'Skipped' && /E0[23]/.test(row.destination) && row.action !== 'WriteTags')).toEqual([])
  })

  describe('regenerating part of a show', () => {
    const show = () => join(dir, 'TV Shows', 'Game of Thrones (2011)')
    const episode = (number: number) => join(show(), 'Season 01', `Game of Thrones (2011) - S01E0${number}.mkv`)

    async function showSession(): Promise<GuiSession> {
      await mkdir(dirname(episode(1)), { recursive: true })
      for (const number of [1, 2]) await writeFile(episode(number), '')
      await writeFile(join(show(), 'tvshow.nfo'), '<tvshow><uniqueid type="tmdb" default="true">1399</uniqueid></tvshow>')
      await writeFile(join(show(), 'poster.jpg'), 'old poster')
      const target = await librarySession({
        config: { downloadArtwork: true },
        client: fakeTmdbClient({
          getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
          getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
        }),
      })
      await target.scanLibrary('shows')
      return target
    }

    const regenerate = (target: GuiSession, videos: string[]) =>
      target.buildLibraryPlan({ tab: 'shows', videos, overwrite: 'all', refresh: false, outputs: ALL_OUTPUTS }, nothing)

    const showWideRows = (target: GuiSession) => {
      const detail = target.planDetail('library', episode(1))
      return {
        nfo: detail.nfos.find((nfo) => nfo.destination === join(show(), 'tvshow.nfo')),
        poster: detail.artwork.find((image) => image.destination === join(show(), 'poster.jpg')),
      }
    }

    test('one episode leaves the show nfo and poster alone', async () => {
      const target = await showSession()
      await regenerate(target, [episode(1)])
      const { nfo, poster } = showWideRows(target)
      expect(nfo).toMatchObject({ status: 'Skipped' })
      expect(poster).toMatchObject({ status: 'Skipped' })
    })

    test('every episode of the show replaces the show nfo and poster', async () => {
      const target = await showSession()
      await regenerate(target, [episode(1), episode(2)])
      const { nfo, poster } = showWideRows(target)
      expect(nfo).toMatchObject({ status: 'Planned', previous: expect.stringContaining('tvshow') })
      expect(poster).toMatchObject({ status: 'Planned', previousPath: join(show(), 'poster.jpg') })
    })
  })

  test('library plan is rejected with tag-not-configured when no metadata output is enabled', async () => {
    const target = await librarySession({ config: { writeNfo: false } })
    await target.scanLibrary('movies')

    const rejection = target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), nothing)

    await expect(rejection).rejects.toBeInstanceOf(SessionError)
    await expect(rejection).rejects.toMatchObject({ code: 'tag-not-configured' })
  })

  test('a client that joined a library plan without metadata output gets the error once, the one that started it from the rejection', async () => {
    const target = await librarySession({ config: { writeNfo: false } })
    await target.scanLibrary('movies')
    const started = collector<PlanEvent>()
    const joined = collector<RunEvent>()

    const rejection = target.buildLibraryPlan(libraryPlan([MATRIX_VIDEO()]), started.emit)
    const following = target.followRun(activeId(target), joined.emit)

    await expect(rejection).rejects.toMatchObject({ code: 'tag-not-configured' })
    await following
    expect(joined.events).toMatchObject([{ type: 'started' }, { type: 'error', code: 'tag-not-configured' }])
    expect(started.events).toMatchObject([{ type: 'started' }])
  })

  describe('choosing the outputs of a library plan', () => {
    const everythingOn = { writeNfo: true, downloadArtwork: true, writeFileTags: true }

    test('regenerate with only nfo plans no artwork or tag rows', async () => {
      const target = await librarySession({ config: everythingOn })
      await target.scanLibrary('movies')

      await target.buildLibraryPlan({ ...libraryPlan([MATRIX_VIDEO()]), overwrite: 'all', outputs: { nfo: true, artwork: false, tags: false } }, nothing)
      const only = target.planDetail('library', MATRIX_VIDEO())
      await target.buildLibraryPlan({ ...libraryPlan([MATRIX_VIDEO()]), overwrite: 'all' }, nothing)
      const all = target.planDetail('library', MATRIX_VIDEO())

      expect(only.nfos).toHaveLength(1)
      expect(only.artwork).toEqual([])
      expect(only.tags).toBeNull()
      expect(all.artwork.length).toBeGreaterThan(0)
      expect(all.tags).not.toBeNull()
    })

    test('all chosen outputs off in the settings is tag-not-configured', async () => {
      const target = await librarySession({ config: { ...everythingOn, writeNfo: false } })
      await target.scanLibrary('movies')

      const rejection = target.buildLibraryPlan({ ...libraryPlan([MATRIX_VIDEO()]), outputs: { nfo: true, artwork: false, tags: false } }, nothing)

      await expect(rejection).rejects.toMatchObject({ code: 'tag-not-configured' })
    })
  })

  test('saveConfig closes both plans', async () => {
    const target = await sessionWithBothPlans()

    await target.saveConfig(draft({ writeNfo: true, minimumVideoSizeMB: 7 }))

    expect(() => target.planItems('inbox')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    expect(() => target.planItems('library')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    const names = await logFiles()
    expect(names.some((name) => name.endsWith('-apply.csv'))).toBe(true)
    expect(names.some((name) => name.endsWith('-tag.csv'))).toBe(true)
  })

  describe('while a plan is being built', () => {
    async function gatedSession(cache?: TmdbCache) {
      const entered = Promise.withResolvers<void>()
      const gate = Promise.withResolvers<void>()
      const target = await librarySession({
        cache,
        client: matrixClient({
          searchMovie: async () => {
            entered.resolve()
            await gate.promise
            return []
          },
        }),
      })
      const building = target.buildInboxPlan(NO_REFRESH, nothing)
      await entered.promise
      return { target, building, release: () => gate.resolve() }
    }

    test('library scan answers while a plan is running', async () => {
      const { target, building, release } = await gatedSession()

      const scan = await target.scanLibrary('movies')
      release()
      await building

      expect(scan).toMatchObject({ kind: 'ok', nodes: [{ name: 'The Matrix', year: 1999 }] })
    })

    test('clearing the tmdb cache is refused during a run', async () => {
      const cache = fakeTmdbCache()
      cache.set('kept', 1)
      const { target, building, release } = await gatedSession(cache)

      await expect(target.clearTmdbCache()).rejects.toMatchObject({ code: 'busy' })
      expect(cache.get('kept')).toBe(1)
      release()
      await building
      await target.clearTmdbCache()

      expect(cache.get('kept')).toBeUndefined()
    })
  })

  test('clearing the tmdb cache empties the cache file of the config', async () => {
    await saveConfigDraft(configPath(), draft())
    const path = join(dir, 'tmdb-cache.sqlite')
    const cache = openTmdbCache(path)
    cache.set('kept', 1)
    cache.close()

    await new GuiSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog }).clearTmdbCache()

    const reopened = openTmdbCache(path)
    expect(reopened.get('kept')).toBeUndefined()
    reopened.close()
  })

  test('clearing a corrupt tmdb cache deletes it so the next open works', async () => {
    await saveConfigDraft(configPath(), draft())
    const path = join(dir, 'tmdb-cache.sqlite')
    await writeFile(path, Buffer.alloc(4096, 0xab))

    await new GuiSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog }).clearTmdbCache()

    const reopened = openTmdbCache(path)
    reopened.set('k', 1)
    expect(reopened.get('k')).toBe(1)
    reopened.close()
  })

  test('clearing a tmdb cache that cannot be deleted reports the path', async () => {
    await saveConfigDraft(configPath(), draft())
    const path = join(dir, 'tmdb-cache.sqlite')
    // a folder in place of the cache file can neither be opened nor deleted as a file
    await mkdir(path)

    const clearing = new GuiSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog }).clearTmdbCache()

    await expect(clearing).rejects.toMatchObject({
      code: 'internal',
      message: expect.stringMatching(/^TMDb cache sa nedá vymazať: .*tmdb-cache\.sqlite \(.+\)\. Zavri programy, ktoré ju používajú\.$/),
    })
  })

  test('scanLibrary needs a config file and reports an unset unmatched folder as an error result', async () => {
    await expect(newSession().scanLibrary('movies')).rejects.toMatchObject({ code: 'config-missing' })
    const target = await session({ unmatchedPath: '' })
    expect(await target.scanLibrary('unmatched')).toEqual({ kind: 'error', reason: 'Priečinok Unmatched nie je nastavený.' })
  })
})

describe('applyAudio', () => {
  const MOVIE = () => join(dir, 'Movies', 'Heat (1995)', 'Heat (1995).mkv')
  const MP4 = () => join(dir, 'Movies', 'Alien (1979)', 'Alien (1979).mp4')
  const EPISODE = () => join(dir, 'TV Shows', 'Show (2020)', 'Season 01', 'Show (2020) - S01E02 - Pilot.mkv')
  const removal = (video: string) => fakeAudioEdit(video, { mainId: null, removedIds: [2] })
  const nothing = () => undefined

  async function audioSession() {
    const edits: AudioEdit[] = []
    for (const video of [MOVIE(), MP4(), EPISODE()]) {
      await mkdir(dirname(video), { recursive: true })
      await writeFile(video, '')
    }
    const target = await session({}, {
      editAudio: async (edit, onActivity) => {
        edits.push(edit)
        onActivity({ kind: 'checking' })
        return { status: 'Written', reason: '', backupPath: null }
      },
    })
    await target.scanLibrary('movies')
    await target.scanLibrary('shows')
    return { target, edits }
  }

  test('runs the edit of a scanned episode, logs the removed track and keeps an open plan', async () => {
    const { target, edits } = await audioSession()
    await target.buildInboxPlan({ refresh: false }, nothing)
    const apply = collector<ApplyEvent>()
    const places = new Set<string>()

    await runAudio(target, { tab: 'shows', edits: [removal(EPISODE().toUpperCase())] }, (event) => {
      apply.emit(event)
      if (event.type === 'row') places.add(JSON.stringify(target.status().activeRun))
    })

    expect(edits).toEqual([removal(EPISODE())])
    expect([...places].map((place) => JSON.parse(place))).toMatchObject([{ kind: 'applying', slot: 'audio', tab: 'shows' }])
    expect(apply.events[0]).toMatchObject({
      type: 'started',
      items: [{ key: EPISODE(), episode: { show: 'Show (2020)', season: 1, episode: 2, episodeEnd: null }, steps: [{ action: 'EditAudio', count: 1 }] }],
    })
    expect(apply.events).toContainEqual({ type: 'activity', activity: { kind: 'checking' } })
    const done = apply.events.at(-1)
    if (done?.type !== 'done') throw new Error('expected a done event')
    expect(await readRunLog(done.logPath)).toMatchObject([
      { mode: 'Audio', action: 'None' },
      { mode: 'Audio', action: 'EditAudio', status: 'Written', reason: 'Zmazať: Nemčina, DTS 5.1.' },
    ])
    expect(target.planItems('inbox').items).toHaveLength(MOVIES.length)
    expect(await target.processDetail(done.logPath)).toEqual({ written: { EditAudio: 1 }, problems: [] })
    await expect(target.previewUndo(done.logPath)).rejects.toMatchObject({ code: 'unknown-log' })
  })

  test.each<[string, () => AudioApplyRequest, string]>([
    ['no video', () => ({ tab: 'movies', edits: [] }), 'bad-request'],
    ['a video of the other tab', () => ({ tab: 'movies', edits: [removal(EPISODE())] }), 'unknown-source'],
    ['a video outside the scan next to a good one', () => ({ tab: 'movies', edits: [removal(MOVIE()), removal(join(dir, 'x.mkv'))] }), 'unknown-source'],
    ['an MP4', () => ({ tab: 'movies', edits: [removal(MP4())] }), 'bad-request'],
    ['one video twice', () => ({ tab: 'movies', edits: [removal(MOVIE()), removal(MOVIE().toUpperCase())] }), 'bad-request'],
    ['a removal of the main track', () => ({ tab: 'movies', edits: [{ ...removal(MOVIE()), removedIds: [1] }] }), 'bad-request'],
  ])('refuses %s and starts nothing', async (_case, request, code) => {
    const { target, edits } = await audioSession()
    const apply = collector<ApplyEvent>()

    await expect(runAudio(target, request(), apply.emit)).rejects.toMatchObject({ code })

    expect(apply.events).toEqual([])
    expect(edits).toEqual([])
  })
})

describe('library video reads', () => {
  const show = () => join(dir, 'TV Shows', 'Show (2020)')
  const movie = () => join(dir, 'Movies', 'Heat (1995)', 'Heat (1995).mkv')
  const movieNfo = () => movie().replace('.mkv', '.nfo')
  const thumb = () => join(show(), 'Season 01', 'Show (2020) - S01E01 - Pilot.jpg')
  const seasonPoster = () => join(show(), 'Season 01', 'Season01.jpg')

  /** A reader whose tag reads end only when they are aborted. */
  const hangingReader = (): VideoReader => ({
    tags: (_tools, _videoPath, _isEpisode, signal) =>
      new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    cover: async () => null,
    close: async () => undefined,
  })

  async function scanned(videoReader: VideoReader = hangingReader()): Promise<GuiSession> {
    await mkdir(dirname(movie()), { recursive: true })
    await mkdir(dirname(thumb()), { recursive: true })
    await writeFile(movie(), '')
    await writeFile(movieNfo(), '\uFEFF<movie><title>Heat</title></movie>')
    await writeFile(thumb().replace('.jpg', '.mkv'), '')
    await writeFile(thumb(), 'thumb')
    await writeFile(seasonPoster(), 'poster')
    await saveConfigDraft(configPath(), draft())
    const target = new GuiSession({
      configPath: configPath(),
      planOptions: { client: fakeTmdbClient(), cache: fakeTmdbCache() },
      createWriter: () => fakeMetadataWriter(),
      crashLog,
      videoReader,
    })
    await target.scanLibrary('movies')
    await target.scanLibrary('shows')
    return target
  }

  test('serves episode thumbnails and Plex season posters', async () => {
    const target = await scanned()

    expect(target.imageFile(thumb()).path).toBe(thumb())
    expect(target.imageFile(seasonPoster()).path).toBe(seasonPoster())
  })

  test('refuses tags, cover and nfo of paths outside the last scan', async () => {
    const target = await scanned()
    const stranger = join(dir, 'inbox', MOVIES[0] ?? '')

    await expect(target.videoTags(stranger)).rejects.toMatchObject({ code: 'unknown-source' })
    await expect(target.videoCover(stranger)).rejects.toMatchObject({ code: 'unknown-source' })
    await expect(target.nfoText(configPath())).rejects.toMatchObject({ code: 'unknown-source' })
    expect(await target.nfoText(movieNfo())).toBe('<movie><title>Heat</title></movie>')
  })

  test('a run stops a hanging read before it writes and then refuses only the videos it works on', async () => {
    const isOther = (path: string) => path === thumb().replace('.jpg', '.mkv')
    const target = await scanned({
      ...hangingReader(),
      tags: async (tools, path, isEpisode, signal) => (isOther(path) ? { kind: 'unsupported' } : hangingReader().tags(tools, path, isEpisode, signal)),
    })
    const hanging = target.videoTags(movie()).catch((error: unknown) => error)
    // lets the read get past the config load
    await setTimeout(50)

    const { id } = await target.applyAudio({ tab: 'movies', edits: [fakeAudioEdit(movie())] })
    target.pauseRun(id)

    await expect(target.videoTags(movie().toUpperCase())).rejects.toMatchObject({ code: 'busy' })
    expect(await target.videoTags(thumb().replace('.jpg', '.mkv'))).toEqual({ kind: 'unsupported' })
    expect(await hanging).toMatchObject({ code: 'busy' })
    target.resumeRun(id)
    await target.whenIdle()
  })

  /** A reader whose tag reads never end, like a helper program Windows cannot end. */
  const stuckReader = (): VideoReader => ({
    ...hangingReader(),
    tags: () => new Promise(() => undefined),
    close: () => new Promise(() => undefined),
  })

  test('a run fails before it writes when a read cannot be stopped, and quitting still ends', async () => {
    const target = await scanned(stuckReader())
    await target.buildInboxPlan({ refresh: false }, () => undefined)
    void target.videoTags(movie())
    await setTimeout(50)
    const before = await readdir(join(dir, 'inbox'))
    const events: ApplyEvent[] = []

    jest.useFakeTimers()
    try {
      const running = runPlan(target, 'inbox', [], (event) => events.push(event))
      jest.advanceTimersByTime(10_000)
      await running
      const quitting = target.requestQuit()
      jest.advanceTimersByTime(10_000)
      await quitting
    } finally {
      jest.useRealTimers()
    }

    expect(events.at(-1)).toEqual({ type: 'error', code: 'internal', message: 'Video sa ešte číta a čítanie sa nedá zastaviť. Beh sa nezačal. Ukonči program a spusti ho znova.' })
    expect(await readdir(join(dir, 'inbox'))).toEqual(before)
    expect(target.status().activeRun).toBeNull()
  })

  test('quitting ends a hanging read', async () => {
    const target = await scanned()
    const hanging = target.videoTags(movie()).catch((error: unknown) => error)
    await setTimeout(50)

    await target.requestQuit()

    expect(await hanging).toMatchObject({ code: 'busy' })
  })
})

describe('queue', () => {
  const [SOLARIS, RAN] = ['Solaris (1972)', 'Ran (1985)'] as const
  const library = (name: string) => join(dir, 'Movies', name, `${name}.mkv`)
  const review = () => join(dir, 'Review', 'pulp_cz_final.mkv')
  const matrix = () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
  const nothing = () => undefined

  const audio = (name: string): AudioApplyRequest => ({ tab: 'movies', edits: [fakeAudioEdit(library(name))] })

  /** Two library movies whose audio can change, three inbox movies and one unrecognized video; `edited` names the changed videos. */
  async function queueSession(options: { client?: Partial<TmdbClient>; config?: Partial<ConfigDraft>; writer?: Partial<MetadataWriter>; beforeWriter?: () => void } = {}) {
    for (const path of [library(SOLARIS), library(RAN), review()]) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, '')
    }
    await saveConfigDraft(configPath(), draft({ unmatchedPath: join(dir, 'Review'), ...options.config }))
    const edited: string[] = []
    const target = new GuiSession({
      configPath: configPath(),
      planOptions: {
        client: fakeTmdbClient({ getMovieDetails: async () => matrix(), ...options.client }),
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
      },
      createWriter: () => {
        options.beforeWriter?.()
        return fakeMetadataWriter({
          editAudio: async ({ video }) => {
            edited.push(basename(video, '.mkv'))
            return { status: 'Written', reason: '', backupPath: null }
          },
          ...options.writer,
        })
      },
      crashLog,
    })
    await target.scanLibrary('movies')
    await target.scanLibrary('unmatched')
    return { target, edited }
  }

  /** Starts an audio run and pauses it before its first step. */
  async function pausedAudio(target: GuiSession, name: string = SOLARIS): Promise<string> {
    const { id } = await target.applyAudio(audio(name))
    target.pauseRun(id)
    return id
  }

  async function previewMatrix(target: GuiSession): Promise<string> {
    const preview = await target.previewAssign({ video: review(), media: { kind: 'movie', tmdbId: 603 } })
    if (preview.kind !== 'ready') throw new Error(`expected a ready preview, got ${preview.kind}`)
    return preview.previewId
  }

  const waitingStates = (target: GuiSession) => target.status().waiting.map(({ id, state }) => [id, state.kind])

  test.each<[string, (target: GuiSession, id: string) => void]>([
    ['finished', (target, id) => target.resumeRun(id)],
    ['stopped', (target, id) => target.cancelRun(id)],
    [
      'failed',
      (target, id) => {
        crashLog.runStep = () => {
          crashLog.runStep = nothing
          throw new Error('disk on fire')
        }
        target.resumeRun(id)
      },
    ],
  ])('the next run waits for a paused one and starts by itself once that one is %s', async (_case, end) => {
    const logged = spyOn(console, 'error').mockImplementation(nothing)
    const { target, edited } = await queueSession()
    await target.buildInboxPlan({ refresh: false }, nothing)
    const first = target.apply({ slot: 'inbox', planId: target.planItems('inbox').planId, excludedKeys: [] })
    target.pauseRun(first.id)
    const second = await target.applyAudio(audio(RAN))
    await setTimeout(30)
    expect(waitingStates(target)).toEqual([[second.id, 'waiting']])
    expect(edited).toEqual([])

    end(target, first.id)
    await target.whenIdle()

    expect(edited).toEqual([RAN])
    expect(target.status().waiting).toEqual([])
    logged.mockRestore()
  })

  test('the controls of an ended run leave the next one alone, and its events can still be followed', async () => {
    const { target } = await queueSession()
    const first = await target.applyAudio(audio(SOLARIS))
    await target.whenIdle()
    const second = await pausedAudio(target, RAN)

    for (const control of [() => target.pauseRun(first.id), () => target.resumeRun(first.id), () => target.cancelRun(first.id)]) {
      expect(control).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    }
    expect(target.isBusy()).toBe(false)
    const ended = collector<RunEvent>()
    await target.followRun(first.id, ended.emit)
    expect([ended.events.at(0)?.type, ended.events.at(-1)?.type]).toEqual(['started', 'done'])
    expect(() => target.followRun('unknown', nothing)).toThrow(expect.objectContaining({ code: 'wrong-state' }))

    target.resumeRun(second)
    const next = collector<RunEvent>()
    await target.followRun(second, next.emit)
    expect(next.events.at(-1)).toMatchObject({ type: 'done', cancelled: false })
  })

  test('two runs within one second keep a log each', async () => {
    const { target } = await queueSession()
    await target.applyAudio(audio(SOLARIS))
    await target.applyAudio(audio(RAN))
    await target.whenIdle()

    const sources = await Promise.all((await target.processes()).map(async ({ logPath }) => (await readRunLog(logPath)).map((row) => row.source)))
    expect(sources.map(([source]) => source).sort()).toEqual([library(RAN), library(SOLARIS)])
  })

  test.each<[string, (target: GuiSession) => Promise<{ start: () => StartedRun | Promise<StartedRun>; change: () => Promise<void> }>, string]>([
    [
      'an inbox plan whose videos are gone',
      async (target) => {
        await target.buildInboxPlan({ refresh: false }, nothing)
        const { planId } = target.planItems('inbox')
        return {
          start: () => target.apply({ slot: 'inbox', planId, excludedKeys: [join(dir, 'inbox', MOVIES[0]!)] }),
          change: async () => {
            for (const name of MOVIES.slice(1)) await rm(join(dir, 'inbox', name))
          },
        }
      },
      'Súbory sa medzitým zmenili a z výberu už niet čo spracovať.',
    ],
    [
      'an assigned video whose target got taken',
      async (target) => ({
        start: async () => target.applyAssign(await previewMatrix(target)),
        change: async () => {
          await mkdir(dirname(library('The Matrix (1999)')), { recursive: true })
          await writeFile(library('The Matrix (1999)'), 'older')
        },
      }),
      'Priradenie by teraz dopadlo inak než v náhľade, pozri si ho znova.',
    ],
    [
      'an undo whose step was finished meanwhile',
      async (target) => {
        const logPath = await applyDoneLog(target)
        await target.previewUndo(logPath)
        const alien = join(dir, 'Movies', 'Alien (1979)', 'Alien (1979).mkv')
        return { start: () => target.applyUndo(logPath), change: async () => appendFileSync(logPath.replace('.csv', '.undone'), `move:${alien}\n`) }
      },
      'Vrátenie by teraz dopadlo inak než v náhľade, pozri si ho znova.',
    ],
  ])('does not run %s, says why and goes on with the next run', async (_case, prepare, reason) => {
    const warned = spyOn(console, 'warn').mockImplementation(nothing)
    const { target, edited } = await queueSession()
    const { start, change } = await prepare(target)
    const held = await pausedAudio(target)
    const stale = await start()
    await target.applyAudio(audio(RAN))
    await change()
    const videos = async () => (await readdir(dir, { recursive: true })).filter((name) => name.endsWith('.mkv')).sort()
    const before = await videos()

    target.resumeRun(held)
    await target.whenIdle()

    expect(target.status().waiting).toMatchObject([{ id: stale.id, state: { kind: 'failed', reason } }])
    expect(edited).toEqual([SOLARIS, RAN])
    expect(await videos()).toEqual(before)
    target.removeWaiting(stale.id)
    expect(target.status().waiting).toEqual([])
    warned.mockRestore()
  })

  test('a run that breaks before its start does not block the next one', async () => {
    const warned = spyOn(console, 'warn').mockImplementation(nothing)
    let isBroken = true
    const { target, edited } = await queueSession({
      beforeWriter: () => {
        if (isBroken) throw new Error('chýba program')
      },
    })
    const broken = await target.applyAudio(audio(SOLARIS))
    isBroken = false
    await target.applyAudio(audio(RAN))
    await target.whenIdle()

    expect(target.status().waiting).toMatchObject([{ id: broken.id, state: { kind: 'failed', reason: 'chýba program' } }])
    expect(warned.mock.calls[0]?.[1]).toEqual({ id: broken.id, work: `Zmeniť zvukové stopy, ${library(SOLARIS)}` })
    expect(edited).toEqual([RAN])
    warned.mockRestore()
  })

  test('a run taken out of the queue never begins', async () => {
    const { target, edited } = await queueSession()
    const held = await pausedAudio(target)
    const { id } = await target.applyAudio(audio(RAN))

    target.removeWaiting(id)
    target.resumeRun(held)
    await target.whenIdle()

    expect(edited).toEqual([SOLARIS])
    expect(() => target.followRun(id, nothing)).toThrow(expect.objectContaining({ code: 'removed' }))
    expect(() => target.removeWaiting(id)).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  /** An assigned video whose check before its start waits for `answer`. */
  async function checkedAssign() {
    const checking = Promise.withResolvers<void>()
    const answered = Promise.withResolvers<void>()
    let asked = 0
    const { target, edited } = await queueSession({
      client: {
        getMovieDetails: async () => {
          asked += 1
          if (asked === 2) {
            checking.resolve()
            await answered.promise
          }
          return matrix()
        },
      },
    })
    const held = await pausedAudio(target)
    const { id } = target.applyAssign(await previewMatrix(target))
    target.resumeRun(held)
    await checking.promise
    return { target, edited, id, answer: () => answered.resolve() }
  }

  test('a run taken out while it is being checked never begins and the next one does', async () => {
    const { target, edited, id, answer } = await checkedAssign()
    await target.applyAudio(audio(RAN))
    expect(waitingStates(target)[0]).toEqual([id, 'starting'])
    expect(target.isBusy()).toBe(true)

    target.removeWaiting(id)
    await target.whenIdle()
    answer()
    await setTimeout(30)

    expect(edited).toEqual([SOLARIS, RAN])
    expect(await exists(review())).toBe(true)
  })

  test('quitting while a run is being checked leaves its video in place', async () => {
    const { target, id, answer } = await checkedAssign()

    await target.requestQuit()
    answer()
    await setTimeout(30)

    expect(await exists(review())).toBe(true)
    expect(target.status()).toMatchObject({ activeRun: null, waiting: [], quitting: true })
    expect(() => target.followRun(id, nothing)).toThrow(expect.objectContaining({ code: 'removed' }))
  })

  test('two waiting runs start one by one, the older first', async () => {
    const { target, edited } = await queueSession()
    await target.buildInboxPlan({ refresh: false }, nothing)
    const held = target.apply({ slot: 'inbox', planId: target.planItems('inbox').planId, excludedKeys: [] })
    target.pauseRun(held.id)
    await target.applyAudio(audio(SOLARIS))
    await target.applyAudio(audio(RAN))

    target.resumeRun(held.id)
    await target.whenIdle()

    expect(edited).toEqual([SOLARIS, RAN])
  })

  test('a waiting plan that is partly out of date runs the rest and skips the videos that are gone', async () => {
    const { target } = await queueSession()
    await target.buildInboxPlan({ refresh: false }, nothing)
    const held = await pausedAudio(target)
    const waiting = target.apply({ slot: 'inbox', planId: target.planItems('inbox').planId, excludedKeys: [] })
    await rm(join(dir, 'inbox', MOVIES[1]!))

    target.resumeRun(held)
    const apply = collector<ApplyEvent>()
    await follow(target, waiting, asApply(apply.emit))

    expect(applyRowsOf(apply.events).map(({ row }) => [basename(row.source), row.status])).toEqual([
      [MOVIES[0]!, 'Moved'],
      [MOVIES[1]!, 'Conflict'],
      [MOVIES[2]!, 'Moved'],
    ])
  })

  test('a library plan waits for its turn and then writes', async () => {
    const { target } = await queueSession({ config: { writeNfo: true }, client: { searchMovie: async () => [{ id: 603, title: 'Ran', releaseYear: 1985 }] } })
    const outputs = { nfo: true, artwork: true, tags: true }
    await target.buildLibraryPlan({ tab: 'movies', videos: [library(RAN)], overwrite: 'all', refresh: false, outputs }, nothing)
    const { planId, place } = target.planItems('library')
    expect(place).toEqual({ slot: 'library', tab: 'movies', overwrite: 'all' })
    const held = await pausedAudio(target)
    const waiting = target.apply({ slot: 'library', planId, excludedKeys: [] })
    expect(target.status().waiting).toEqual([
      { id: waiting.id, state: { kind: 'waiting' }, what: { kind: 'library', tab: 'movies', overwrite: 'all', videos: 1, excludedKeys: [] } },
    ])

    target.resumeRun(held)
    const apply = collector<ApplyEvent>()
    await follow(target, waiting, asApply(apply.emit))

    expect(applyRowsOf(apply.events).filter(({ row }) => row.action === 'WriteNfo').map(({ row }) => row.status)).toEqual(['Written'])
    expect(apply.events.at(-1)).toMatchObject({ type: 'done', cancelled: false })
  })

  test('does not assign a video when TMDb says something else than in the preview, though it would move to the same place', async () => {
    const warned = spyOn(console, 'warn').mockImplementation(nothing)
    let overview = 'Prvý popis'
    const { target } = await queueSession({ config: { writeNfo: true }, client: { getMovieDetails: async () => ({ ...matrix(), overview }) } })
    const held = await pausedAudio(target)
    const { id } = target.applyAssign(await previewMatrix(target))
    overview = 'Druhý popis'

    target.resumeRun(held)
    await target.whenIdle()

    const reason = 'Priradenie by teraz dopadlo inak než v náhľade, pozri si ho znova.'
    expect(target.status().waiting).toMatchObject([{ id, state: { kind: 'failed', reason } }])
    expect(await exists(review())).toBe(true)
    warned.mockRestore()
  })

  test.each([
    ['episodes of a show', 'pulp_cz_final.mkv', (episode: number) => ({ kind: 'episode', tmdbId: 1399, season: 1, episode, query: 'thrones' }) as const],
    ['versions of a movie', 'pulp 2160p.mkv', () => ({ kind: 'movie', tmdbId: 603 }) as const],
  ])('two %s that is not in the library yet are assigned one after the other', async (_case, name, media) => {
    const { target } = await queueSession({
      config: { writeNfo: true, downloadArtwork: true },
      client: {
        getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
        getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
      },
      writer: {
        writeNfo: async (path, { content }) => {
          await mkdir(dirname(path), { recursive: true })
          await writeFile(path, content)
          return { status: 'Written', reason: '', backupPath: null }
        },
        saveArtwork: async (path) => {
          await writeFile(path, '')
          return { status: 'Written', reason: '', backupPath: null }
        },
      },
    })
    const [first, second] = [join(dir, 'Review', name), join(dir, 'Review', 'second 1080p.mkv')]
    await writeFile(first, '')
    await writeFile(second, '')
    await target.scanLibrary('unmatched')
    const assign = async (video: string, episode: number) => {
      const preview = await target.previewAssign({ video, media: media(episode) })
      if (preview.kind !== 'ready') throw new Error(`expected a ready preview, got ${preview.kind}`)
      target.applyAssign(preview.previewId)
    }
    const held = await pausedAudio(target)
    await assign(first, 1)
    await assign(second, 2)

    target.resumeRun(held)
    await target.whenIdle()

    expect(target.status().waiting).toEqual([])
    expect([await exists(first), await exists(second)]).toEqual([false, false])
  })

  test('a preview of an assigned video and the check of a waiting one do not disturb each other', async () => {
    const { target, answer } = await checkedAssign()
    const previewId = await previewMatrix(target)
    answer()
    while (target.status().waiting.length > 0) await setTimeout(0)
    await target.whenIdle()
    expect(await exists(library('The Matrix (1999)'))).toBe(true)

    // the run has moved the video, so what was previewed before it is over
    expect(() => target.applyAssign(previewId)).toThrow(expect.objectContaining({ code: 'wrong-state' }))
  })

  test('a run started while a plan is being closed begins after it', async () => {
    const { target } = await queueSession()
    const logPath = await applyDoneLog(target)
    await target.buildInboxPlan({ refresh: false }, nothing)
    await target.previewUndo(logPath)

    const closing = target.closePlan('inbox')
    const { id } = target.applyUndo(logPath)
    expect(waitingStates(target)).toEqual([[id, 'waiting']])

    expect(await closing).toBe('saved')
    await target.whenIdle()
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('settings are not saved while a run waits, and no run joins the queue while they are saved', async () => {
    const { target, edited } = await queueSession()
    const planning = target.buildInboxPlan({ refresh: false }, nothing)
    const planId = activeId(target)
    target.pauseRun(planId)
    await target.applyAudio(audio(RAN))
    await expect(target.saveConfig(draft())).rejects.toMatchObject({ code: 'busy' })
    target.resumeRun(planId)
    await planning
    await target.whenIdle()
    expect(edited).toEqual([RAN])

    const saving = target.saveConfig(draft())
    await expect(target.applyAudio(audio(SOLARIS))).rejects.toMatchObject({ code: 'busy' })
    expect(await saving).toEqual({ kind: 'saved' })
  })

  test('refuses to queue the same plan or the same undo twice', async () => {
    const { target } = await queueSession()
    const logPath = await applyDoneLog(target)
    await target.previewUndo(logPath)
    await writeFile(join(dir, 'inbox', MOVIES[0]!), '')
    await target.buildInboxPlan({ refresh: false }, nothing)
    const plan: ApplyRequest = { slot: 'inbox', planId: target.planItems('inbox').planId, excludedKeys: [] }
    const held = await pausedAudio(target)
    target.apply(plan)
    target.applyUndo(logPath)

    expect(() => target.apply(plan)).toThrow(expect.objectContaining({ code: 'busy' }))
    expect(() => target.applyUndo(logPath)).toThrow(expect.objectContaining({ code: 'busy' }))
    await expect(target.previewUndo(logPath)).rejects.toMatchObject({ code: 'busy' })
    target.resumeRun(held)
    await target.whenIdle()
  })

  test('an undo is previewed during another run and waits for its turn', async () => {
    const { target } = await queueSession()
    const logPath = await applyDoneLog(target)
    const held = await pausedAudio(target)

    await target.previewUndo(logPath)
    target.applyUndo(logPath)
    target.resumeRun(held)
    await target.whenIdle()

    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('quitting drops the waiting runs and records them', async () => {
    const { target, edited } = await queueSession()
    await pausedAudio(target)
    await target.applyAudio(audio(RAN))

    await target.requestQuit()

    expect(edited).toEqual([])
    expect(target.status().waiting).toEqual([])
    expect(crashLog.events.filter((event) => event.startsWith('INFO'))).toEqual([
      `INFO Čakajúca operácia sa nezačala, program sa ukončuje: Zmeniť zvukové stopy, ${library(RAN)}.`,
    ])
  })
})
