import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { z } from 'zod'
import { loadConfigDraft, saveConfigDraft } from '../core/configDraft.ts'
import { DEFAULT_CONFIG_DRAFT, type ConfigDraft } from '../core/configFields.ts'
import { fakeMetadataWriter } from '../core/testing/metadataFakes.ts'
import { fakeTmdbCache, fakeTmdbClient } from '../core/testing/tmdbFakes.ts'
import type { TmdbClient } from '../core/tmdbClient.ts'
import {
  applyEventSchema,
  errorMessageSchema,
  planEventSchema,
  planItemDetailSchema,
  readEvents,
  runLogEntrySchema,
  undoEventSchema,
  undoPreviewSchema,
  type RunLogEntry,
} from './protocol.ts'
import { createGuiFetchHandler, startGuiServer } from './server.ts'
import { fakeCrashLog } from '../core/testing/crashLogFakes.ts'
import { GuiSession } from './session.ts'

const PORT = 4321
const TOKEN = 'a-secret-token'
const MOVIES = ['Alien.1979.mkv', 'Heat.1995.mkv', 'Inception.2010.mkv']

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-server-'))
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

function newSession(client: TmdbClient = fakeTmdbClient()): GuiSession {
  return new GuiSession({
    configPath: configPath(),
    planOptions: { client, cache: fakeTmdbCache() },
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
  if (token !== null) headers.set('x-plexorg-token', token)
  return handler(new Request(`http://127.0.0.1:${PORT}${path}`, { method, headers, body }))
}

const handlerFor = (session: GuiSession) => createGuiFetchHandler(session, { token: TOKEN, port: PORT })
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

async function planThroughApi(handler: (request: Request) => Promise<Response>, mode: 'Preview' | 'Apply') {
  const response = await call(handler, '/api/plan', post('/api/plan', { mode }))
  await collect(response, planEventSchema)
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
    await planThroughApi(handler, 'Apply')

    const response = await call(handler, '/api/apply', {
      ...post('/api/apply', { excludedSources: [] }),
      host: `evil.example:${PORT}`,
    })

    expect(response.status).toBe(403)
    expect(session.stateKind).toBe('reviewing')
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
    expect(await response.json()).toEqual({ errorsLogPath: 'C:\\nowhere\\plexorg-errors.log', unfinishedRun: null })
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

    expect(response.status).toBe(204)
    expect(loadConfigDraft(configPath())).toEqual(saved)
  })

  test('rejects a body that is not JSON with bad-request', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', { method: 'POST', body: '{nope' })
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request' })
  })

  test('rejects a body that fails the schema with bad-request', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', post('/api/plan', { mode: 'X' }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'bad-request' })
  })
})

describe('plan', () => {
  test('streams progress events, then the plan', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', post('/api/plan', { mode: 'Preview' }))

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/x-ndjson')
    const events = await collect(response, planEventSchema)
    expect(events.at(0)?.type).toBe('progress')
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
    const first = call(handler, '/api/plan', post('/api/plan', { mode: 'Preview' }))
    await entered.promise

    const second = await call(handler, '/api/plan', post('/api/plan', { mode: 'Preview' }))
    gate.resolve()

    expect(second.status).toBe(409)
    expect(await errorOf(second)).toMatchObject({ code: 'busy' })
    expect((await collect(await first, planEventSchema)).at(-1)?.type).toBe('plan')
  })

  test('answers config-missing with a plain error, not a stream', async () => {
    const response = await call(handlerFor(newSession()), '/api/plan', post('/api/plan', { mode: 'Preview' }))

    expect(response.status).toBe(409)
    expect(response.headers.get('content-type')).not.toBe('application/x-ndjson')
    expect(await errorOf(response)).toMatchObject({ code: 'config-missing' })
  })

  test('answers tag-not-configured for Tag mode without metadata output', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan', post('/api/plan', { mode: 'Tag' }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'tag-not-configured' })
  })

  test('close saves the reviewed plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Preview')

    const response = await call(handler, '/api/plan/close', { method: 'POST' })

    expect(await response.json()).toEqual({ result: 'saved' })
  })
})

describe('plan detail', () => {
  test('answers the detail of a planned source, parsed by the schema', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Apply')
    const source = join(dir, 'inbox', MOVIES[0] ?? '')

    const response = await call(handler, '/api/plan/detail', post('/api/plan/detail', { source }))

    expect(response.status).toBe(200)
    expect(planItemDetailSchema.parse(await response.json()).row.source).toBe(source)
  })

  test('rejects a request without the token', async () => {
    const response = await call(handlerFor(await configuredSession()), '/api/plan/detail', {
      ...post('/api/plan/detail', { source: 'a.mkv' }),
      token: null,
    })
    expect(response.status).toBe(403)
  })

  test('answers wrong-state while no plan is under review', async () => {
    const response = await call(
      handlerFor(await configuredSession()),
      '/api/plan/detail',
      post('/api/plan/detail', { source: 'a.mkv' }),
    )
    expect(response.status).toBe(409)
    expect(await errorOf(response)).toMatchObject({ code: 'wrong-state' })
  })

  test('answers unknown-source for a source outside the plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Apply')

    const response = await call(handler, '/api/plan/detail', post('/api/plan/detail', { source: 'nowhere.mkv' }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-source' })
  })
})

describe('apply', () => {
  test('answers wrong-state after a Preview plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Preview')

    const response = await call(handler, '/api/apply', post('/api/apply', { excludedSources: [] }))

    expect(response.status).toBe(409)
    expect(await errorOf(response)).toMatchObject({ code: 'wrong-state' })
  })

  test('answers unknown-source for an excluded source outside the plan', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Apply')

    const response = await call(handler, '/api/apply', post('/api/apply', { excludedSources: ['nowhere.mkv'] }))

    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-source' })
  })

  test('streams one row event per file, then done', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Apply')

    const events = await collect(await call(handler, '/api/apply', post('/api/apply', { excludedSources: [] })), applyEventSchema)

    expect(events.filter((event) => event.type === 'row')).toHaveLength(MOVIES.length)
    expect(events.at(-1)?.type).toBe('done')
  })

  test('keeps running and writes its log after the client cancels the stream', async () => {
    const session = await configuredSession()
    const handler = handlerFor(session)
    await planThroughApi(handler, 'Apply')
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)

    const response = await call(handler, '/api/apply', post('/api/apply', { excludedSources: [] }))
    if (response.body === null) throw new Error('response has no body')
    const reader = response.body.getReader()
    await reader.read()
    await reader.cancel()
    await session.whenIdle()

    expect(session.stateKind).toBe('done')
    expect((await readdir(join(dir, 'logs'))).some((name) => name.endsWith('-apply.csv'))).toBe(true)
    expect(warned).toHaveBeenCalled()
    warned.mockRestore()
  })
})

describe('undo', () => {
  test('answers 500 internal when the session throws a plain Error', async () => {
    class BrokenSession extends GuiSession {
      override async undoLogs(): Promise<RunLogEntry[]> {
        throw new Error('disk on fire')
      }
    }
    await saveConfigDraft(configPath(), draft())
    const session = new BrokenSession({ configPath: configPath(), planOptions: {}, createWriter: () => fakeMetadataWriter(), crashLog: fakeCrashLog() })
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)

    const response = await call(handlerFor(session), '/api/undo/logs')

    expect(response.status).toBe(500)
    expect(await errorOf(response)).toEqual({ type: 'error', code: 'internal', message: 'disk on fire' })
    expect(logged.mock.calls[0]?.[0]).toBeInstanceOf(Error)
    logged.mockRestore()
  })

  test('lists, previews and applies an undo of an apply log', async () => {
    const handler = handlerFor(await configuredSession())
    await planThroughApi(handler, 'Apply')
    await collect(await call(handler, '/api/apply', post('/api/apply', { excludedSources: [] })), applyEventSchema)

    const logs = runLogEntrySchema.array().parse(await (await call(handler, '/api/undo/logs')).json())
    const [log] = logs
    if (log === undefined) throw new Error('expected an undoable log')
    const preview = await call(handler, '/api/undo/preview', post('/api/undo/preview', { logPath: log.path }))
    const events = await collect(await call(handler, '/api/undo/apply', { method: 'POST' }), undoEventSchema)

    expect(undoPreviewSchema.parse(await preview.json()).moves).toBe(MOVIES.length)
    expect(events.at(-1)).toEqual({ type: 'done', summary: { moved: MOVIES.length, deleted: 0, restored: 0, skipped: 0, conflicts: 0 } })
    expect(await readdir(join(dir, 'inbox'))).toEqual(MOVIES)
  })

  test('answers unknown-log for a log path outside the undoable logs', async () => {
    const handler = handlerFor(await configuredSession())
    const response = await call(handler, '/api/undo/preview', post('/api/undo/preview', { logPath: join(dir, 'x.csv') }))
    expect(response.status).toBe(400)
    expect(await errorOf(response)).toMatchObject({ code: 'unknown-log' })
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
    const server = await startGuiServer({ configPath: configPath(), crashLog: fakeCrashLog() })
    try {
      const url = new URL(server.url)
      const token = url.searchParams.get('t') ?? ''
      const headers = { 'x-plexorg-token': token }
      const api = (path: string, method = 'GET', withToken = true) =>
        fetch(`${url.origin}${path}`, { method, headers: withToken ? headers : {}, body: method === 'POST' && path.endsWith('plan') ? JSON.stringify({ mode: 'Apply' }) : undefined })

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
})
