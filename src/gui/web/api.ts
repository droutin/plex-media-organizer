import type { z } from 'zod'
import type { ConfigDraft } from '../../core/configFields.ts'
import type { PlanItemDetail } from '../../core/planDetail.ts'
import type { RunMode } from '../../core/types.ts'
import {
  applyEventSchema,
  configStateSchema,
  errorMessageSchema,
  planEventSchema,
  planItemDetailSchema,
  readEvents,
  runLogEntrySchema,
  statusSchema,
  undoEventSchema,
  undoPreviewSchema,
  type ApplyEvent,
  type ConfigState,
  type ErrorCode,
  type ErrorMessage,
  type PlanEvent,
  type RunLogEntry,
  type Status,
  type UndoEvent,
  type UndoPreview,
} from '../protocol.ts'

const token = new URLSearchParams(location.search).get('t')

/** A failed API call; `forbidden` and `network` never come from the server's error body. */
export class ApiError extends Error {
  readonly code: ErrorCode | 'forbidden' | 'network'
  readonly status: number

  constructor(code: ApiError['code'], status: number, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

/** Turns the error member of a stream into the exception the caller's catch handles. */
export function streamError(event: ErrorMessage): ApiError {
  return new ApiError(event.code, 200, event.message)
}

export async function getStatus(): Promise<Status> {
  return statusSchema.parse(await (await request('GET', '/api/status')).json())
}

export async function getConfig(): Promise<ConfigState> {
  return configStateSchema.parse(await (await request('GET', '/api/config')).json())
}

export async function saveConfig(draft: ConfigDraft): Promise<void> {
  await request('PUT', '/api/config', draft)
}

export async function startPlan(mode: RunMode, onEvent: (event: PlanEvent) => void): Promise<void> {
  await stream('/api/plan', { mode }, planEventSchema, onEvent)
}

export async function closePlan(): Promise<void> {
  await request('POST', '/api/plan/close')
}

export async function startApply(excludedSources: string[], onEvent: (event: ApplyEvent) => void): Promise<void> {
  await stream('/api/apply', { excludedSources }, applyEventSchema, onEvent)
}

export async function fetchPlanDetail(source: string): Promise<PlanItemDetail> {
  return planItemDetailSchema.parse(await (await request('POST', '/api/plan/detail', { source })).json())
}

export async function getUndoLogs(): Promise<RunLogEntry[]> {
  return runLogEntrySchema.array().parse(await (await request('GET', '/api/undo/logs')).json())
}

export async function previewUndo(logPath: string): Promise<UndoPreview> {
  return undoPreviewSchema.parse(await (await request('POST', '/api/undo/preview', { logPath })).json())
}

export async function startUndo(onEvent: (event: UndoEvent) => void): Promise<void> {
  await stream('/api/undo/apply', undefined, undoEventSchema, onEvent)
}

export async function quit(): Promise<void> {
  await request('POST', '/api/quit')
}

async function stream<E>(path: string, body: unknown, schema: z.ZodType<E>, onEvent: (event: E) => void): Promise<void> {
  const response = await request('POST', path, body)
  if (response.body === null) throw new ApiError('network', response.status, 'Server neposlal žiadne dáta.')
  for await (const event of readEvents(response.body, schema)) onEvent(event)
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { 'X-Plexorg-Token': token ?? '' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch (error) {
    throw new ApiError('network', 0, 'Server neodpovedá.', { cause: error })
  }
  if (!response.ok) throw await toApiError(response)
  return response
}

async function toApiError(response: Response): Promise<ApiError> {
  if (response.status === 403) {
    return new ApiError('forbidden', 403, 'Prístup zamietnutý. Otvor aplikáciu cez odkaz, ktorý vypísal server.')
  }
  const parsed = errorMessageSchema.safeParse(await response.json().catch(() => null))
  if (parsed.success) return new ApiError(parsed.data.code, response.status, parsed.data.message)
  return new ApiError('internal', response.status, `Server odpovedal chybou ${response.status}.`)
}
