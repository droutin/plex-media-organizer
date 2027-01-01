import { cancelRun, pauseRun, resumeRun } from './api.ts'
import { hasApiCode } from './apiError.ts'

/** Pauses, resumes and cancels the plan in preparation; before its first event, with `runId` null, there is nothing to steer yet. */
export function planControls(runId: string | null, onError: (error: unknown) => void): Record<'pause' | 'resume' | 'cancel', () => void> {
  const send = (request: (id: string) => Promise<void>) => () => {
    if (runId === null) return
    request(runId).catch((error: unknown) => {
      // a plan that has just finished takes no more control
      if (!hasApiCode(error, 'wrong-state')) onError(error)
    })
  }
  return { pause: send(pauseRun), resume: send(resumeRun), cancel: send(cancelRun) }
}
