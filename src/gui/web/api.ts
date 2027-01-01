import type { z } from 'zod'
import type { ConfigDraft } from '../../core/configFields.ts'
import type { Assignment, TmdbTitle } from '../../core/assignPlan.ts'
import type { PlanItemDetail } from '../../core/planDetail.ts'
import type { LibraryScanResult, MovieNode, ShowNode, UnmatchedNode } from '../../core/library/libraryTypes.ts'
import type { VideoTags } from '../../core/library/videoTags.ts'
import {
  applyEventSchema,
  assignPreviewSchema,
  configSaveResultSchema,
  configStateSchema,
  errorMessageSchema,
  libraryScanSchemas,
  nfoTextSchema,
  planEventSchema,
  planItemDetailSchema,
  planItemsSchema,
  presenceSchema,
  processDetailSchema,
  processEntrySchema,
  readEvents,
  startedRunSchema,
  statusSchema,
  tmdbTitlesSchema,
  undoEventSchema,
  undoPreviewSchema,
  videoTagsSchema,
  type ActiveRun,
  type ApplyRequest,
  type AssignPreview,
  type AssignSearchRequest,
  type AudioApplyRequest,
  type ConfigSaveResult,
  type ConfigState,
  type LibraryPlanRequest,
  type LibraryScan,
  type LibraryTab,
  type PlanEvent,
  type PlanItems,
  type PlanSlot,
  type PreparedSlot,
  type StartedRun,
  type Status,
  type UndoPreview,
} from '../protocol.ts'
import type { ProcessDetail, ProcessEntry } from '../../core/runHistory.ts'
import { ApiError, hasApiCode } from './apiError.ts'
import type { Connect } from './followRun.ts'

const token = new URLSearchParams(location.search).get('t')

export async function getStatus(): Promise<Status> {
  return statusSchema.parse(await (await request('GET', '/api/status')).json())
}

export async function getConfig(): Promise<ConfigState> {
  return configStateSchema.parse(await (await request('GET', '/api/config')).json())
}

export async function saveConfig(draft: ConfigDraft): Promise<ConfigSaveResult> {
  return configSaveResultSchema.parse(await (await request('PUT', '/api/config', draft)).json())
}

export async function startInboxPlan(refresh: boolean, onEvent: (event: PlanEvent) => void): Promise<void> {
  await stream('POST', '/api/plan', { refresh }, planEventSchema, onEvent)
}

export async function startLibraryPlan(plan: LibraryPlanRequest, onEvent: (event: PlanEvent) => void): Promise<void> {
  await stream('POST', '/api/library/plan', plan, planEventSchema, onEvent)
}

export async function fetchPlanItems(slot: PreparedSlot): Promise<PlanItems> {
  return planItemsSchema.parse(await (await request('GET', `/api/plan/${slot}/items`)).json())
}

export async function closePlan(slot: PlanSlot): Promise<void> {
  await request('POST', '/api/plan/close', { slot })
}

/** Puts the run of the plan under review in the queue, as do {@link startAssign}, {@link startAudio} and {@link startUndo}. */
export async function startApply(plan: ApplyRequest): Promise<StartedRun> {
  return startRun('/api/apply', plan)
}

export async function fetchPlanDetail(slot: PreparedSlot, source: string): Promise<PlanItemDetail> {
  return planItemDetailSchema.parse(await (await request('POST', '/api/plan/detail', { slot, source })).json())
}

export async function searchTmdb(search: AssignSearchRequest, signal: AbortSignal): Promise<TmdbTitle[]> {
  return tmdbTitlesSchema.parse(await (await request('POST', '/api/assign/search', search, { signal })).json())
}

export async function previewAssign(assignment: Assignment, signal: AbortSignal): Promise<AssignPreview> {
  return assignPreviewSchema.parse(await (await request('POST', '/api/assign/preview', { assignment }, { signal })).json())
}

/** Runs the plan of the preview; refused with `wrong-state` once that preview is out of date. */
export async function startAssign(previewId: string): Promise<StartedRun> {
  return startRun('/api/assign/apply', { previewId })
}

export async function startAudio(audio: AudioApplyRequest): Promise<StartedRun> {
  return startRun('/api/audio/apply', audio)
}

export async function scanLibrary(tab: 'movies'): Promise<LibraryScanResult<MovieNode>>
export async function scanLibrary(tab: 'shows'): Promise<LibraryScanResult<ShowNode>>
export async function scanLibrary(tab: 'unmatched'): Promise<LibraryScanResult<UnmatchedNode>>
export async function scanLibrary(tab: LibraryTab): Promise<LibraryScan> {
  return libraryScanSchemas[tab].parse(await (await request('GET', `/api/library/${tab}`)).json())
}

/** The browser cannot send the token header from an img tag, so the image comes through fetch as a blob URL. */
export async function fetchImageBlobUrl(path: string): Promise<string> {
  const response = await request('GET', `/api/library/image?path=${encodeURIComponent(path)}`)
  return URL.createObjectURL(await response.blob())
}

export async function fetchVideoTags(video: string, signal: AbortSignal): Promise<VideoTags> {
  return videoTagsSchema.parse(await (await request('POST', '/api/library/tags', { video }, { signal })).json())
}

export async function fetchNfoText(path: string, signal: AbortSignal): Promise<string> {
  return nfoTextSchema.parse(await (await request('POST', '/api/library/nfo', { path }, { signal })).json()).text
}

/** The cover as a blob URL the caller revokes; null when the video has none. */
export async function fetchVideoCover(video: string, signal: AbortSignal): Promise<string | null> {
  const response = await request('GET', `/api/library/cover?video=${encodeURIComponent(video)}`, undefined, { signal })
  return response.status === 204 ? null : URL.createObjectURL(await response.blob())
}

export async function clearTmdbCache(): Promise<void> {
  await request('DELETE', '/api/tmdb-cache')
}

export async function fetchProcesses(): Promise<ProcessEntry[]> {
  return processEntrySchema.array().parse(await (await request('GET', '/api/processes')).json())
}

export async function fetchProcessDetail(logPath: string): Promise<ProcessDetail> {
  return processDetailSchema.parse(await (await request('POST', '/api/processes/detail', { logPath })).json())
}

export async function previewUndo(logPath: string): Promise<UndoPreview> {
  return undoPreviewSchema.parse(await (await request('POST', '/api/undo/preview', { logPath })).json())
}

export async function startUndo(logPath: string): Promise<StartedRun> {
  return startRun('/api/undo/apply', { logPath })
}

/** Takes a run out of the queue before it begins, or dismisses one that could not begin. */
export async function removeWaitingRun(id: string): Promise<void> {
  await request('POST', '/api/run/waiting/remove', { id })
}

const joinRun =
  <E>(schema: z.ZodType<E>) =>
  (run: string): Connect<E> =>
  (onEvent) =>
    stream('GET', `/api/run/events?run=${encodeURIComponent(run)}`, undefined, schema, onEvent)

/** Each joins one run, also one that has ended not long ago, and gets its events from the start; the caller knows which kind it is. */
export const joinPlanning = joinRun(planEventSchema)
export const joinApply = joinRun(applyEventSchema)
export const joinUndo = joinRun(undoEventSchema)

/** Whether the server is still busy with a run that `isSame` recognizes; a server that is gone runs nothing. */
export async function isRunActive(isSame: (run: ActiveRun) => boolean): Promise<boolean> {
  try {
    const { activeRun } = await getStatus()
    return activeRun !== null && isSame(activeRun)
  } catch (error) {
    if (hasApiCode(error, 'network')) return false
    throw error
  }
}

export async function pauseRun(run: string): Promise<void> {
  await request('POST', '/api/run/pause', { run })
}

export async function resumeRun(run: string): Promise<void> {
  await request('POST', '/api/run/resume', { run })
}

export async function cancelRun(run: string): Promise<void> {
  await request('POST', '/api/run/cancel', { run })
}

/** Holds the tab's presence socket open; resolves when it closes, be it refused, cut or aborted. */
export function followPresence(signal: AbortSignal, onConnected: (connection: string) => void): Promise<void> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`ws://${location.host}/api/presence`, token === null ? [] : token)
    socket.addEventListener('message', (event) => {
      onConnected(presenceSchema.parse(JSON.parse(String(event.data))).connection)
    })
    socket.addEventListener('close', () => resolve())
    signal.addEventListener('abort', () => socket.close())
  })
}

/** The tab's goodbye; `keepalive` lets it leave while the page is going away. */
export async function leavePresence(connection: string): Promise<void> {
  await request('POST', '/api/presence/leave', { connection }, { keepalive: true })
}

export async function quit(): Promise<void> {
  await request('POST', '/api/quit')
}

async function startRun(path: string, body: unknown): Promise<StartedRun> {
  return startedRunSchema.parse(await (await request('POST', path, body)).json())
}

async function stream<E>(
  method: 'GET' | 'POST',
  path: string,
  body: unknown,
  schema: z.ZodType<E>,
  onEvent: (event: E) => void,
): Promise<void> {
  const response = await request(method, path, body)
  if (response.body === null) throw new ApiError('network', response.status, 'Server neposlal žiadne dáta.')
  for await (const event of readUntilCut(response.body, schema)) onEvent(event)
}

async function* readUntilCut<E>(body: ReadableStream<Uint8Array>, schema: z.ZodType<E>): AsyncGenerator<E> {
  try {
    yield* readEvents(body, schema)
  } catch (error) {
    // fetch reports a body cut off in the middle as a TypeError
    if (!(error instanceof TypeError)) throw error
    throw new ApiError('network', 0, 'Spojenie so serverom sa prerušilo.', { cause: error })
  }
}

async function request(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  options?: Pick<RequestInit, 'keepalive' | 'signal'>,
): Promise<Response> {
  const headers: Record<string, string> = { 'X-Plexmo-Token': token ?? '' }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  let response: Response
  try {
    response = await fetch(path, { ...options, method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  } catch (error) {
    options?.signal?.throwIfAborted()
    throw new ApiError('network', 0, 'Server neodpovedá.', { cause: error })
  }
  if (!response.ok) throw await toApiError(response)
  return response
}

async function toApiError(response: Response): Promise<ApiError> {
  if (response.status === 403) {
    return new ApiError('forbidden', 403, 'Prístup zamietnutý. Zavri túto kartu a spusti program znova.')
  }
  const parsed = errorMessageSchema.safeParse(await response.json().catch(() => null))
  if (parsed.success) return new ApiError(parsed.data.code, response.status, parsed.data.message)
  return new ApiError('internal', response.status, `Server odpovedal chybou ${response.status}.`)
}
