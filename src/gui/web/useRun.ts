import { useEffect, useRef, useState } from 'react'
import type { AudioEdit } from '../../core/audioTracks.ts'
import { errorMessage } from '../../core/errors.ts'
import type { AudioApplyRequest, LibraryPlanRequest, PreparedSlot } from '../protocol.ts'
import { cancelRun, pauseRun, resumeRun, startApply, startAssign, startAudio, startUndo } from './api.ts'
import { hasApiCode } from './apiError.ts'
import type { FollowedRun } from './flow.ts'
import { followRunState, joinConnection, type RunConnection } from './followRunState.ts'
import { initialRunState, type RunState } from './runState.ts'

/** How a run gets on the screen: started by this page, or joined because it already runs. */
export type ApplyStart = { kind: 'start'; excludedKeys: string[] } | { kind: 'join' }

/** The run that puts an unrecognised video in the library of `tab`. */
export type AssignStart = ({ kind: 'start'; previewId: string } | { kind: 'join' }) & { tab: LibraryPlanRequest['tab'] }

/** The run that changes audio tracks of videos in the library of `tab`. */
export type AudioStart = ({ kind: 'start'; edits: AudioEdit[] } | { kind: 'join' }) & { tab: AudioApplyRequest['tab'] }

export type UndoStart = { kind: 'start'; logPath: string } | { kind: 'join' }

export type RunSpec =
  | { kind: 'apply'; slot: PreparedSlot; start: ApplyStart }
  | { kind: 'assign'; start: AssignStart }
  | { kind: 'audio'; start: AudioStart }
  | { kind: 'undo'; start: UndoStart }

export interface RunCallbacks {
  /** Called when the run has ended, before the user closes the result. */
  onFinished: () => void
  /** Called when the connection broke for good; the run may have ended or still go on. */
  onLost: () => void
  /** Called when the run did not start or failed as a whole. */
  onError: (error: unknown) => void
}

/** {@link RunCallbacks} for every followed run, told which one it is. */
export interface FollowedRunCallbacks {
  onFinished: (run: FollowedRun) => void
  onLost: (run: FollowedRun) => void
  onError: (run: FollowedRun, error: unknown) => void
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

/** Starts or joins the run of `spec` once per spec object; null is no run. */
export function useRun(spec: RunSpec | null, callbacks: RunCallbacks): RunControls {
  const latest = useRef(callbacks)
  latest.current = callbacks
  const [followed, setFollowed] = useState(spec)
  const [state, setState] = useState(() => initialRunState(eventsOf(spec)))
  const [attempt, setAttempt] = useState(0)
  const [lostMessage, setLostMessage] = useState<string | null>(null)
  const [isCancelRequested, setIsCancelRequested] = useState(false)
  const [controlError, setControlError] = useState<string | null>(null)
  const [hasEndedUnseen, setHasEndedUnseen] = useState(false)

  // reset while rendering, so the next run is never drawn with the last one's result
  if (spec !== followed) {
    setFollowed(spec)
    setState(initialRunState(eventsOf(spec)))
    setAttempt(0)
    setLostMessage(null)
    setIsCancelRequested(false)
    setControlError(null)
    setHasEndedUnseen(false)
  }

  useEffect(() => {
    if (spec === null) return
    let ignore = false
    const isJoin = attempt > 0 || spec.start.kind === 'join'
    // The session is idle again only when the stream has ended, so the caller's next request waits for that.
    followRunState(isJoin ? joinConnection(eventsOf(spec)) : startConnection(spec), (change) => {
      if (!ignore) setState(change)
    }).then(
      (end) => {
        switch (end.kind) {
          case 'finished':
            latest.current.onFinished()
            break
          case 'failed':
            if (!ignore) latest.current.onError(end.error)
            break
          case 'lost':
            if (ignore) return
            setLostMessage(end.error.message)
            latest.current.onLost()
            break
        }
      },
      (error: unknown) => {
        if (ignore) return
        if (isJoin && hasApiCode(error, 'wrong-state')) {
          // the run ended before it could be joined
          latest.current.onFinished()
          setHasEndedUnseen(true)
        } else latest.current.onError(error)
      },
    )
    return () => {
      ignore = true
    }
  }, [spec, attempt])

  async function control(request: () => Promise<void>) {
    setControlError(null)
    try {
      await request()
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

/** Assign and audio runs send the events of an apply. */
function eventsOf(spec: RunSpec | null): 'apply' | 'undo' {
  return spec?.kind === 'undo' ? 'undo' : 'apply'
}

function startConnection(run: RunSpec): RunConnection {
  switch (run.kind) {
    case 'undo': {
      const { start } = run
      if (start.kind === 'join') return joinConnection('undo')
      return { kind: 'undo', connect: (onEvent) => startUndo(start.logPath, onEvent) }
    }
    case 'assign': {
      const { start } = run
      if (start.kind === 'join') return joinConnection('apply')
      return { kind: 'apply', connect: (onEvent) => startAssign(start.previewId, onEvent) }
    }
    case 'audio': {
      const { start } = run
      if (start.kind === 'join') return joinConnection('apply')
      return { kind: 'apply', connect: (onEvent) => startAudio({ tab: start.tab, edits: start.edits }, onEvent) }
    }
    case 'apply': {
      const { slot, start } = run
      if (start.kind === 'join') return joinConnection('apply')
      return { kind: 'apply', connect: (onEvent) => startApply(slot, start.excludedKeys, onEvent) }
    }
  }
}
