import type { PlanItem } from '../../../core/planItems.ts'
import { confirmText, countPlannedSteps, overwriteSentence, unselectedKeys } from '../runText.ts'

export interface PlanConfirmBodyProps {
  items: readonly PlanItem[]
  selected: ReadonlySet<string>
  /** Adds the backup warning. */
  overwrites: boolean
  removesEmptyFolders: boolean
}

/** The body of the confirm dialog of a run over the selected plan items. */
export function PlanConfirmBody({ items, selected, overwrites, removesEmptyFolders }: PlanConfirmBodyProps) {
  const { text, note } = confirmText(items, selected, removesEmptyFolders)
  return (
    <>
      <p>{text}</p>
      {overwrites && <p>{overwriteSentence(countPlannedSteps(items, unselectedKeys(items, selected)))}</p>}
      <p className="muted">{note}</p>
    </>
  )
}
