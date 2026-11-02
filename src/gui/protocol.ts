import { z } from 'zod'
import type { ConfigDraft } from '../core/configFields.ts'
import type { PlanAction, PlanRow, PlanStatus, RunMode } from '../core/types.ts'
import type { UndoRow } from '../core/undoPlan.ts'

const planStatusSchema = z.enum([
  'Planned', 'Skipped', 'NeedsReview', 'AlreadyCorrect', 'Conflict', 'Moved', 'Failed', 'Removed', 'Written',
] as const satisfies readonly PlanStatus[])

const planActionSchema = z.enum([
  'Move', 'MoveSidecar', 'MoveUnmatched', 'Skip', 'Review', 'None', 'RemoveDirectory', 'WriteTags', 'WriteNfo', 'SaveArtwork',
] as const satisfies readonly PlanAction[])

const runModeSchema = z.enum(['Preview', 'Apply', 'Tag'] as const satisfies readonly RunMode[])

/** Display fields of a plan row; the browser never sees the metadata payload. */
export const planRowViewSchema = z.object({
  action: planActionSchema,
  mediaType: z.enum(['Movie', 'MovieExtra', 'TV', 'Unknown', 'Sidecar', 'Directory'] as const satisfies readonly PlanRow['mediaType'][]),
  source: z.string(),
  destination: z.string(),
  status: planStatusSchema,
  confidence: z.enum(['High', 'Medium', 'Low', ''] as const satisfies readonly PlanRow['confidence'][]),
  reason: z.string(),
})
export type PlanRowView = z.infer<typeof planRowViewSchema>

/** One reversible step of an undo run. */
export const undoRowSchema = z.object({
  kind: z.enum(['move', 'delete']),
  source: z.string(),
  destination: z.string(),
  status: z.enum(['Pending', 'Skipped', 'Conflict', 'Moved', 'Deleted', 'Failed']),
  reason: z.string(),
}) satisfies z.ZodType<UndoRow>

/** Editable organizer settings as the browser sends and receives them. */
export const configDraftSchema = z.object({
  sourcePath: z.string(),
  moviesPath: z.string(),
  tvShowsPath: z.string(),
  unmatchedPath: z.string(),
  logsPath: z.string(),
  contentType: z.enum(['Auto', 'Movies', 'TV']),
  includeSidecars: z.boolean(),
  includeExactArtworkSidecars: z.boolean(),
  keepQualityTags: z.boolean(),
  skipSamples: z.boolean(),
  minimumVideoSizeMB: z.number(),
  moveUnmatched: z.boolean(),
  removeEmptyFolders: z.boolean(),
  enableOnlineLookup: z.boolean(),
  tmdbApiKey: z.string(),
  tmdbCachePath: z.string(),
  writeFileTags: z.boolean(),
  writeNfo: z.boolean(),
  downloadArtwork: z.boolean(),
  embedCoverArt: z.boolean(),
  mkvToolNixPath: z.string(),
}) satisfies z.ZodType<ConfigDraft>

export const planRequestSchema = z.object({ mode: runModeSchema })
export type PlanRequest = z.infer<typeof planRequestSchema>

export const applyRequestSchema = z.object({ excludedSources: z.array(z.string()) })
export type ApplyRequest = z.infer<typeof applyRequestSchema>

export const undoPreviewRequestSchema = z.object({ logPath: z.string() })
export type UndoPreviewRequest = z.infer<typeof undoPreviewRequestSchema>

export const errorCodeSchema = z.enum([
  'busy', 'wrong-state', 'config-missing', 'tag-not-configured', 'bad-request', 'unknown-source', 'unknown-log', 'internal',
])
export type ErrorCode = z.infer<typeof errorCodeSchema>

/** Failure sent as an HTTP body or as the last member of a stream. */
export const errorMessageSchema = z.object({ type: z.literal('error'), code: errorCodeSchema, message: z.string() })
export type ErrorMessage = z.infer<typeof errorMessageSchema>

const planSummarySchema = z.array(z.tuple([planStatusSchema, z.number()]))

export const planEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('progress'), done: z.number(), total: z.number() }),
  z.object({ type: z.literal('plan'), mode: runModeSchema, rows: z.array(planRowViewSchema), summary: planSummarySchema }),
  errorMessageSchema,
])
export type PlanEvent = z.infer<typeof planEventSchema>

export const applyEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('row'), index: z.number(), total: z.number(), row: planRowViewSchema }),
  z.object({ type: z.literal('done'), logPath: z.string(), summary: planSummarySchema }),
  errorMessageSchema,
])
export type ApplyEvent = z.infer<typeof applyEventSchema>

export const undoEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('row'), index: z.number(), total: z.number(), row: undoRowSchema }),
  z.object({
    type: z.literal('done'),
    summary: z.object({ moved: z.number(), deleted: z.number(), skipped: z.number(), conflicts: z.number() }),
  }),
  errorMessageSchema,
])
export type UndoEvent = z.infer<typeof undoEventSchema>

export const undoPreviewSchema = z.object({
  logPath: z.string(),
  rows: z.array(undoRowSchema),
  moves: z.number(),
  deletes: z.number(),
  retainedTagWrites: z.number(),
})
export type UndoPreview = z.infer<typeof undoPreviewSchema>

export const runLogEntrySchema = z.object({ path: z.string(), label: z.string() })
export type RunLogEntry = z.infer<typeof runLogEntrySchema>

export const configStateSchema = z.object({ exists: z.boolean(), draft: configDraftSchema })
export type ConfigState = z.infer<typeof configStateSchema>

export function toPlanRowView(row: PlanRow): PlanRowView {
  return {
    action: row.action,
    mediaType: row.mediaType,
    source: row.source,
    destination: row.destination,
    status: row.status,
    confidence: row.confidence,
    reason: row.reason,
  }
}

export function encodeEvent(event: PlanEvent | ApplyEvent | UndoEvent): string {
  return `${JSON.stringify(event)}\n`
}

/** Yields each NDJSON line of the stream parsed with the schema; a line the schema rejects throws. */
export async function* readEvents<T>(stream: ReadableStream<Uint8Array>, schema: z.ZodType<T>): AsyncGenerator<T> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      buffered += decoder.decode(value, { stream: !done })
      const lines = buffered.split('\n')
      buffered = lines.pop() ?? ''
      for (const line of lines) if (line !== '') yield schema.parse(JSON.parse(line))
      if (done) break
    }
    if (buffered !== '') yield schema.parse(JSON.parse(buffered))
  } finally {
    reader.releaseLock()
  }
}
