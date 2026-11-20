import type { PlanItem } from '../../../core/planItems.ts'
import { canExclude, countExcludedItems, countPlannedSteps, itemCountLabel, overwriteSentence, stepsSentence, undoHint } from '../runText.ts'
import { excludedFromSelection } from '../tree.ts'

/** The body of the confirm dialog of a run over the selected plan items; `overwrites` adds the backup warning. */
export function PlanConfirmBody({ items, selected, overwrites }: { items: readonly PlanItem[]; selected: ReadonlySet<string>; overwrites: boolean }) {
  const excludedSources = new Set(excludedFromSelection(items, selected))
  const steps = countPlannedSteps(items, excludedSources)
  const included = items.filter((item) => canExclude(item) && selected.has(item.key))
  const excludedCount = countExcludedItems(items, excludedSources)
  return (
    <>
      <p>
        {itemCountLabel(included.length)}: {stepsSentence(steps, 'all')}.
      </p>
      {overwrites && <p>{overwriteSentence(steps)}</p>}
      {excludedCount > 0 && <p className="muted">Vynechané položky: {excludedCount}.</p>}
      <p className="muted">{undoHint(steps)}</p>
    </>
  )
}
