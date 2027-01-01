import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { errorMessage } from '../core/errors.ts'
import type { CrashLog } from '../core/crashLog.ts'
import { createMetadataWriter } from '../core/metadata/metadataWriter.ts'
import {
  applyRequestSchema,
  assignApplyRequestSchema,
  assignPreviewRequestSchema,
  assignSearchRequestSchema,
  audioApplyRequestSchema,
  configDraftSchema,
  encodeEvent,
  libraryPlanRequestSchema,
  libraryTabSchema,
  nfoTextRequestSchema,
  planCloseRequestSchema,
  planDetailRequestSchema,
  planRequestSchema,
  preparedSlotSchema,
  presenceLeaveRequestSchema,
  runControlRequestSchema,
  undoRequestSchema,
  videoRequestSchema,
  waitingRemoveRequestSchema,
  type ErrorCode,
  type ErrorMessage,
  type PlanEvent,
  type RunEvent,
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
  const presence = createPresenceSockets(
    new TabPresence({
      ...options.presenceDelays,
      isBusy: () => session.isBusy(),
      onAbandoned: (reason) => {
        options.crashLog.write('INFO', `Program sa ukončuje sám: ${reason}.`)
        session.requestQuit().catch((error: unknown) => console.error(error))
      },
    }),
  )
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    // Without this Bun injects its hot-reload client and rebundles the page per request.
    development: false,
    // Bun cuts a request that sends nothing for 10 s; one MKV remux or a slow TMDb lookup is longer,
    // and the browser then loses the run's progress stream while the run goes on.
    idleTimeout: 0,
    routes: { '/': indexPage },
    fetch: (request, server): Response | undefined | Promise<Response> =>
      new URL(request.url).pathname === '/api/presence' ? upgradePresence(request, server, guard) : handler(request),
    websocket: presence.websocket,
  })
  if (server.port === undefined) throw new Error('Server did not bind a TCP port.')
  const guard = { token, port: server.port }
  const handler = createGuiFetchHandler(session, guard, presence)

  return {
    url: `http://127.0.0.1:${server.port}/?t=${token}`,
    // Graceful: the 202 answer to /api/quit is still in flight when the launcher stops the server.
    // An open presence socket would keep the graceful stop waiting for as long as its tab lives.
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
  guard: Guard,
  presence: ReturnType<typeof createPresenceSockets>,
): (request: Request) => Promise<Response> {
  async function route(request: Request, url: URL): Promise<Response> {
    const { pathname } = url
    switch (`${request.method} ${pathname}`) {
      case 'GET /api/status':
        return Response.json(session.status())
      case 'GET /api/config':
        return Response.json(await session.configState())
      case 'PUT /api/config':
        return Response.json(await session.saveConfig(await parseBody(request, configDraftSchema)))
      case 'POST /api/plan': {
        const plan = await parseBody(request, planRequestSchema)
        return streamPlan((emit, gone) => session.buildInboxPlan(plan, emit, gone))
      }
      case 'POST /api/library/plan': {
        const plan = await parseBody(request, libraryPlanRequestSchema)
        return streamPlan((emit, gone) => session.buildLibraryPlan(plan, emit, gone))
      }
      case 'POST /api/plan/close': {
        const { slot } = await parseBody(request, planCloseRequestSchema)
        return Response.json({ result: await session.closePlan(slot) })
      }
      case 'POST /api/plan/detail': {
        const { slot, source } = await parseBody(request, planDetailRequestSchema)
        return Response.json(session.planDetail(slot, source))
      }
      case 'POST /api/apply':
        return Response.json(session.apply(await parseBody(request, applyRequestSchema)))
      case 'POST /api/assign/search': {
        const { kind, query } = await parseBody(request, assignSearchRequestSchema)
        return Response.json(await session.searchTmdb(kind, query))
      }
      case 'POST /api/assign/preview': {
        const { assignment } = await parseBody(request, assignPreviewRequestSchema)
        return Response.json(await session.previewAssign(assignment))
      }
      case 'POST /api/assign/apply': {
        const { previewId } = await parseBody(request, assignApplyRequestSchema)
        return Response.json(session.applyAssign(previewId))
      }
      case 'POST /api/audio/apply':
        return Response.json(await session.applyAudio(await parseBody(request, audioApplyRequestSchema)))
      case 'GET /api/library/image':
        return imageResponse(session, url.searchParams.get('path'))
      case 'POST /api/library/tags': {
        const { video } = await parseBody(request, videoRequestSchema)
        return Response.json(await session.videoTags(video))
      }
      case 'POST /api/library/nfo': {
        const { path } = await parseBody(request, nfoTextRequestSchema)
        return Response.json({ text: await session.nfoText(path) })
      }
      case 'GET /api/library/cover':
        return coverResponse(session, url.searchParams.get('video'))
      case 'DELETE /api/tmdb-cache':
        await session.clearTmdbCache()
        return new Response(null, { status: 204 })
      case 'GET /api/processes':
        return Response.json(await session.processes())
      case 'POST /api/processes/detail': {
        const { logPath } = await parseBody(request, undoRequestSchema)
        return Response.json(await session.processDetail(logPath))
      }
      case 'POST /api/undo/preview': {
        const { logPath } = await parseBody(request, undoRequestSchema)
        return Response.json(await session.previewUndo(logPath))
      }
      case 'POST /api/undo/apply': {
        const { logPath } = await parseBody(request, undoRequestSchema)
        return Response.json(session.applyUndo(logPath))
      }
      case 'GET /api/run/events': {
        const run = url.searchParams.get('run')
        if (run === null) throw new SessionError('bad-request', 'Chýba parameter run.')
        const stream = eventStream<RunEvent>()
        return stream.response(session.followRun(run, stream.emit, stream.gone))
      }
      case 'POST /api/run/pause':
        session.pauseRun((await parseBody(request, runControlRequestSchema)).run)
        return new Response(null, { status: 204 })
      case 'POST /api/run/resume':
        session.resumeRun((await parseBody(request, runControlRequestSchema)).run)
        return new Response(null, { status: 204 })
      case 'POST /api/run/cancel':
        session.cancelRun((await parseBody(request, runControlRequestSchema)).run)
        return new Response(null, { status: 204 })
      case 'POST /api/run/waiting/remove':
        session.removeWaiting((await parseBody(request, waitingRemoveRequestSchema)).id)
        return new Response(null, { status: 204 })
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
      return Response.json(session.planItems(parseParameter(preparedSlotSchema, planItems[1])))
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
    if (!isAllowed(request, guard, request.headers.get('x-plexmo-token'))) return new Response('Forbidden', { status: 403 })
    try {
      return await route(request, url)
    } catch (error) {
      return errorResponse(error)
    }
  }
}

/**
 * One open socket per browser tab, which is how the server knows the tab is there. A socket, because
 * a browser allows only 6 HTTP/1.1 connections per host and a held request would use one up.
 */
export function createPresenceSockets(tabs: TabPresence) {
  const connections = new Map<string, TabConnection>()
  const sockets = new Map<Bun.ServerWebSocket<undefined>, TabConnection>()
  const websocket: Bun.WebSocketHandler<undefined> = {
    // a quiet tab sends nothing for as long as it is open
    idleTimeout: 0,
    open(socket) {
      const id = crypto.randomUUID()
      const tab = tabs.connected()
      connections.set(id, tab)
      sockets.set(socket, tab)
      socket.send(JSON.stringify({ connection: id }))
    },
    message() {},
    close(socket) {
      sockets.get(socket)?.disconnected()
      sockets.delete(socket)
    },
  }

  return {
    websocket,
    leave(id: string): void {
      connections.get(id)?.left()
      connections.delete(id)
    },
    extend: () => tabs.extend(),
    stop(): void {
      tabs.stop()
      for (const socket of sockets.keys()) socket.close()
    },
  }
}

type Guard = { token: string; port: number }

// The Host check stops DNS rebinding; the token stops other local web pages. A non-browser local
// client can spoof Host, then the token is the only barrier.
function isAllowed(request: Request, guard: Guard, token: string | null): boolean {
  const host = request.headers.get('host')
  return host !== null && allowedHosts(guard).includes(host) && token !== null && tokensEqual(token, guard.token)
}

/**
 * A browser cannot set headers on a WebSocket, so the token comes as its subprotocol, which Bun
 * echoes back as the accepted one. Returns nothing when the socket was opened.
 */
function upgradePresence(request: Request, server: Bun.Server<undefined>, guard: Guard): Response | undefined {
  const origin = request.headers.get('origin')
  const isAccepted =
    allowedHosts(guard).some((host) => origin === `http://${host}`) &&
    isAllowed(request, guard, request.headers.get('sec-websocket-protocol')) &&
    server.upgrade(request, { data: undefined })
  return isAccepted ? undefined : new Response('Forbidden', { status: 403 })
}

function allowedHosts({ port }: Guard): string[] {
  return [`127.0.0.1:${port}`, `localhost:${port}`]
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

/** 204 when the video has no cover to show. */
async function coverResponse(session: GuiSession, video: string | null): Promise<Response> {
  if (video === null) throw new SessionError('bad-request', 'Chýba parameter video.')
  const cover = await session.videoCover(video)
  if (cover === null) return new Response(null, { status: 204 })
  return new Response(cover.bytes, { headers: { 'content-type': cover.contentType, 'cache-control': 'no-store' } })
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
 * Answers with the HTTP error status when the plan rejects before its first event, because the
 * status line is gone once streaming starts. A later rejection becomes the stream's last event.
 */
async function streamPlan(start: (emit: (event: PlanEvent) => void, gone: AbortSignal) => Promise<void>): Promise<Response> {
  const stream = eventStream<PlanEvent>()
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
    case 'plan-changed':
    case 'removed':
      return 409
    case 'bad-request':
    case 'unknown-source':
    case 'unknown-log':
    case 'tag-not-configured':
    case 'tmdb-off':
      return 400
    case 'tmdb-failed':
      return 502
    case 'internal':
      return 500
  }
}
