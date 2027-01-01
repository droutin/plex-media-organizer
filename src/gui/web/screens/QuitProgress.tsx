import { useEffect, useRef, useState } from 'react'
import { getStatus, isRunActive, joinPlanning, quit } from '../api.ts'
import type { ApiError } from '../apiError.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { RunSteps } from '../components/RunSteps.tsx'
import { delay, followToEnd, waitForRunEnd, type RunEnd } from '../followRun.ts'
import { followRunState } from '../followRunState.ts'
import { initialRunState, type RunState } from '../runState.ts'

export interface QuitProgressProps {
  /** Called when nothing runs any more or the server is gone; `runError` is set when the last run failed. */
  onClosed: (runError: ApiError | null) => void
  /** The connection to the finishing run broke, so its end cannot be confirmed. */
  onLost: (error: ApiError) => void
  /** Called when the server refused to quit. */
  onError: (error: unknown) => void
}

/** Asks the server to quit and stays until the run it is finishing has ended. */
export function QuitProgress(props: QuitProgressProps) {
  const [run, setRun] = useState<RunState | null>(null)
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    const update = (change: (current: RunState) => RunState) => setRun((current) => change(current ?? initialRunState('apply')))
    quit()
      .then(() => waitForRunEnd({ follow: () => followActiveRun(update), isActive: () => isRunActive(() => true) }))
      .then(
        (end) => {
          switch (end.kind) {
            case 'finished':
              latest.current.onClosed(null)
              break
            case 'failed':
              latest.current.onClosed(end.error)
              break
            case 'lost':
              latest.current.onLost(end.error)
              break
          }
        },
        (error: unknown) => latest.current.onError(error),
      )
  }, [])

  return (
    <>
      <PageHeader title="Ukončenie programu" />
      <div className="page-body">
      {run === null ? (
        <BusyBar label="Ukončujem program…" />
      ) : (
        <>
          <p>{run.kind === 'undo' ? 'Dokončujem aktuálny krok, potom sa program ukončí…' : 'Dokončujem rozpracované video, potom sa program ukončí…'}</p>
          <RunSteps state={run} />
        </>
      )}
      </div>
    </>
  )
}

async function followActiveRun(update: (change: (current: RunState) => RunState) => void): Promise<RunEnd> {
  const { activeRun } = await getStatus()
  if (activeRun === null) return { kind: 'finished' }
  switch (activeRun.kind) {
    case 'planning':
      return followToEnd({
        connect: joinPlanning(activeRun.id),
        join: joinPlanning(activeRun.id),
        isActive: () => isRunActive((active) => active.id === activeRun.id),
        onConnect: () => {},
        onEvent: () => {},
        wait: delay,
      })
    case 'applying':
      return followRunState('apply', activeRun.id, update)
    case 'undoing':
      return followRunState('undo', activeRun.id, update)
  }
}
