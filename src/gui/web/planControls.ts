import { cancelRun, pauseRun, resumeRun } from './api.ts'
import { hasApiCode } from './apiError.ts'

/** Pauses, resumes and cancels the plan in preparation. */
export function planControls(onError: (error: unknown) => void): Record<'pause' | 'resume' | 'cancel', () => void> {
  const send = (request: () => Promise<void>) => () => {
    request().catch((error: unknown) => {
      // a plan that has just finished takes no more control
      if (!hasApiCode(error, 'wrong-state')) onError(error)
    })
  }
  return { pause: send(pauseRun), resume: send(resumeRun), cancel: send(cancelRun) }
}
