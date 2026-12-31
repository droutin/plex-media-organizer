import { useState } from 'react'
import type { PlanItem } from '../../core/planItems.ts'
import { refreshSelection } from './tree.ts'

/** The ticked items of a plan under review and whether its confirmation is open; everything starts ticked. */
export function usePlanSelection(items: readonly PlanItem[]) {
  const [selection, setSelection] = useState(() => refreshSelection({ items: [], selected: new Set() }, items))
  const [confirming, setConfirming] = useState(false)
  if (selection.items !== items) {
    setSelection(refreshSelection(selection, items))
    // the open confirmation describes the items before the reload
    setConfirming(false)
  }
  return {
    selected: selection.selected,
    setSelected: (selected: ReadonlySet<string>) => setSelection({ items, selected }),
    confirming,
    setConfirming,
  }
}
