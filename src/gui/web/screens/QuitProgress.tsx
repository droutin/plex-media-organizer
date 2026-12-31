import { useEffect, useRef, useState } from 'react'
import { getStatus, isRunActive, joinPlanning, quit } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { delay, followToEnd } from '../followRun.ts'
import { followRunState, joinConnection } from '../followRunState.ts'
import { initialRunState, type RunState } from '../runState.ts'

export interface QuitProgressProps {
  /** Called when nothing runs any more or the server is gone. */
  onClosed: () => void
  /** The connection to the finishing run broke, so its end cannot be confirmed. */
  onLost: () => void
  /** Called when the server refused to quit. */
  onError: (error: unknown) => void
}

/** Asks the server to quit and stays until the run it is finishing has ended. */
export function QuitProgress(props: QuitProgressProps) {
  const [run, setRun] = useState<RunState | null>(null)
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    quit().then(
      () =>
        finishRun((change) => setRun((current) => change(current ?? initialRunState('apply')))).then(
          (isOver) => (isOver ? latest.current.onClosed() : latest.current.onLost()),
          (error: unknown) => latest.current.onError(error),
        ),
      (error: unknown) => latest.current.onError(error),
    )
  }, [])

  return (
    <section className="card">
      <h2>Ukončenie programu</h2>
      {run === null ? (
        <BusyBar label="Ukončujem program…" />
      ) : (
        <>
          <p>{run.kind === 'undo' ? 'Dokončujem aktuálny krok, potom sa program ukončí…' : 'Dokončujem rozpracované video, potom sa program ukončí…'}</p>
          <RunSteps state={run} />
        </>
      )}
    </section>
  )
}

/** Resolves to false when the run may still be going on. */
async function finishRun(update: (change: (current: RunState) => RunState) => void): Promise<boolean> {
  try {
    const { activeRun } = await getStatus()
    if (activeRun === null) return true
    const end =
      activeRun.kind === 'planning'
        ? await followToEnd({
            connect: joinPlanning,
            join: joinPlanning,
            isActive: () => isRunActive((active) => active.kind === 'planning'),
            onConnect: () => {},
            onEvent: () => {},
            wait: delay,
          })
        : await followRunState(joinConnection(activeRun.kind === 'undoing' ? 'undo' : 'apply'), update)
    return end.kind !== 'lost' || !(await isRunActive(() => true))
  } catch (error) {
    // the server is gone, or the run ended before it could be joined
    if (hasApiCode(error, 'network') || hasApiCode(error, 'wrong-state')) return true
    throw error
  }
}
