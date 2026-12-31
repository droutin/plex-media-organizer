import { ArrowRight } from 'lucide-react'
import { canExclude, isVideoItem } from '../../../core/planSummary.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { Button } from '../components/Button.tsx'
import { PanelFrame } from '../components/PlanDetailParts.tsx'
import { columnCountLabel, countPlannedSteps, reviewSentence, unselectedKeys } from '../runText.ts'
import { ACTION_COLUMNS, COLUMN_LABELS, PLAN_COLUMNS, plannedProgress } from '../runView.ts'

export interface PlanSummaryPanelProps {
  items: readonly PlanItem[]
  /** Keys of the ticked items. */
  selected: ReadonlySet<string>
  onShow: (key: string) => void
}

export function PlanSummaryPanel({ items, selected, onShow }: PlanSummaryPanelProps) {
  const steps = countPlannedSteps(items, unselectedKeys(items, selected))
  const totals = PLAN_COLUMNS.map((column) => ({
    column,
    count: steps.filter((step) => ACTION_COLUMNS[step.action] === column).reduce((sum, step) => sum + step.count, 0),
  })).filter((total) => total.count > 0)
  // the same videos the "Na kontrolu" filter shows
  const review = items.filter(
    (item) => isVideoItem(item) && plannedProgress(item, canExclude(item) && !selected.has(item.key)).state === 'review',
  )
  return (
    <PanelFrame title="Súhrn plánu" subtitle="Klikni na video a uvidíš, čo sa v ňom zmení.">
      {totals.length === 0 ? (
        <p className="muted">S vybranými videami sa nič nezmení.</p>
      ) : (
        <dl className="panel-counts">
          {totals.map(({ column, count }) => (
            <div key={column}>
              <dt>{COLUMN_LABELS[column]}</dt>
              <dd>{columnCountLabel(column, count)}</dd>
            </div>
          ))}
        </dl>
      )}
      {review.length > 0 && (
        <section>
          <h3>Na kontrolu</h3>
          <ul className="panel-review">
            {review.map((item) => (
              <li key={item.key}>
                <p className="muted">{reviewSentence(item)}</p>
                <Button icon={ArrowRight} onClick={() => onShow(item.key)}>
                  Ukázať video
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </PanelFrame>
  )
}
