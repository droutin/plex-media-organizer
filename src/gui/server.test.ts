import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import { loadConfigDraft, saveConfigDraft } from '../core/configDraft.ts'
import { DEFAULT_CONFIG_DRAFT, type ConfigDraft } from '../core/configFields.ts'
import { loadJsonFixture } from '../core/metadata/fixtures/fixtures.ts'
import { fakeMetadataEnvironment, fakeMetadataWriter } from '../core/testing/metadataFakes.ts'
import { fakeTmdbCache, fakeTmdbClient } from '../core/testing/tmdbFakes.ts'
import type { VideoCover, VideoReader } from '../core/library/videoTags.ts'
import type { TmdbCache } from '../core/tmdbCache.ts'
import type { TmdbClient } from '../core/tmdbClient.ts'
import { TmdbMovieDetailsSchema } from '../core/tmdbSchemas.ts'
import {
  applyEventSchema,
  errorMessageSchema,
  libraryScanSchemas,
  nfoTextSchema,
  planEventSchema,
  processDetailSchema,
  processEntrySchema,
  planItemDetailSchema,
  planItemsSchema,
  presenceSchema,
  readEvents,
  startedRunSchema,
  statusSchema,
  undoEventSchema,
  undoPreviewSchema,
  videoTagsSchema,
  type ApplyEvent,
} from './protocol.ts'
import { createGuiFetchHandler, createPresenceSockets, startGuiServer } from './server.ts'
import { TabPresence } from './tabPresence.ts'
import { fakeCrashLog } from '../core/testing/crashLogFakes.ts'
import { GuiSession } from './session.ts'

type Handler = (request: Request) => Promise<Response>

const PORT = 4321
const TOKEN = 'a-secret-token'
const LONG_DELAYS = { closedDelayMs: 60_000, lostDelayMs: 60_000 }
const MOVIES = ['Alien.1979.mkv', 'Heat.1995.mkv', 'Inception.2010.mkv']

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-server-'))
  await mkdir(join(dir, 'inbox'), { recursive: true })
  for (const name of MOVIES) await writeFile(join(dir, 'inbox', name), '')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const configPath = () => join(dir, 'organizer.config.json')
const ALL_OUTPUTS = { nfo: true, artwork: true, tags: true }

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

function newSession(client: TmdbClient = fakeTmdbClient(), cache: TmdbCache = fakeTmdbCache(), videoReader?: VideoReader): GuiSession {
  return new GuiSession({
    videoReader,
    configPath: configPath(),
    planOptions: { client, cache },
    createWriter: () => fakeMetadataWriter(),
    crashLog: fakeCrashLog(),
  })
}

async function configuredSession(client?: TmdbClient): Promise<GuiSession> {
  await saveConfigDraft(configPath(), draft())
  return newSession(client)
}

interface CallOptions {
  method?: string
  body?: string
  host?: string
  token?: string | null
}

function call(
  handler: (request: Request) => Promise<Response>,
  path: string,
  { method = 'GET', body, host = `127.0.0.1:${PORT}`, token = TOKEN }: CallOptions = {},
): Promise<Response> {
  const headers = new Headers({ host })
  if (token !== null) headers.set('x-plexmo-token', token)
  return handler(new Request(`http://127.0.0.1:${PORT}${path}`, { method, headers, body }))
}

function handlerFor(session: GuiSession) {
  const tabs = new TabPresence({ ...LONG_DELAYS, isBusy: () => false, onAbandoned: () => undefined })
  tabs.stop()
  return createGuiFetchHandler(session, { token: TOKEN, port: PORT }, createPresenceSockets(tabs))
}
const post = (path: string, payload: unknown): CallOptions & { method: string } => ({
  method: 'POST',
  body: JSON.stringify(payload),
})

async function collect<T>(response: Response, schema: z.ZodType<T>): Promise<T[]> {
  if (response.body === null) throw new Error('response has no body')
  const events: T[] = []
  for await (const event of readEvents(response.body, schema)) events.push(event)
  return events
}

async function errorOf(response: Response) {
  return errorMessageSchema.parse(await response.json())
}

async function planThroughApi(handler: (request: Request) => Promise<Response>) {
  const response = await call(handler, '/api/plan', post('/api/plan', { refresh: false }))
  await collect(response, planEventSchema)
}

const eventsOf = (handler: Handler, id: string) => call(handler, `/api/run/events?run=${id}`)

/** Starts a run and answers the stream of its events. */
async function runThroughApi(handler: Handler, path: string, payload: unknown): Promise<Response> {
  const { id } = startedRunSchema.parse(await (await call(handler, path, post(path, payload))).json())
  return eventsOf(handler, id)
}

async function applyInbox(handler: Handler): Promise<Response> {
  const { planId } = planItemsSchema.parse(await (await call(handler, '/api/plan/inbox/items')).json())
  return runThroughApi(handler, '/api/apply', { slot: 'inbox', planId, excludedKeys: [] })
}

describe('guard', () => {
  test('rejects a request without the token', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/config', { token: null })
    expect(response.status).toBe(403)
  })

  test.each([
    ['a different token of the same length', 'x'.repeat(TOKEN.length)],
    ['a token of another length', 'short'],
  ])('rejects %s', async (_name, token) => {
    const response = await call(handlerFor(await configuredSession()), '/api/config', { token })
    expect(response.status).toBe(403)
  })

  test('rejects a foreign Host before reading the body or touching the session', async () => {
    const session = await configuredSession()
    const handler = handlerFor(session)
    await planThroughApi(handler)

    const response = await call(handler, '/api/apply', {
      ...post('/api/apply', { slot: 'inbox', planId: 'none', excludedKeys: [] }),
      host: `evil.example:${PORT}`,
    })

    expect(response.status).toBe(403)
    expect(() => session.planItems('inbox')).not.toThrow()
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('accepts the localhost Host', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/config', { host: `localhost:${PORT}` })
    expect(response.status).toBe(200)
  })

  test('answers 404 for a path outside /api', async () => {
    const response = await call(handlerFor(await configuredSession()), '/')
    expect(response.status).toBe(404)
  })
})

describe('status', () => {
  test('answers the errors log path and no unfinished run', async () => {
    const response = await call(handlerFor(newSession()), '/api/status')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ errorsLogPath: 'C:\\nowhere\\plexmo-errors.log', unfinishedRun: null, activeRun: null, waiting: [], quitting: false })
  })
})

describe('config', () => {
  test('reports a missing config file as not existing', async () => {
    const response = await call(handlerFor(newSession()), '/api/config')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ exists: false })
  })

  test('writes the draft it receives to disk', async () => {
    const saved = draft({ tmdbApiKey: 'from-the-browser' })
    const response = await call(handlerFor(newSession()), '/api/config', { method: 'PUT', body: JSON.stringify(saved) })

    expect(await response.json()).toEqual({ kind: 'saved' })
    expect(loadConfigDraft(configPath())).toEqual(saved)
  })

  test('rejects a body that is not JSON with bad-request', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', { method: 'POST', body: '{nope' })
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request' })
  })

  test('rejects a body that fails the schema with bad-request', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', post('/api/plan', { refresh: 'x' }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request' })
  })
})

describe('plan', () => {
  test('streams the id of the run, progress events, then the plan', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', post('/api/plan', { refresh: false }))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/x-ndjson')
    const events = await collect(response, planEventSchema)
    expect(events.slice(0, 2)).toMatchObject([{ type: 'started' }, { type: 'progress' }])
    expect(events.at(-1)?.type).toBe('plan')
  })

  test('answers busy while the first plan is still running', async () => {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const client = fakeTmdbClient({
      searchMovie: async () => {
        entered.resolve()
        await gate.promise
        return []
      },
    })
    const handler = handlerFor(await configuredSession(client))
    const first = call(handler, '/api/plan', post('/api/plan', { refresh: false }))
    await entered.promise

    const second = await call(handler, '/api/plan', post('/api/plan', { refresh: false }))
    gate.resolve()

    expect(second.status).toBe(409)
    expect(await errorOf(second)).toMatchObject({ code: 'busy' })
    expect((await collect(await first, planEventSchema)).at(-1)?.type).toBe('plan')
  })

  test('answers config-missing with a plain error, not a stream', async () => {
    const response = await call(handlerFor(newSession()), '/api/plan', post('/api/plan', { refresh: false }))

    expect(response.status).toBe(409)
    expect(response.headers.get('content-type')).not.toBe('application/x-ndjson')
    expect(await errorOf(response)).toMatchObject({ code: 'config-missing' })
  })

  test('close saves the reviewed plan of the slot', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)

    const response = await call(handler, '/api/plan/close', post('/api/plan/close', { slot: 'inbox' }))

    expect(await response.json()).toEqual({ result: 'saved' })
  })

  test('items answers the plan of a slot and wrong-state for an empty one', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)

    const items = planItemsSchema.parse(await (await call(handler, '/api/plan/inbox/items')).json())
    const empty = await call(handler, '/api/plan/library/items')

    expect(items.mode).toBe('Apply')
    expect(items.items).toHaveLength(MOVIES.length)
    expect(empty.status).toBe(409)
    expect(await errorOf(empty)).toMatchObject({ code: 'wrong-state' })
    expect((await call(handler, '/api/plan/nowhere/items')).status).toBe(400)
  })
})

describe('plan detail', () => {
  test('answers the detail of a planned source, parsed by the schema', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)
    const source = join(dir, 'inbox', MOVIES[0] ?? '')

    const response = await call(handler, '/api/plan/detail', post('/api/plan/detail', { slot: 'inbox', source }))

    expect(response.status).toBe(200)
    expect(planItemDetailSchema.parse(await response.json()).row.source).toBe(source)
  })

  test('rejects a request without the token', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan/detail', {
      ...post('/api/plan/detail', { slot: 'inbox', source: 'a.mkv' }),
      token: null,
    })
    expect(response.status).toBe(403)
  })

  test('answers wrong-state while no plan is under review', async () => {
    const response = await call(
      handlerFor(await configuredSession()),
      '/api/plan/detail',
      post('/api/plan/detail', { slot: 'inbox', source: 'a.mkv' }),
    )
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toMatchObject({ code: 'wrong-state' })
  })

  test('answers unknown-source for a source outside the plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)

    const response = await call(handler, '/api/plan/detail', post('/api/plan/detail', { slot: 'inbox', source: 'nowhere.mkv' }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-source' })
  })
})

describe('apply', () => {
  test('answers wrong-state while the slot holds no plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)

    const response = await call(handler, '/api/apply', post('/api/apply', { slot: 'library', planId: 'none', excludedKeys: [] }))

    expect(response.status).toBe(409)
    expect(await errorOf(response)).toMatchObject({ code: 'wrong-state' })
  })

  test('answers unknown-source for an excluded key outside the plan', async () => {
    const session = await configuredSession()
    const handler = handlerFor(session)
    await planThroughApi(handler)
    const { planId } = session.planItems('inbox')

    const response = await call(handler, '/api/apply', post('/api/apply', { slot: 'inbox', planId, excludedKeys: ['nowhere.mkv'] }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-source' })
  })

  test('streams one row event per file, then done', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)

    const events = await collect(await applyInbox(handler), applyEventSchema)

    expect(events.filter((event) => event.type === 'row')).toHaveLength(MOVIES.length)
    expect(events.at(-1)?.type).toBe('done')
  })

  test('keeps running and writes its log after the client cancels the stream', async () => {
    const session = await configuredSession()
    const handler = handlerFor(session)
    await planThroughApi(handler)
    const warned = spyOn(console, 'info').mockImplementation(() => undefined)

    const response = await applyInbox(handler)
    if (response.body === null) throw new Error('response has no body')
    const reader = response.body.getReader()
    await reader.read()
    await reader.cancel()
    await session.whenIdle()

    expect(() => session.planItems('inbox')).toThrow(expect.objectContaining({ code: 'wrong-state' }))
    expect((await readdir(join(dir, 'logs'))).some((name) => name.endsWith('-apply.csv'))).toBe(true)
    expect(warned).toHaveBeenCalled()
    warned.mockRestore()
  })
})

describe('following and steering a run', () => {
  const statusOf = async (handler: Handler) => statusSchema.parse(await (await call(handler, '/api/status')).json())
  const command = async (handler: Handler, run: string, name: 'pause' | 'resume' | 'cancel') =>
    (await call(handler, `/api/run/${name}`, post('', { run }))).status
  const rowsOf = (events: ApplyEvent[]) => events.flatMap((event) => (event.type === 'row' ? [event] : []))

  /** An apply of three movies with an NFO and images each, held inside the NFO step of the first one. */
  async function heldApply() {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const details = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
    await saveConfigDraft(configPath(), draft({ writeNfo: true, downloadArtwork: true }))
    const session = new GuiSession({
      configPath: configPath(),
      planOptions: {
        client: fakeTmdbClient({
          searchMovie: async (query, year) => [{ id: 603, title: query, releaseYear: year }],
          getMovieDetails: async () => details,
        }),
        cache: fakeTmdbCache(),
        metadataEnvironment: fakeMetadataEnvironment(),
      },
      createWriter: () =>
        fakeMetadataWriter({
          writeNfo: async () => {
            entered.resolve()
            await gate.promise
            return { status: 'Written', reason: '', backupPath: null }
          },
        }),
      crashLog: fakeCrashLog(),
    })
    const handler = handlerFor(session)
    await planThroughApi(handler)
    const started = await applyInbox(handler)
    await entered.promise
    const id = session.status().activeRun?.id ?? ''
    return { session, handler, id, started, release: () => gate.resolve() }
  }

  test('a client that joins mid-run gets the finished rows, the current step and the rest of the run', async () => {
    const { handler, id, started, release } = await heldApply()
    expect((await statusOf(handler)).activeRun).toEqual({ kind: 'applying', id, slot: 'inbox' })
    const joined = await eventsOf(handler, id)
    release()

    const [first, second] = await Promise.all([collect(started, applyEventSchema), collect(joined, applyEventSchema)])

    expect(second.slice(0, 3)).toMatchObject([
      { type: 'started', excludedKeys: [] },
      { type: 'row', index: 0 },
      { type: 'step', index: 1, row: { action: 'WriteNfo' } },
    ])
    expect(rowsOf(second)).toEqual(rowsOf(first))
    expect(second.slice(-2)).toMatchObject([
      { type: 'finishing' },
      { type: 'done', cancelled: false, finishedVideos: 3, remainingVideos: 0 },
    ])
    expect((await statusOf(handler)).activeRun).toBeNull()
  })

  test('a client that leaves does not disturb the run or the other clients', async () => {
    const { handler, id, started, release } = await heldApply()
    const joined = await eventsOf(handler, id)
    const spies = [spyOn(console, 'warn'), spyOn(console, 'error')].map((spy) => spy.mockImplementation(() => undefined))
    const informed = spyOn(console, 'info').mockImplementation(() => undefined)
    await started.body?.cancel()
    release()

    expect((await collect(joined, applyEventSchema)).at(-1)?.type).toBe('done')
    expect(spies.map((spy) => spy.mock.calls)).toEqual([[], []])
    expect(informed).toHaveBeenCalledTimes(1)
    for (const spy of [...spies, informed]) spy.mockRestore()
  })

  test('a paused run waits, shows the pause to a client that joins and goes on after resume', async () => {
    const { handler, id, started, release } = await heldApply()
    expect(await command(handler, id, 'pause')).toBe(204)
    release()
    const joined = await eventsOf(handler, id)
    if (joined.body === null) throw new Error('response has no body')
    const events = readEvents(joined.body, applyEventSchema)
    const seen: ApplyEvent[] = []
    while (rowsOf(seen).length < 2) seen.push((await events.next()).value)
    expect(seen).toContainEqual({ type: 'control', state: 'paused' })
    await Bun.sleep(20)
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES.slice(1))

    expect(await command(handler, id, 'resume')).toBe(204)
    expect((await collect(started, applyEventSchema)).at(-1)).toMatchObject({ type: 'done', cancelled: false })
  })

  test('cancelling a paused run finishes its video, leaves the others in the inbox and saves the log', async () => {
    const { handler, id, started, release } = await heldApply()
    await command(handler, id, 'pause')
    expect(await command(handler, id, 'cancel')).toBe(204)
    expect(await command(handler, id, 'pause')).toBe(409)
    release()

    const events = await collect(started, applyEventSchema)
    const done = events.at(-1)

    expect(done).toMatchObject({ type: 'done', cancelled: true, finishedVideos: 1, remainingVideos: 2 })
    const stopped = rowsOf(events).findIndex(({ row }) => row.status === 'Skipped')
    expect(rowsOf(events).slice(0, stopped).map(({ row }) => row.action)).toEqual(['Move', 'WriteNfo', 'SaveArtwork', 'SaveArtwork', 'SaveArtwork'])
    expect(rowsOf(events).slice(stopped).every(({ row }) => row.status === 'Skipped')).toBe(true)
    expect(rowsOf(events).findIndex(({ isLeftOut }) => isLeftOut)).toBe(stopped)
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES.slice(1))
    expect(done?.type === 'done' && (await Bun.file(done.logPath).exists())).toBe(true)
  })

  test('quitting during a pause cancels the run and then ends', async () => {
    const { session, handler, id, started, release } = await heldApply()
    await command(handler, id, 'pause')
    release()
    await session.requestQuit()
    expect((await collect(started, applyEventSchema)).at(-1)).toMatchObject({ type: 'done', cancelled: true })
  })

  test('cancelling a plan being built frees the session and leaves the slot empty', async () => {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const client = fakeTmdbClient({
      searchMovie: async () => {
        entered.resolve()
        await gate.promise
        return []
      },
    })
    const handler = handlerFor(await configuredSession(client))
    const planning = await call(handler, '/api/plan', post('/api/plan', { refresh: false }))
    await entered.promise
    const { activeRun } = await statusOf(handler)
    expect(activeRun).toMatchObject({ kind: 'planning', slot: 'inbox' })
    const id = activeRun?.id ?? ''
    expect(await command(handler, id, 'pause')).toBe(204)
    expect(await command(handler, id, 'cancel')).toBe(204)
    gate.resolve()

    expect((await collect(planning, planEventSchema)).at(-1)).toEqual({ type: 'cancelled' })
    expect((await call(handler, '/api/plan/inbox/items')).status).toBe(409)
    expect((await statusOf(handler)).activeRun).toBeNull()
  })

  test.each<[string, CallOptions]>([
    ['/api/run/events?run=x', {}],
    ['/api/run/pause', post('', { run: 'x' })],
    ['/api/run/resume', post('', { run: 'x' })],
    ['/api/run/cancel', post('', { run: 'x' })],
    ['/api/run/waiting/remove', post('', { id: 'x' })],
  ])('%s answers wrong-state for a run that is not there', async (path, options) => {
    const response = await call(handlerFor(await configuredSession()), path, options)
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toMatchObject({ code: 'wrong-state' })
  })
})

describe('undo', () => {
  test('answers 500 internal when the session throws a plain Error', async () => {
    class BrokenSession extends GuiSession {
      override async processes(): Promise<never> {
        throw new Error('disk on fire')
      }
    }
    await saveConfigDraft(configPath(), draft())
    const session = new BrokenSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog: fakeCrashLog() })
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await call(handlerFor(session), '/api/processes')

    expect(response.status).toBe(500)
    expect(await errorOf(response)).toEqual({ type: 'error', code: 'internal', message: 'disk on fire' })
    expect(logged.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    logged.mockRestore()
  })

  test('previews and applies an undo of an apply log', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)
    await collect(await applyInbox(handler), applyEventSchema)

    const [log] = processEntrySchema.array().parse(await (await call(handler, '/api/processes')).json())
    if (log === undefined) throw new Error('expected an undoable log')
    const preview = await call(handler, '/api/undo/preview', post('/api/undo/preview', { logPath: log.logPath }))
    const events = await collect(await runThroughApi(handler, '/api/undo/apply', { logPath: log.logPath }), undoEventSchema)

    expect(undoPreviewSchema.parse(await preview.json()).counts.moves).toBe(MOVIES.length)
    expect(events.at(-1)).toMatchObject({ type: 'done', summary: { moved: MOVIES.length, deleted: 0, restored: 0, skipped: 0, conflicts: 0 }, cancelled: false })
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('lists the runs and answers the detail of one', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler)
    await collect(await applyInbox(handler), applyEventSchema)

    const [entry] = processEntrySchema.array().parse(await (await call(handler, '/api/processes')).json())
    const response = await call(handler, '/api/processes/detail', post('/api/processes/detail', { logPath: entry!.logPath }))

    expect(processDetailSchema.parse(await response.json())).toEqual({ written: { Move: MOVIES.length }, problems: [] })
  })

  test('answers unknown-log for a log path outside the undoable logs', async () => {
    const handler = handlerFor(await configuredSession())
    const response = await call(handler, '/api/undo/preview', post('/api/undo/preview', { logPath: join(dir, 'x.csv') }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-log' })
  })
})

describe('library', () => {
  const movieFolder = () => join(dir, 'Movies', 'The Matrix (1999)')
  const video = () => join(movieFolder(), 'The Matrix (1999).mkv')
  const poster = () => join(movieFolder(), 'poster.jpg')
  const stray = () => join(movieFolder(), 'stray.jpg')
  const imageUrl = (path: string) => `/api/library/image?path=${encodeURIComponent(path)}`

  async function handlerWithMovie(cache?: TmdbCache, videoReader?: VideoReader): Promise<(request: Request) => Promise<Response>> {
    await mkdir(movieFolder(), { recursive: true })
    await writeFile(video(), '')
    await writeFile(poster(), 'poster-bytes')
    await writeFile(stray(), 'stray-bytes')
    await saveConfigDraft(configPath(), draft())
    return handlerFor(newSession(undefined, cache, videoReader))
  }

  test('GET /api/library/:tab answers the scan, parsed by the tab schema', async () => {
    const handler = await handlerWithMovie()

    const scan = libraryScanSchemas.movies.parse(await (await call(handler, '/api/library/movies')).json())

    expect(scan).toMatchObject({ kind: 'ok', nodes: [{ name: 'The Matrix', videos: [{ path: video() }] }] })
    expect((await call(handler, '/api/library/bogus')).status).toBe(400)
  })

  test('image not returned by a scan is refused', async () => {
    const handler = await handlerWithMovie()

    expect((await call(handler, imageUrl(poster()))).status).toBe(403)
    await call(handler, '/api/library/movies')
    expect((await call(handler, imageUrl(stray()))).status).toBe(403)
    expect((await call(handler, imageUrl(join(dir, 'organizer.config.json')))).status).toBe(403)
  })

  test('an image the scan expects but did not find is refused', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')

    expect((await call(handler, imageUrl(join(movieFolder(), 'fanart.jpg')))).status).toBe(403)
  })

  test('image from a scan is served with its content type', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')

    const response = await call(handler, imageUrl(poster().toUpperCase()))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/jpeg')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.text()).toBe('poster-bytes')
  })

  const coverUrl = (path: string) => `/api/library/cover?video=${encodeURIComponent(path)}`
  const readerWithCover = (cover: VideoCover | null): VideoReader => ({
    tags: async () => ({ kind: 'unsupported' }),
    cover: async () => cover,
    close: async () => undefined,
  })

  test('answers 204 for a video without a cover', async () => {
    const handler = await handlerWithMovie(undefined, readerWithCover(null))
    await call(handler, '/api/library/movies')

    expect((await call(handler, coverUrl(video()))).status).toBe(204)
  })

  test('serves the cover of a video with its content type', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71])
    const handler = await handlerWithMovie(undefined, readerWithCover({ bytes, contentType: 'image/png' }))
    await call(handler, '/api/library/movies')

    const response = await call(handler, coverUrl(video()))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes)
  })

  test('refuses the cover of a path that is not a scanned video', async () => {
    const handler = await handlerWithMovie(undefined, readerWithCover(null))
    await call(handler, '/api/library/movies')

    expect(await errorOf(await call(handler, coverUrl(poster())))).toMatchObject({ code: 'unknown-source' })
  })

  test('answers the tags and nfo text of a scanned video', async () => {
    const handler = await handlerWithMovie(undefined, readerWithCover(null))
    await writeFile(video().replace('.mkv', '.nfo'), '<movie/>')
    await call(handler, '/api/library/movies')

    const tags = await call(handler, '/api/library/tags', post('/api/library/tags', { video: video() }))
    const nfo = await call(handler, '/api/library/nfo', post('/api/library/nfo', { path: video().replace('.mkv', '.nfo') }))

    expect(tags.status).toBe(200)
    expect(videoTagsSchema.safeParse(await tags.json()).success).toBe(true)
    expect(nfoTextSchema.parse(await nfo.json()).text).toBe('<movie/>')
  })

  test('GET /api/library/image is not read as a tab', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')

    const response = await call(handler, imageUrl(stray()))

    expect(response.status).toBe(403)
    expect((await call(handler, '/api/library/image')).status).toBe(400)
  })

  test('library plan with a path outside the scan is 400', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')
    const request = { tab: 'movies', videos: [join(dir, 'inbox', MOVIES[0] ?? '')], overwrite: 'none', refresh: false, outputs: ALL_OUTPUTS }

    const response = await call(handler, '/api/library/plan', post('/api/library/plan', request))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-source' })
  })

  test('library plan refuses the own overwrite mode, which only an organize plan uses', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')

    const response = await call(handler, '/api/library/plan', post('/api/library/plan', { tab: 'movies', videos: [video()], overwrite: 'own', refresh: false, outputs: ALL_OUTPUTS }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request' })
  })

  test('library plan with no output chosen is 400', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')
    const outputs = { nfo: false, artwork: false, tags: false }

    const response = await call(handler, '/api/library/plan', post('/api/library/plan', { tab: 'movies', videos: [video()], overwrite: 'none', refresh: false, outputs }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request', message: expect.stringContaining('Vyber aspoň jeden výstup.') })
  })

  test('library plan streams the plan of a scanned video and answers tag-not-configured without metadata output', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')
    const request = { tab: 'movies', videos: [video()], overwrite: 'none', refresh: false, outputs: ALL_OUTPUTS }

    const refused = await call(handler, '/api/library/plan', post('/api/library/plan', request))
    await saveConfigDraft(configPath(), draft({ writeNfo: true }))
    const events = await collect(await call(handler, '/api/library/plan', post('/api/library/plan', request)), planEventSchema)

    expect((await collect(refused, planEventSchema)).slice(1)).toMatchObject([{ type: 'error', code: 'tag-not-configured' }])
    expect(events.at(-1)).toMatchObject({ type: 'plan', mode: 'Tag' })
  })

  test('two audio edits sent at once start one run', async () => {
    const handler = await handlerWithMovie()
    await call(handler, '/api/library/movies')
    const track = { language: 'cze', codec: 'AAC', channels: 2, name: '', isCommentary: false, isDescribed: false, isEnabled: true }
    const tracks = [{ ...track, id: 1, number: 2, isDefault: true }, { ...track, id: 2, number: 3, isDefault: false }]
    const edits = [{ video: video(), tracks, mainId: 2, removedIds: [] }]
    const send = () => call(handler, '/api/audio/apply', post('', { tab: 'movies', edits }))

    const responses = await Promise.all([send(), send()])

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    const { id } = startedRunSchema.parse(await responses.find((response) => response.ok)!.json())
    expect((await collect(await eventsOf(handler, id), applyEventSchema)).at(-1)).toMatchObject({ type: 'done', finishedVideos: 1 })
  })

  test('status lists what each waiting run will do, and the list can be emptied', async () => {
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const searchMovie: TmdbClient['searchMovie'] = async () => {
      entered.resolve()
      await gate.promise
      return []
    }
    await mkdir(movieFolder(), { recursive: true })
    await writeFile(video(), '')
    await saveConfigDraft(configPath(), draft({ writeNfo: true }))
    const handler = handlerFor(newSession(fakeTmdbClient({ searchMovie })))
    const statusOf = async () => statusSchema.parse(await (await call(handler, '/api/status')).json())
    await call(handler, '/api/library/movies')
    const track = { language: 'cze', codec: 'AAC', channels: 2, name: '', isCommentary: false, isDescribed: false, isEnabled: true }
    const tracks = [{ ...track, id: 1, number: 2, isDefault: true }, { ...track, id: 2, number: 3, isDefault: false }]
    const edits = [{ video: video(), tracks, mainId: 2, removedIds: [] }]
    const planning = call(handler, '/api/plan', post('', { refresh: false }))
    await entered.promise

    const { id } = startedRunSchema.parse(await (await call(handler, '/api/audio/apply', post('', { tab: 'movies', edits }))).json())

    expect((await statusOf()).waiting).toEqual([{ id, state: { kind: 'waiting' }, what: { kind: 'audio', tab: 'movies', edits } }])
    expect((await call(handler, '/api/run/waiting/remove', post('', { id }))).status).toBe(204)
    expect((await statusOf()).waiting).toEqual([])
    gate.resolve()
    await collect(await planning, planEventSchema)
  })

  test('DELETE /api/tmdb-cache clears the cache', async () => {
    const cache = fakeTmdbCache()
    cache.set('kept', 1)
    await saveConfigDraft(configPath(), draft())

    const response = await call(handlerFor(newSession(undefined, cache)), '/api/tmdb-cache', { method: 'DELETE' })

    expect(response.status).toBe(204)
    expect(cache.get('kept')).toBeUndefined()
  })
})

describe('quit', () => {
  test('answers 202 without waiting for the session to finish quitting', async () => {
    const release = Promise.withResolvers<void>()
    class SlowQuitSession extends GuiSession {
      override async requestQuit(): Promise<void> {
        await release.promise
      }
    }
    const session = new SlowQuitSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog: fakeCrashLog() })

    const response = await call(handlerFor(session), '/api/quit', { method: 'POST' })
    release.resolve()

    expect(response.status).toBe(202)
  })
})

describe('startGuiServer', () => {
  test('serves on 127.0.0.1, guards /api and resolves quitRequested after the plan log is saved', async () => {
    await saveConfigDraft(configPath(), draft({ enableOnlineLookup: false, tmdbApiKey: '' }))
    const server = await startGuiServer({ configPath: configPath(), crashLog: fakeCrashLog(), presenceDelays: LONG_DELAYS })
    try {
      const url = new URL(server.url)
      const token = url.searchParams.get('t') ?? ''
      const headers = { 'x-plexmo-token': token }
      const api = (path: string, method = 'GET', withToken = true) =>
        fetch(`${url.origin}${path}`, { method, headers: withToken ? headers : {}, body: method === 'POST' && path.endsWith('plan') ? JSON.stringify({ refresh: false }) : undefined })

      expect(url.hostname).toBe('127.0.0.1')
      expect(token).toMatch(/^[0-9a-f]{64}$/)
      expect((await api('/api/config', 'GET', false)).status).toBe(403)
      expect((await api('/api/nothing')).status).toBe(404)
      await collect(await api('/api/plan', 'POST'), planEventSchema)

      expect((await api('/api/quit', 'POST')).status).toBe(202)
      await server.quitRequested

      expect(await readdir(join(dir, 'logs'))).toHaveLength(1)
    } finally {
      await server.stop()
    }
  })

  async function openTab(url: string) {
    const { origin, host, searchParams } = new URL(url)
    const token = searchParams.get('t') ?? ''
    const headers = { 'x-plexmo-token': token }
    const socket = new WebSocket(`ws://${host}/api/presence`, { protocols: [token], headers: { origin } })
    const closed = new Promise<void>((resolve) => socket.addEventListener('close', () => resolve()))
    const first = await new Promise<string>((resolve, reject) => {
      socket.addEventListener('message', (event) => resolve(String(event.data)))
      socket.addEventListener('close', () => reject(new Error('the socket was refused')))
    })
    const { connection } = presenceSchema.parse(JSON.parse(first))
    const post = (path: string, body?: string) => fetch(`${origin}${path}`, { method: 'POST', headers, body })
    return {
      leave: () => post('/api/presence/leave', JSON.stringify({ connection })),
      extend: () => post('/api/presence/extend'),
      close: () => socket.close(),
      closed,
    }
  }

  async function serverWithTab(presenceDelays: { closedDelayMs: number; lostDelayMs: number }) {
    const server = await startGuiServer({ configPath: configPath(), crashLog: fakeCrashLog(), presenceDelays })
    const tab = await openTab(server.url)
    let hasQuit = false
    void server.quitRequested.then(() => { hasQuit = true })
    return { server, tab, hasQuit: () => hasQuit }
  }

  test('quits by itself after the only tab says goodbye and closes, and records why', async () => {
    const crashLog = fakeCrashLog()
    const presenceDelays = { closedDelayMs: 20, lostDelayMs: 60_000 }
    const server = await startGuiServer({ configPath: configPath(), crashLog, presenceDelays })
    try {
      const tab = await openTab(server.url)

      expect((await tab.leave()).status).toBe(204)
      tab.close()
      await server.quitRequested

      expect(crashLog.events).toContainEqual(expect.stringMatching(/^INFO .*tab/))
    } finally {
      await server.stop()
    }
  })

  test('waits the longer delay for a tab lost without a goodbye', async () => {
    const { server, tab, hasQuit } = await serverWithTab({ closedDelayMs: 20, lostDelayMs: 600 })
    try {
      tab.close()
      await Bun.sleep(200)

      expect(hasQuit()).toBe(false)
      await server.quitRequested
    } finally {
      await server.stop()
    }
  })

  test('postpones quitting after a goodbye when a page asks for more time', async () => {
    const { server, tab, hasQuit } = await serverWithTab({ closedDelayMs: 200, lostDelayMs: 60_000 })
    try {
      await tab.leave()
      tab.close()
      expect((await tab.extend()).status).toBe(204)
      await Bun.sleep(400)

      expect(hasQuit()).toBe(false)
    } finally {
      await server.stop()
    }
  })

  test('stops while a tab is still open and closes its socket', async () => {
    const { server, tab } = await serverWithTab(LONG_DELAYS)

    await server.stop()

    await tab.closed
  })

  test.each([
    ['a wrong token', { token: 'b'.repeat(64) }],
    ['a foreign Origin', { origin: 'http://evil.example' }],
  ])('refuses a presence socket with %s', async (_, forged) => {
    const server = await startGuiServer({ configPath: configPath(), crashLog: fakeCrashLog(), presenceDelays: LONG_DELAYS })
    try {
      const url = new URL(server.url)
      const sent = { token: url.searchParams.get('t') ?? '', origin: url.origin, ...forged }

      const response = await fetch(`${url.origin}/api/presence`, {
        headers: {
          origin: sent.origin,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-protocol': sent.token,
        },
      })

      expect(response.status).toBe(403)
    } finally {
      await server.stop()
    }
  })
})
