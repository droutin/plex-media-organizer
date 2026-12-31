import { Check, CircleAlert, Inbox, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { getConfig } from '../api.ts'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PlanConfirmBody } from '../components/PlanConfirmBody.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { MODE_LABELS, TAB_LABELS } from '../labels.ts'
import type { InboxState } from '../planState.ts'
import { canExclude, countPlannedSteps, emptyPlanText, itemCountLabel, stepsSentence } from '../runText.ts'
import { excludedFromSelection } from '../tree.ts'
import { usePlanConfirmation } from '../usePlanConfirmation.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanTree } from './PlanTree.tsx'
import { RunProgress, type ApplyStart } from './RunProgress.tsx'

export interface InboxTabProps {
  state: InboxState
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** The run on the screen, or null while the plan is. */
  run: ApplyStart | null
  onPlan: (refresh: boolean) => void
  onApply: (excludedSources: string[]) => void
  onRunFinished: () => void
  onRunClosed: () => void
  onRunLost: () => void
  onRunFailed: (error: unknown) => void
  onError: (error: unknown) => void
}

export function InboxTab({
  state,
  selected,
  onSelectedChange,
  run,
  onPlan,
  onApply,
  onRunFinished,
  onRunClosed,
  onRunLost,
  onRunFailed,
  onError,
}: InboxTabProps) {
  if (run !== null) {
    return (
      <RunProgress
        run={{ kind: 'apply', slot: 'inbox', mode: 'Apply', start: run }}
        onFinished={onRunFinished}
        onExit={onRunClosed}
        onLost={onRunLost}
        onError={onRunFailed}
      />
    )
  }
  switch (state.kind) {
    case 'planning':
      return <PlanningProgress title={`${TAB_LABELS.inbox}: príprava plánu`} progress={state.progress} onError={onError} />
    case 'waiting':
      return (
        <>
          <PageHeader title={TAB_LABELS.inbox} />
          <p role="status" className="visually-hidden">
            Plán sa pripraví, keď skončí bežiaca operácia.
          </p>
          <EmptyState icon={Inbox} title="Plán sa pripraví, keď skončí bežiaca operácia." progress={<progress aria-label="Čakám na bežiacu operáciu" />} />
        </>
      )
    case 'cancelled':
      return (
        <>
          <PageHeader title={TAB_LABELS.inbox} subtitle="Plán nie je pripravený" />
          <p role="status" className="visually-hidden">
            Príprava plánu je zrušená.
          </p>
          <EmptyState
            icon={Inbox}
            title="Príprava plánu je zrušená"
            text="Žiadny súbor sa nezmenil."
            action={
              <Button icon={RefreshCw} onClick={() => onPlan(false)}>
                Prehľadať znova
              </Button>
            }
          />
        </>
      )
    case 'error':
      return (
        <>
          <PageHeader title={TAB_LABELS.inbox} subtitle="Plán nie je pripravený" />
          <EmptyState
            icon={CircleAlert}
            title="Plán sa nepodarilo pripraviť"
            text={state.message}
            action={
              <Button icon={RefreshCw} onClick={() => onPlan(false)}>
                Skúsiť znova
              </Button>
            }
          />
        </>
      )
    case 'ready':
      return (
        <InboxReview
          items={state.items}
          selected={selected}
          onSelectedChange={onSelectedChange}
          onPlan={onPlan}
          onApply={onApply}
          onError={onError}
        />
      )
  }
}

function InboxReview({
  items,
  selected,
  onSelectedChange,
  onPlan,
  onApply,
  onError,
}: {
  items: PlanItem[]
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  onPlan: (refresh: boolean) => void
  onApply: (excludedSources: string[]) => void
  onError: (error: unknown) => void
}) {
  const { confirming, setConfirming } = usePlanConfirmation(items)
  const emptyFolders = useEmptyPlanFolders(items.length === 0)

  if (items.length === 0) {
    return (
      <>
        <PageHeader title={TAB_LABELS.inbox} />
        <EmptyState
          icon={Inbox}
          title="Žiadne nové videá"
          text={emptyPlanText(emptyFolders)}
          action={
            <Button icon={RefreshCw} onClick={() => onPlan(false)}>
              Prehľadať znova
            </Button>
          }
        />
      </>
    )
  }

  const excluded = excludedFromSelection(items, selected)
  const steps = countPlannedSteps(items, new Set(excluded))
  const anyIncluded = items.some((item) => canExclude(item) && selected.has(item.key))
  return (
    <>
      <PageHeader
        title={TAB_LABELS.inbox}
        subtitle={
          <>
            {itemCountLabel(items.length)}
            {steps.length > 0 && ` · ${stepsSentence(steps, 'all')}`}
          </>
        }
        actions={
          <>
            <Button icon={RefreshCw} onClick={() => onPlan(true)}>
              Obnoviť z TMDb
            </Button>
            <Button kind="primary" icon={Check} disabled={!anyIncluded} onClick={() => setConfirming(true)}>
              {MODE_LABELS.Apply}…
            </Button>
          </>
        }
      />
      <div className="page-body">
        <PlanTree
          slot="inbox"
          items={items}
          selected={selected}
          onSelectedChange={onSelectedChange}
          paused={confirming}
          onError={onError}
        />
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
    </>
  )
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
