import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { errorMessage } from '../core/errors.ts'
import type { CrashLog } from '../core/crashLog.ts'
import { createMetadataWriter } from '../core/metadata/metadataWriter.ts'
import {
  applyRequestSchema,
  configDraftSchema,
  encodeEvent,
  libraryPlanRequestSchema,
  libraryTabSchema,
  planCloseRequestSchema,
  planDetailRequestSchema,
  planRequestSchema,
  planSlotSchema,
  presenceLeaveRequestSchema,
  undoPreviewRequestSchema,
  type ApplyEvent,
  type ErrorCode,
  type ErrorMessage,
  type PlanEvent,
  type RunEvent,
  type UndoEvent,
} from './protocol.ts'
import { GuiSession, SessionError } from './session.ts'
import { TabPresence, type TabConnection } from './tabPresence.ts'
import indexPage from './web/index.html'

export async function startGuiServer(options: {
  configPath: string
  crashLog: CrashLog
  /** How long to wait for a tab after the last one was closed, or was lost without a goodbye. */
  presenceDelays: { closedDelayMs: number; lostDelayMs: number }
}): Promise<{
  url: string
  stop: () => Promise<void>
  requestQuit: () => Promise<void>
  quitRequested: Promise<void>
}> {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')
  const quit = Promise.withResolvers<void>()

  class ServedSession extends GuiSession {
    override async requestQuit(): Promise<void> {
      try {
        await super.requestQuit()
      } finally {
        quit.resolve()
      }
    }
  }

  const session = new ServedSession({
    configPath: options.configPath,
    planOptions: {},
    createWriter: createMetadataWriter,
    crashLog: options.crashLog,
  })
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // Without this Bun injects its hot-reload client and rebundles the page per request.
    development: false,
    // Bun cuts a request that sends nothing for 10 s; one MKV remux or a slow TMDb lookup is longer,
    // and the browser then loses the run's progress stream while the run goes on.
    idleTimeout: 0,
    routes: { '/': indexPage },
    fetch: (request) => handler(request),
  })
  if (server.port === undefined) throw new Error('Server did not bind a TCP port.')
  const presence = createPresenceStreams(
    new TabPresence({
      ...options.presenceDelays,
      isBusy: () => session.isBusy(),
      onAbandoned: (reason) => {
        options.crashLog.write('INFO', `Program sa ukončuje sám: ${reason}.`)
        session.requestQuit().catch((error: unknown) => console.error(error))
      },
    }),
  )
  const handler = createGuiFetchHandler(session, { token, port: server.port }, presence)

  return {
    url: `http://127.0.0.1:${server.port}/?t=${token}`,
    // Graceful: the 202 answer to /api/quit is still in flight when the launcher stops the server.
    // An open presence stream would keep the graceful stop waiting for as long as its tab lives.
    stop: () => {
      presence.stop()
      return server.stop()
    },
    requestQuit: () => session.requestQuit(),
    quitRequested: quit.promise,
  }
}

export function createGuiFetchHandler(
  session: GuiSession,
  guard: { token: string; port: number },
  presence: ReturnType<typeof createPresenceStreams>,
): (request: Request) => Promise<Response> {
  const allowedHosts = [`127.0.0.1:${guard.port}`, `localhost:${guard.port}`]

  // The Host check stops DNS rebinding; the token stops other local web pages. A non-browser local
  // client can spoof Host, then the token is the only barrier.
  function isAllowed(request: Request): boolean {
    const host = request.headers.get('host')
    const token = request.headers.get('x-plexmo-token')
    return host !== null && allowedHosts.includes(host) && token !== null && tokensEqual(token, guard.token)
  }

  async function route(request: Request, url: URL): Promise<Response> {
    const { pathname } = url
    switch (`${request.method} ${pathname}`) {
      case 'GET /api/status':
        return Response.json(session.status())
      case 'GET /api/config':
        return Response.json(await session.configState())
      case 'PUT /api/config':
        await session.saveConfig(await parseBody(request, configDraftSchema))
        return new Response(null, { status: 204 })
      case 'POST /api/plan': {
        const plan = await parseBody(request, planRequestSchema)
        return streamRun<PlanEvent>((emit, gone) => session.buildInboxPlan(plan, emit, gone))
      }
      case 'POST /api/library/plan': {
        const plan = await parseBody(request, libraryPlanRequestSchema)
        return streamRun<PlanEvent>((emit, gone) => session.buildLibraryPlan(plan, emit, gone))
      }
      case 'POST /api/plan/close': {
        const { slot } = await parseBody(request, planCloseRequestSchema)
        return Response.json({ result: await session.closePlan(slot) })
      }
      case 'POST /api/plan/detail': {
        const { slot, source } = await parseBody(request, planDetailRequestSchema)
        return Response.json(session.planDetail(slot, source))
      }
      case 'POST /api/apply': {
        const { slot, excludedSources } = await parseBody(request, applyRequestSchema)
        return streamRun<ApplyEvent>((emit, gone) => session.apply(slot, excludedSources, emit, gone))
      }
      case 'GET /api/library/image':
        return imageResponse(session, url.searchParams.get('path'))
      case 'DELETE /api/tmdb-cache':
        await session.clearTmdbCache()
        return new Response(null, { status: 204 })
      case 'GET /api/undo/logs':
        return Response.json(await session.undoLogs())
      case 'POST /api/undo/preview': {
        const { logPath } = await parseBody(request, undoPreviewRequestSchema)
        return Response.json(await session.previewUndo(logPath))
      }
      case 'POST /api/undo/apply':
        return streamRun<UndoEvent>((emit, gone) => session.applyUndo(emit, gone))
      case 'GET /api/run/events': {
        const stream = eventStream<RunEvent>()
        return stream.response(session.followRun(stream.emit, stream.gone))
      }
      case 'POST /api/run/pause':
        session.pauseRun()
        return new Response(null, { status: 204 })
      case 'POST /api/run/resume':
        session.resumeRun()
        return new Response(null, { status: 204 })
      case 'POST /api/run/cancel':
        session.cancelRun()
        return new Response(null, { status: 204 })
      case 'GET /api/presence':
        return presence.open()
      case 'POST /api/presence/leave': {
        const { connection } = await parseBody(request, presenceLeaveRequestSchema)
        presence.leave(connection)
        return new Response(null, { status: 204 })
      }
      case 'POST /api/presence/extend':
        presence.extend()
        return new Response(null, { status: 204 })
      case 'POST /api/quit':
        session.requestQuit().catch((error: unknown) => console.error(error))
        return new Response(null, { status: 202 })
      default:
        return routeWithParameter(request, pathname)
    }
  }

  async function routeWithParameter(request: Request, pathname: string): Promise<Response> {
    const planItems = /^\/api\/plan\/([^/]+)\/items$/.exec(pathname)
    if (request.method === 'GET' && planItems !== null) {
      return Response.json(session.planItems(parseParameter(planSlotSchema, planItems[1])))
    }
    const library = /^\/api\/library\/([^/]+)$/.exec(pathname)
    if (request.method === 'GET' && library !== null) {
      return Response.json(await session.scanLibrary(parseParameter(libraryTabSchema, library[1])))
    }
    return new Response('Not found', { status: 404 })
  }

  return async (request) => {
    const url = new URL(request.url)
    if (!url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    if (!isAllowed(request)) return new Response('Forbidden', { status: 403 })
    try {
      return await route(request, url)
    } catch (error) {
      return errorResponse(error)
    }
  }
}

/** One open stream per browser tab, which is how the server knows the tab is there. */
export function createPresenceStreams(tabs: TabPresence) {
  const connections = new Map<string, TabConnection>()
  const streams = new Set<ReadableStreamDefaultController<Uint8Array>>()

  return {
    open(): Response {
      const id = crypto.randomUUID()
      const tab = tabs.connected()
      connections.set(id, tab)
      let stream: ReadableStreamDefaultController<Uint8Array>
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller
          streams.add(controller)
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify({ connection: id })}\n`))
        },
        cancel() {
          streams.delete(stream)
          tab.disconnected()
        },
      })
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } })
    },
    leave(id: string): void {
      connections.get(id)?.left()
      connections.delete(id)
    },
    extend: () => tabs.extend(),
    stop(): void {
      tabs.stop()
      for (const stream of streams) stream.close()
      streams.clear()
    },
  }
}

function tokensEqual(received: string, expected: string): boolean {
  const receivedBytes = Buffer.from(received)
  const expectedBytes = Buffer.from(expected)
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes)
}

function parseParameter<T>(schema: z.ZodType<T>, value: string | undefined): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new SessionError('bad-request', z.prettifyError(parsed.error), { cause: parsed.error })
  return parsed.data
}

/** Serves a scanned image; a path the session did not scan is a 403, not a lookup into the file system. */
async function imageResponse(session: GuiSession, path: string | null): Promise<Response> {
  if (path === null) throw new SessionError('bad-request', 'Chýba parameter path.')
  let image: ReturnType<GuiSession['imageFile']>
  try {
    image = session.imageFile(path)
  } catch (error) {
    if (error instanceof SessionError && error.code === 'unknown-source') return new Response('Forbidden', { status: 403 })
    throw error
  }
  const file = Bun.file(image.path)
  if (!(await file.exists())) return new Response('Not found', { status: 404 })
  return new Response(file, { headers: { 'content-type': image.contentType, 'cache-control': 'no-store' } })
}

async function parseBody<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let json: unknown
  try {
    json = await request.json()
  } catch (error) {
    throw new SessionError('bad-request', 'Telo požiadavky nie je platný JSON.', { cause: error })
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) throw new SessionError('bad-request', z.prettifyError(parsed.error), { cause: parsed.error })
  return parsed.data
}

/**
 * Answers with the HTTP error status when the run rejects before its first event, because the
 * status line is gone once streaming starts. A later rejection becomes the stream's last event.
 */
async function streamRun<E extends RunEvent>(
  start: (emit: (event: E) => void, gone: AbortSignal) => Promise<void>,
): Promise<Response> {
  const stream = eventStream<E>()
  const running = start(stream.emit, stream.gone)
  const rejected = await Promise.race([
    running.then(
      () => undefined,
      (error: unknown) => ({ error }),
    ),
    stream.firstEvent,
  ])
  return rejected === undefined ? stream.response(running) : errorResponse(rejected.error)
}

/** Sends events to one client; `gone` aborts when it leaves, and events after that are dropped. */
function eventStream<E extends RunEvent>() {
  const encoder = new TextEncoder()
  const buffered: E[] = []
  const firstEvent = Promise.withResolvers<undefined>()
  const gone = new AbortController()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null

  function send(streamController: ReadableStreamDefaultController<Uint8Array>, event: RunEvent): void {
    streamController.enqueue(encoder.encode(encodeEvent(event)))
  }

  return {
    gone: gone.signal,
    firstEvent: firstEvent.promise,
    emit(event: E): void {
      if (gone.signal.aborted) return
      if (controller === null) {
        buffered.push(event)
        firstEvent.resolve(undefined)
        return
      }
      send(controller, event)
    },
    /** The stream stays open until `ended` settles; a rejection becomes its last event. */
    response(ended: Promise<void>): Response {
      const body = new ReadableStream<Uint8Array>({
        start(streamController) {
          for (const event of buffered) send(streamController, event)
          controller = streamController
          ended
            .then(
              () => null,
              (error: unknown) => toErrorMessage(error),
            )
            .then((failure) => {
              if (gone.signal.aborted) return
              if (failure !== null) send(streamController, failure)
              streamController.close()
            })
        },
        cancel() {
          console.info('Klient zrušil stream, beh pokračuje bez neho.')
          gone.abort()
        },
      })
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } })
    },
  }
}

function errorResponse(error: unknown): Response {
  const message = toErrorMessage(error)
  return Response.json(message, { status: statusOf(message.code) })
}

function toErrorMessage(error: unknown): ErrorMessage {
  if (error instanceof SessionError) return { type: 'error', code: error.code, message: error.message }
  console.error(error)
  return { type: 'error', code: 'internal', message: errorMessage(error) }
}

function statusOf(code: ErrorCode): number {
  switch (code) {
    case 'busy':
    case 'wrong-state':
    case 'config-missing':
      return 409
    case 'bad-request':
    case 'unknown-source':
    case 'unknown-log':
    case 'tag-not-configured':
      return 400
    case 'internal':
      return 500
  }
}
