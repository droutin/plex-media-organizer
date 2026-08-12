import { useEffect, useState } from 'react'
import { Text } from 'ink'
import { buildPlan } from '../../core/planBuilder.ts'
import type { ResolvedConfig } from '../../core/config.ts'
import type { PlanRow, RunMode } from '../../core/types.ts'

export interface TmdbLookupProgressProps {
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  onDone: (plan: PlanRow[]) => void
}

export function TmdbLookupProgress({ config, runId, timestamp, mode, onDone }: TmdbLookupProgressProps) {
  const [progress, setProgress] = useState({ done: 0, total: 0 })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const plan = await buildPlan(config, runId, timestamp, mode, {
          onProgress: (next) => {
            if (!cancelled) setProgress(next)
          },
        })
        if (!cancelled) onDone(plan)
      } catch (error) {
        if (!cancelled) {
          console.error(error instanceof Error ? error.message : String(error))
          process.exitCode = 1
          onDone([])
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Text>
      Vyhľadávam na TMDb... ({progress.done}/{progress.total})
    </Text>
  )
}
