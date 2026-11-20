import { useMemo, useState } from 'react'
import type { PlanItem } from '../../../core/planItems.ts'
import type { PlanSlot } from '../../protocol.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { TreeTable } from '../components/TreeTable.tsx'
import { canExclude, stepsSentence } from '../runText.ts'
import { excludedFromSelection, inboxTree } from '../tree.ts'
import { PlanDetailPanel } from './PlanDetailPanel.tsx'

export interface PlanTreeProps {
  slot: PlanSlot
  items: readonly PlanItem[]
  /** Keys of the items that stay in the run. */
  selected: ReadonlySet<string>
  onSelectedChange: (next: Set<string>) => void
  /** Closes the detail panel while a dialog is open, so only one of them answers Esc. */
  paused: boolean
  onError: (error: unknown) => void
}

/** The plan items as a tree with status and steps per row; a leaf opens the item's detail beside it. */
export function PlanTree({ slot, items, selected, onSelectedChange, paused, onError }: PlanTreeProps) {
  const [detailKey, setDetailKey] = useState<string | null>(null)
  const tree = useMemo(() => inboxTree(items), [items])
  const byKey = useMemo(() => new Map(items.map((item) => [item.key, item])), [items])
  const detailItem = detailKey === null ? undefined : byKey.get(detailKey)

  return (
    <>
      <TreeTable
        nodes={tree}
        selected={selected}
        onSelectedChange={onSelectedChange}
        labelHeader="Video"
        dimUnselected
        activeId={detailKey}
        onRowClick={(node) => {
          if (node.children.length === 0) setDetailKey(node.id)
        }}
        columns={[
          { header: 'Kroky', cell: (node) => stepsCell(byKey.get(node.id)) },
          { header: 'Stav', cell: (node) => statusCell(byKey.get(node.id)) },
        ]}
      />
      {detailItem !== undefined && !paused && (
        <PlanDetailPanel
          slot={slot}
          source={detailItem.key}
          itemExcluded={canExclude(detailItem) && !selected.has(detailItem.key)}
          excludedSources={new Set(excludedFromSelection(items, selected))}
          onClose={() => setDetailKey(null)}
          onError={onError}
        />
      )}
    </>
  )
}

function stepsCell(item: PlanItem | undefined) {
  if (item === undefined) return null
  return item.steps.length > 0 ? <span className="small">{stepsSentence(item.steps, 'repeated')}</span> : <span className="muted small">žiadne</span>
}

function statusCell(item: PlanItem | undefined) {
  if (item === undefined) return null
  return (
    <>
      <StatusBadge status={item.status} />
      {[item.reason, ...item.notes]
        .filter((text) => text !== '')
        .map((text) => (
          <div key={text} className="muted small">
            {text}
          </div>
        ))}
    </>
  )
}
