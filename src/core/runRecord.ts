import { z } from 'zod'

// Node-free on purpose: the browser validates the process list with these schemas too.

/** What is known about a run from its first moment. */
export const runStartSchema = z.object({
  startedAt: z.iso.datetime(),
  videosTotal: z.number(),
  leftOut: z.number(),
  review: z.number(),
})
export type RunStart = z.infer<typeof runStartSchema>

const runEndSchema = runStartSchema.extend({ endedAt: z.iso.datetime(), videosFinished: z.number(), failedSteps: z.number() })

export const doneRunSchema = runEndSchema.extend({ kind: z.literal('done') })
export const stoppedRunSchema = runEndSchema.extend({ kind: z.literal('stopped') })
export const crashedRunSchema = runStartSchema.extend({ kind: z.literal('crashed'), endedAt: z.iso.datetime(), error: z.string() })

/** How far an apply or tag run got; `running` on a run nothing is running means it was cut short. */
export const runInfoSchema = z.discriminatedUnion('kind', [
  runStartSchema.extend({ kind: z.literal('running') }),
  doneRunSchema,
  stoppedRunSchema,
  crashedRunSchema,
])
export type RunInfo = z.infer<typeof runInfoSchema>

export const undoSummarySchema = z.object({
  moved: z.number(),
  deleted: z.number(),
  restored: z.number(),
  skipped: z.number(),
  conflicts: z.number(),
})
export type UndoSummary = z.infer<typeof undoSummarySchema>

export const undoProblemSchema = z.object({ path: z.string(), reason: z.string() })
export type UndoProblem = z.infer<typeof undoProblemSchema>

export const runningUndoSchema = z.object({ kind: z.literal('running'), startedAt: z.iso.datetime() })
export const doneUndoSchema = z.object({
  kind: z.literal('done'),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  isStopped: z.boolean(),
  summary: undoSummarySchema,
  problems: z.array(undoProblemSchema),
})
export const crashedUndoSchema = z.object({
  kind: z.literal('crashed'),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime(),
  error: z.string(),
})

export const undoInfoSchema = z.discriminatedUnion('kind', [runningUndoSchema, doneUndoSchema, crashedUndoSchema])
export type UndoInfo = z.infer<typeof undoInfoSchema>

/** The JSON file next to a run log; `run` is null when an undo made the record: the run is of an older version or its record was damaged. */
export const runRecordSchema = z.object({
  run: runInfoSchema.nullable(),
  undo: undoInfoSchema.nullable(),
  /** The steps all undos of the run have finished; the next undo leaves them out. */
  undoneSteps: z.array(z.string()),
})
export type RunRecord = z.infer<typeof runRecordSchema>
