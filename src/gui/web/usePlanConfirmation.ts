import { useState } from 'react'
import type { PlanItem } from '../../core/planItems.ts'

/** Whether the confirmation of a plan under review is open; a reload closes it, because it describes the items before. */
export function usePlanConfirmation(items: readonly PlanItem[]) {
  const [confirmedItems, setConfirmedItems] = useState<readonly PlanItem[] | null>(null)
  return {
    confirming: confirmedItems === items,
    setConfirming: (confirming: boolean) => setConfirmedItems(confirming ? items : null),
  }
}
