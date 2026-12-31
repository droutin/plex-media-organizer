import type { RunEvent } from '../protocol.ts'
import { ApiError, hasApiCode, streamError } from './apiError.ts'

/** Opens a stream of run events; resolves when the server closes it. */
export type Connect<E> = (onEvent: (event: E) => void) => Promise<void>

/** How following a run ended; after `lost` the run may still be going on. */
export type RunEnd = { kind: 'finished' } | { kind: 'failed'; error: ApiError } | { kind: 'lost'; error: ApiError }

export const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const REJOIN_DELAY_MS = 2000
const MAX_REJOINS = 5

/**
 * Follows a run to its last event and joins it again when the connection breaks. Every connection replays
 * the run from its start, so `onConnect` must reset what the events built. Rejects when the server refuses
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
  let connect = run.connect
  for (let rejoins = 0; ; rejoins += 1) {
    run.onConnect()
    const end = await readToEnd(connect, run.onEvent, rejoins > 0)
    if (end !== null) return end
    if (rejoins === MAX_REJOINS || !(await run.isActive())) {
      return { kind: 'lost', error: new ApiError('network', 0, 'Spojenie s behom sa prerušilo.') }
    }
    await run.wait(REJOIN_DELAY_MS)
    connect = run.join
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
