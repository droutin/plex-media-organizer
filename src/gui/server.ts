import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { errorMessage } from '../core/errors.ts'
import type { CrashLog } from '../core/crashLog.ts'
import { createMetadataWriter } from '../core/metadata/metadataWriter.ts'
import {
  applyRequestSchema,
  configDraftSchema,
  encodeEvent,
  planDetailRequestSchema,
  planRequestSchema,
  undoPreviewRequestSchema,
  type ApplyEvent,
  type ErrorCode,
  type ErrorMessage,
  type PlanEvent,
  type UndoEvent,
} from './protocol.ts'
import { GuiSession, SessionError } from './session.ts'
import indexPage from './web/index.html'

export async function startGuiServer(options: {
  configPath: string
  crashLog: CrashLog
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
  const handler = createGuiFetchHandler(session, { token, port: server.port })

  return {
    url: `http://127.0.0.1:${server.port}/?t=${token}`,
    // Graceful: the 202 answer to /api/quit is still in flight when the launcher stops the server.
    stop: () => server.stop(),
    requestQuit: () => session.requestQuit(),
    quitRequested: quit.promise,
  }
}

export function createGuiFetchHandler(
  session: GuiSession,
  guard: { token: string; port: number },
): (request: Request) => Promise<Response> {
  const allowedHosts = [`127.0.0.1:${guard.port}`, `localhost:${guard.port}`]

  // The Host check stops DNS rebinding; the token stops other local web pages. A non-browser local
  // client can spoof Host, then the token is the only barrier.
  function isAllowed(request: Request): boolean {
    const host = request.headers.get('host')
    const token = request.headers.get('x-plexorg-token')
    return host !== null && allowedHosts.includes(host) && token !== null && tokensEqual(token, guard.token)
  }

  async function route(request: Request, pathname: string): Promise<Response> {
    switch (`${request.method} ${pathname}`) {
      case 'GET /api/status':
        return Response.json(session.status())
      case 'GET /api/config':
        return Response.json(session.configState())
      case 'PUT /api/config':
        await session.saveConfig(await parseBody(request, configDraftSchema))
        return new Response(null, { status: 204 })
      case 'POST /api/plan': {
        const { mode } = await parseBody(request, planRequestSchema)
        return streamRun<PlanEvent>((emit) => session.buildPlan(mode, emit))
      }
      case 'POST /api/plan/close':
        return Response.json({ result: await session.closePlan() })
      case 'POST /api/plan/detail': {
        const { source } = await parseBody(request, planDetailRequestSchema)
        return Response.json(session.planDetail(source))
      }
      case 'POST /api/apply': {
        const { excludedSources } = await parseBody(request, applyRequestSchema)
        return streamRun<ApplyEvent>((emit) => session.apply(excludedSources, emit))
      }
      case 'GET /api/undo/logs':
        return Response.json(await session.undoLogs())
      case 'POST /api/undo/preview': {
        const { logPath } = await parseBody(request, undoPreviewRequestSchema)
        return Response.json(await session.previewUndo(logPath))
      }
      case 'POST /api/undo/apply':
        return streamRun<UndoEvent>((emit) => session.applyUndo(emit))
      case 'POST /api/quit':
        session.requestQuit().catch((error: unknown) => console.error(error))
        return new Response(null, { status: 202 })
      default:
        return new Response('Not found', { status: 404 })
    }
  }

  return async (request) => {
    const { pathname } = new URL(request.url)
    if (!pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    if (!isAllowed(request)) return new Response('Forbidden', { status: 403 })
    try {
      return await route(request, pathname)
    } catch (error) {
      return errorResponse(error)
    }
  }
}

function tokensEqual(received: string, expected: string): boolean {
  const receivedBytes = Buffer.from(received)
  const expectedBytes = Buffer.from(expected)
  return receivedBytes.length === expectedBytes.length && timingSafeEqual(receivedBytes, expectedBytes)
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
async function streamRun<E extends PlanEvent | ApplyEvent | UndoEvent>(
  start: (emit: (event: E) => void) => Promise<void>,
): Promise<Response> {
  const encoder = new TextEncoder()
  const buffered: E[] = []
  const firstEvent = Promise.withResolvers<undefined>()
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null
  let cancelled = false

  const emit = (event: E): void => {
    if (controller === null) {
      buffered.push(event)
      firstEvent.resolve(undefined)
      return
    }
    controller.enqueue(encoder.encode(encodeEvent(event)))
  }

  const settled = start(emit).then(
    () => undefined,
    (error: unknown) => ({ error }),
  )
  const rejected = await Promise.race([settled, firstEvent.promise])
  if (rejected !== undefined) return errorResponse(rejected.error)

  const stream = new ReadableStream<Uint8Array>({
    start(streamController) {
      for (const event of buffered) streamController.enqueue(encoder.encode(encodeEvent(event)))
      controller = streamController
      void settled.then((failure) => {
        if (cancelled) return
        if (failure !== undefined) streamController.enqueue(encoder.encode(encodeEvent(toErrorMessage(failure.error))))
        streamController.close()
      })
    },
    cancel() {
      cancelled = true
      console.warn('Klient zrušil stream, beh pokračuje bez neho.')
    },
  })
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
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
