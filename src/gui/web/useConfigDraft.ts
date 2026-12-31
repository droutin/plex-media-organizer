import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../core/configFields.ts'
import { getConfig } from './api.ts'

/** The settings, read again whenever `reloadKey` changes, since they may have changed; null until they arrive. */
export function useConfigDraft(reloadKey: string | boolean): ConfigDraft | null {
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  useEffect(() => {
    let cancelled = false
    // Without the settings the texts speak of the folders in general, so a failed load only warns.
    getConfig().then(
      (state) => {
        if (!cancelled) setDraft(state.draft)
      },
      (error: unknown) => console.warn('Nastavenia sa nenačítali.', error),
    )
    return () => {
      cancelled = true
    }
  }, [reloadKey])
  return draft
}
