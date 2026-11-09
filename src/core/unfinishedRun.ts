import { z } from 'zod'

// Node-free on purpose: the browser bundle validates /api/status with these schemas too.

/**
 * A run the crash log follows. `kind: 'undo'` is a Vrátiť beh run: its `logPath` is the log it undoes,
 * which does not show what the undo itself already did.
 */
export const crashLogRunSchema = z.object({
  kind: z.enum(['run', 'undo']),
  label: z.string(),
  runId: z.string(),
  total: z.number(),
  logPath: z.string(),
})
export type CrashLogRun = z.infer<typeof crashLogRunSchema>

/** A run that started and never reached its end, read back from its marker file. */
export const unfinishedRunSchema = crashLogRunSchema.extend({ startedAt: z.string() })
export type UnfinishedRun = z.infer<typeof unfinishedRunSchema>
