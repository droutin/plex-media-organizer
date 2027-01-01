import type { RunEvent } from '../protocol.ts'
import { ApiError, hasApiCode, streamError } from './apiError.ts'

/** Opens a stream of run events; resolves when the server closes it. */
export type Connect<E> = (onEvent: (event: E) => void) => Promise<void>

/** How following a run ended; after `lost` the run may still be going on. */
export type RunEnd = { kind: 'finished' } | { kind: 'failed'; error: ApiError } | { kind: 'lost'; error: ApiError }

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// starting guesses, not measured; they cover a cut stream while the server still answers, a server that does not ends in `lost` at once
const REJOIN_DELAY_MS = 2000
const MAX_REJOINS = 5

/**
 * Follows a run to its last event and joins it again when the connection breaks; it gives up after
 * MAX_REJOINS joins in a row that got no further than the connections before them. Every connection replays
 * the run from its start, so `onConnect` must reset what the replay adds up again. Rejects when the server refuses
 * the first request.
 */
export async function followToEnd<E extends RunEvent>(run: {
  connect: Connect<E>
  join: Connect<E>
  isActive: () => Promise<boolean>
  onConnect: () => void
  onEvent: (event: E) => void
  wait: (ms: number) => Promise<void>
}): Promise<RunEnd> {
  let furthest = 0
  let failures = 0
  for (let isRejoin = false; ; isRejoin = true) {
    let reached = 0
    run.onConnect()
    const onEvent = (event: E) => {
      reached = Math.max(reached, positionOf(event))
      run.onEvent(event)
    }
    const end = await readToEnd(isRejoin ? run.join : run.connect, onEvent, isRejoin)
    if (end !== null) return end
    // a replay alone proves nothing: a server that accepts and drops at once sends it too
    if (reached > furthest) failures = 0
    furthest = Math.max(furthest, reached)
    failures += 1
    if (failures > MAX_REJOINS || !(await run.isActive())) {
      return { kind: 'lost', error: new ApiError('network', 0, 'Spojenie s behom sa prerušilo.') }
    }
    await run.wait(REJOIN_DELAY_MS)
  }
}

/** How the run the server finishes before it quits has ended; `lost` only when it may still be going on. */
export async function waitForRunEnd(run: { follow: () => Promise<RunEnd>; isActive: () => Promise<boolean> }): Promise<RunEnd> {
  try {
    const end = await run.follow()
    return end.kind === 'lost' && !(await run.isActive()) ? { kind: 'finished' } : end
  } catch (error) {
    // the server is gone, or the run ended before it could be joined
    if (hasApiCode(error, 'network') || hasApiCode(error, 'wrong-state')) return { kind: 'finished' }
    throw error
  }
}

/** Why there is no run to follow: taken out of the queue before it began, or over and no longer kept; null for any other failure. */
export function missingRun(error: unknown): 'removed' | 'ended' | null {
  if (hasApiCode(error, 'removed')) return 'removed'
  return hasApiCode(error, 'wrong-state') ? 'ended' : null
}

/** How many steps or titles of the run an event says are done. */
function positionOf(event: RunEvent): number {
  switch (event.type) {
    case 'row':
      return event.index + 1
    case 'step':
      return event.index
    case 'progress':
      return event.done
    case 'started':
    case 'activity':
    case 'control':
    case 'finishing':
    case 'done':
    case 'plan':
    case 'cancelled':
    case 'error':
      return 0
  }
}

async function readToEnd<E extends RunEvent>(
  connect: Connect<E>,
  onEvent: (event: E) => void,
  isRejoin: boolean,
): Promise<RunEnd | null> {
  const ends: RunEnd[] = []
  try {
    await connect((event) => {
      switch (event.type) {
        case 'error':
          ends.push({ kind: 'failed', error: streamError(event) })
          break
        case 'done':
        case 'plan':
        case 'cancelled':
          ends.push({ kind: 'finished' })
          break
        case 'progress':
        case 'started':
        case 'step':
        case 'activity':
        case 'row':
        case 'control':
        case 'finishing':
          break
      }
      onEvent(event)
    })
  } catch (error) {
    // a run that ended before it could be joined again left its result unseen
    const isLost = hasApiCode(error, 'network') || (isRejoin && hasApiCode(error, 'wrong-state'))
    if (ends.length === 0 && !isLost) throw error
  }
  return ends[0] ?? null
}
