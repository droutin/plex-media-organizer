import type { PlanItem } from '../../../core/planItems.ts'
import { confirmText, countPlannedSteps, overwriteSentence, unselectedSources } from '../runText.ts'

/** The body of the confirm dialog of a run over the selected plan items; `overwrites` adds the backup warning. */
export function PlanConfirmBody({ items, selected, overwrites }: { items: readonly PlanItem[]; selected: ReadonlySet<string>; overwrites: boolean }) {
  const { text, note } = confirmText(items, selected)
  return (
    <>
      <p>{text}</p>
      {overwrites && <p>{overwriteSentence(countPlannedSteps(items, unselectedSources(items, selected)))}</p>}
      <p className="muted">{note}</p>
    </>
  )
}
