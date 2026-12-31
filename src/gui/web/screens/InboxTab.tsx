import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { getConfig } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { PlanConfirmBody } from '../components/PlanConfirmBody.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { MODE_LABELS } from '../labels.ts'
import { canExclude, countPlannedSteps, emptyPlanText, itemCountLabel, stepsSentence } from '../runText.ts'
import { excludedFromSelection } from '../tree.ts'
import type { InboxState } from '../useWorkspace.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanTree } from './PlanTree.tsx'
import { RunProgress, type ApplyStart } from './RunProgress.tsx'

export interface InboxTabProps {
  state: InboxState
  /** The run on the screen, or null while the plan is. */
  run: ApplyStart | null
  onPlan: (refresh: boolean) => void
  onApply: (excludedSources: string[]) => void
  onRunFinished: () => void
  onRunClosed: () => void
  onRunFailed: (error: unknown) => void
  onError: (error: unknown) => void
}

export function InboxTab({ state, run, onPlan, onApply, onRunFinished, onRunClosed, onRunFailed, onError }: InboxTabProps) {
  if (run !== null) {
    return (
      <RunProgress
        run={{ kind: 'apply', slot: 'inbox', mode: 'Apply', start: run }}
        onFinished={onRunFinished}
        onExit={onRunClosed}
        onError={onRunFailed}
      />
    )
  }
  switch (state.kind) {
    case 'planning':
      return <PlanningProgress title="Not Sorted: príprava plánu" progress={state.progress} onError={onError} />
    case 'waiting':
      return (
        <section className="card">
          <h2>Not Sorted</h2>
          <BusyBar label="Plán sa pripraví, keď skončí bežiaca operácia." />
        </section>
      )
    case 'cancelled':
      return (
        <section className="card">
          <h2>Not Sorted</h2>
          <p role="status">Príprava plánu je zrušená.</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => onPlan(false)}>
              Prehľadať znova
            </button>
          </div>
        </section>
      )
    case 'error':
      return (
        <section className="card">
          <h2>Not Sorted</h2>
          <p className="error-text">{state.message}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => onPlan(false)}>
              Skúsiť znova
            </button>
          </div>
        </section>
      )
    case 'ready':
      return <InboxReview items={state.items} onPlan={onPlan} onApply={onApply} onError={onError} />
  }
}

function InboxReview({
  items,
  onPlan,
  onApply,
  onError,
}: {
  items: PlanItem[]
  onPlan: (refresh: boolean) => void
  onApply: (excludedSources: string[]) => void
  onError: (error: unknown) => void
}) {
  const [selection, setSelection] = useState(() => ({ items, selected: allKeys(items) }))
  const [confirming, setConfirming] = useState(false)
  const emptyFolders = useEmptyPlanFolders(items.length === 0)
  if (selection.items !== items) setSelection({ items, selected: allKeys(items) })
  const { selected } = selection

  if (items.length === 0) {
    return (
      <section className="card">
        <h2>Not Sorted</h2>
        <p>{emptyPlanText(emptyFolders)}</p>
        <div className="actions">
          <button type="button" className="primary" onClick={() => onPlan(false)}>
            Prehľadať znova
          </button>
        </div>
      </section>
    )
  }

  const excluded = excludedFromSelection(items, selected)
  const steps = countPlannedSteps(items, new Set(excluded))
  const anyIncluded = items.some((item) => canExclude(item) && selected.has(item.key))
  return (
    <section className="card">
      <h2>Not Sorted</h2>
      <p className="muted">
        {itemCountLabel(items.length)}
        {steps.length > 0 && ` · ${stepsSentence(steps, 'all')}`}
      </p>
      <PlanTree
        slot="inbox"
        items={items}
        selected={selected}
        onSelectedChange={(next) => setSelection({ items, selected: next })}
        paused={confirming}
        onError={onError}
      />
      <div className="actions">
        <button type="button" onClick={() => onPlan(true)}>
          Obnoviť z TMDb
        </button>
        <button type="button" className="primary" disabled={!anyIncluded} onClick={() => setConfirming(true)}>
          {MODE_LABELS.Apply}…
        </button>
      </div>
      {confirming && (
        <ConfirmModal
          title="Usporiadať videá?"
          confirmLabel={MODE_LABELS.Apply}
          onConfirm={() => onApply(excluded)}
          onCancel={() => setConfirming(false)}
        >
          <PlanConfirmBody items={items} selected={selected} overwrites={false} />
        </ConfirmModal>
      )}
    </section>
  )
}

function allKeys(items: readonly PlanItem[]): Set<string> {
  return new Set(items.map((item) => item.key))
}

/** The configured folders, loaded only for an empty plan, so its message can say where it looked. */
function useEmptyPlanFolders(empty: boolean): ConfigDraft | null {
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  useEffect(() => {
    if (!empty) return
    let cancelled = false
    // Without the folders the message speaks of them in general, so a failed load only warns.
    getConfig().then(
      (state) => {
        if (!cancelled) setDraft(state.draft)
      },
      (error: unknown) => console.warn('Nastavenia pre prázdny plán sa nenačítali.', error),
    )
    return () => {
      cancelled = true
    }
  }, [empty])
  return draft
}
