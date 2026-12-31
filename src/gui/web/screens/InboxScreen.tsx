import { CircleAlert, Inbox, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { getConfig } from '../api.ts'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { TAB_LABELS } from '../labels.ts'
import type { InboxState } from '../planState.ts'
import { useRuns } from '../RunsProvider.tsx'
import { emptyPlanText, organizeLabel, planSubtitle } from '../runText.ts'
import type { ApplyStart } from '../useRun.ts'
import { PlanRunView, usePlanViewState, type PlanRunViewProps } from './PlanRunView.tsx'

export interface InboxScreenProps {
  state: InboxState
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** The run on the screen, or null while the plan is. */
  run: ApplyStart | null
  onPlan: (refresh: boolean) => void
  onApply: (excludedKeys: string[]) => void
  onRunClosed: () => void
  onError: (error: unknown) => void
  /** Opens the undo dialog of the run that wrote this log. */
  /** Null while another run goes on. */
  onUndo: ((logPath: string) => void) | null
}

const NO_ITEMS: PlanItem[] = []

/** The page of new videos: their plan, then the run over it. */
export function InboxScreen(props: InboxScreenProps) {
  const { state, run, onPlan, onError } = props
  const folders = useConfigFolders(state.kind === 'ready')
  const items = state.kind === 'ready' ? state.items : NO_ITEMS
  const [viewState, changeViewState] = usePlanViewState(run)

  if (run === null) {
    switch (state.kind) {
      case 'planning':
        return <PlanningProgress title={TAB_LABELS.inbox} subtitle="Pripravujem plán" progress={state.progress} control={state.control} onError={onError} />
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
        if (items.length === 0) {
          return (
            <>
              <PageHeader title={TAB_LABELS.inbox} subtitle={planSubtitle({ videos: 0, sourcePath: folders?.sourcePath ?? null, leftOut: 0, review: 0 })} />
              <EmptyState
                icon={Inbox}
                title="Žiadne nové videá"
                text={emptyPlanText(folders)}
                action={
                  <Button icon={RefreshCw} onClick={() => onPlan(false)}>
                    Prehľadať znova
                  </Button>
                }
              />
            </>
          )
        }
    }
  }

  return (
    <InboxPlanRun
      slot="inbox"
      title={TAB_LABELS.inbox}
      subtitle={(counts) => planSubtitle({ ...counts, sourcePath: folders?.sourcePath ?? null })}
      tableLabel="Plán nových videí"
      items={items}
      selected={props.selected}
      onSelectedChange={props.onSelectedChange}
      viewState={viewState}
      onViewStateChange={changeViewState}
      run={run}
      confirm={{
        label: (counts) => organizeLabel(counts.taken),
        title: (counts) => `${organizeLabel(counts.taken)}?`,
        overwrites: false,
        removesEmptyFolders: folders?.removeEmptyFolders ?? false,
      }}
      extraAction={{ label: 'Obnoviť z TMDb', icon: RefreshCw, onClick: () => onPlan(true) }}
      onApply={props.onApply}
      onRefreshPlan={() => onPlan(true)}
      onUndo={props.onUndo}
      onRunClosed={props.onRunClosed}
      onError={onError}
    />
  )
}

/** Reads the runs only while the plan or run is up, so their events leave the other states alone. */
function InboxPlanRun(props: Omit<PlanRunViewProps, 'controls'>) {
  return <PlanRunView {...props} controls={useRuns().inbox} />
}

/** The configured folders, read again for every ready plan, since the settings may have changed. */
function useConfigFolders(isPlanReady: boolean): ConfigDraft | null {
  const [draft, setDraft] = useState<ConfigDraft | null>(null)
  useEffect(() => {
    if (!isPlanReady) return
    let cancelled = false
    // Without the folders the texts speak of them in general, so a failed load only warns.
    getConfig().then(
      (state) => {
        if (!cancelled) setDraft(state.draft)
      },
      (error: unknown) => console.warn('Nastavenia pre plán sa nenačítali.', error),
    )
    return () => {
      cancelled = true
    }
  }, [isPlanReady])
  return draft
}
