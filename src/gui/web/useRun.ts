import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { cancelRun, pauseRun, resumeRun } from './api.ts'
import { hasApiCode } from './apiError.ts'
import type { FollowedRun } from './flow.ts'
import { missingRun } from './followRun.ts'
import { followRunState } from './followRunState.ts'
import { initialRunState, type RunState } from './runState.ts'

export interface RunCallbacks {
  /** Called when the run has ended, before the user closes the result. */
  onFinished: (id: string) => void
  /** Called when the connection broke for good; the run may have ended or still go on. */
  onLost: (id: string) => void
  /** Called when the run failed as a whole. */
  onError: (id: string, error: unknown) => void
  /** Called when the run was taken out of the queue elsewhere, so it never began. */
  onRemoved: () => void
}

/** {@link RunCallbacks} for every followed run, told which one it is. */
export interface FollowedRunCallbacks {
  onFinished: (run: FollowedRun, id: string) => void
  onLost: (run: FollowedRun, id: string) => void
  onError: (run: FollowedRun, id: string, error: unknown) => void
  onRemoved: (run: FollowedRun) => void
}

/** A followed run and what the user can do with it. */
export interface RunControls {
  state: RunState
  /** Why the connection broke for good, until `retry`. */
  lostMessage: string | null
  retry: () => void
  controlError: string | null
  /** A cancel is on its way or the run only saves its log, so it takes no more control. */
  isEnding: boolean
  /** The run ended before it could be joined, so its result was never seen. */
  hasEndedUnseen: boolean
  pause: () => void
  resume: () => void
  cancel: () => void
}

/** Follows the run `id` from its first event, also when it is over already; null is no run. */
export function useRun(kind: RunState['kind'], id: string | null, callbacks: RunCallbacks): RunControls {
  const latest = useRef(callbacks)
  latest.current = callbacks
  const [followed, setFollowed] = useState(id)
  const [state, setState] = useState(() => initialRunState(kind))
  const [attempt, setAttempt] = useState(0)
  const [lostMessage, setLostMessage] = useState<string | null>(null)
  const [isCancelRequested, setIsCancelRequested] = useState(false)
  const [controlError, setControlError] = useState<string | null>(null)
  const [hasEndedUnseen, setHasEndedUnseen] = useState(false)

  // reset while rendering, so the next run is never drawn with the last one's result
  if (id !== followed) {
    setFollowed(id)
    setState(initialRunState(kind))
    setAttempt(0)
    setLostMessage(null)
    setIsCancelRequested(false)
    setControlError(null)
    setHasEndedUnseen(false)
  }

  useEffect(() => {
    if (id === null) return
    let ignore = false
    // The session is idle again only when the stream has ended, so the caller's next request waits for that.
    followRunState(kind, id, (change) => {
      if (!ignore) setState(change)
    }).then(
      (end) => {
        switch (end.kind) {
          case 'finished':
            latest.current.onFinished(id)
            break
          case 'failed':
            if (!ignore) latest.current.onError(id, end.error)
            break
          case 'lost':
            if (ignore) return
            setLostMessage(end.error.message)
            latest.current.onLost(id)
            break
        }
      },
      (error: unknown) => {
        if (ignore) return
        switch (missingRun(error)) {
          case 'removed':
            latest.current.onRemoved()
            break
          case 'ended':
            latest.current.onFinished(id)
            setHasEndedUnseen(true)
            break
          case null:
            latest.current.onError(id, error)
            break
        }
      },
    )
    return () => {
      ignore = true
    }
  }, [kind, id, attempt])

  async function control(request: (run: string) => Promise<void>) {
    if (id === null) return
    setControlError(null)
    try {
      await request(id)
    } catch (error) {
      setIsCancelRequested(false)
      // the run has just ended or is already being cancelled, and its events say so
      if (!hasApiCode(error, 'wrong-state')) setControlError(errorMessage(error))
    }
  }

  return {
    state,
    lostMessage,
    retry: () => {
      setLostMessage(null)
      setAttempt(attempt + 1)
    },
    controlError,
    isEnding: isCancelRequested || state.control === 'cancelling' || state.isFinishing,
    hasEndedUnseen,
    pause: () => void control(pauseRun),
    resume: () => void control(resumeRun),
    cancel: () => {
      setIsCancelRequested(true)
      void control(cancelRun)
    },
  }
}
