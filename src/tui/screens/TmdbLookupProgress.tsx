import { useEffect, useState } from 'react'
import { Text } from 'ink'
import type { EnrichmentProgress, PlanRow } from '../../core/types.ts'

export interface TmdbLookupProgressProps {
  loadPlan: (onProgress: (progress: EnrichmentProgress) => void) => Promise<PlanRow[]>
  onDone: (plan: PlanRow[]) => void
}

export function TmdbLookupProgress({ loadPlan, onDone }: TmdbLookupProgressProps) {
  const [progress, setProgress] = useState<EnrichmentProgress>({ done: 0, total: 0 })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const plan = await loadPlan((next) => {
          if (!cancelled) setProgress(next)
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
