import { Check, CircleAlert, Inbox, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { getConfig } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PlanConfirmBody } from '../components/PlanConfirmBody.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { PlanTable } from '../components/PlanTable.tsx'
import { PlanToolbar } from '../components/PlanToolbar.tsx'
import { TAB_LABELS } from '../labels.ts'
import type { InboxState } from '../planState.ts'
import { defaultExpanded, filtersOf, groupsOf, planTable, type PlanFilter, type PlanTableRow } from '../planView.ts'
import {
  canExclude,
  countVideos,
  emptyPlanText,
  isItemExcluded,
  isVideoItem,
  organizeLabel,
  outOfLabel,
  planSubtitle,
  RUN_STATUS_TEXTS,
  runStatus,
} from '../runText.ts'
import { excludedFromSelection } from '../tree.ts'
import { usePlanConfirmation } from '../usePlanConfirmation.ts'
import { useRun } from '../useRun.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanDetailTabs } from './PlanDetailTabs.tsx'
import { PlanSummaryPanel } from './PlanSummaryPanel.tsx'
import { RunPanel } from './RunPanel.tsx'
import type { ApplyStart, RunSpec } from './RunProgress.tsx'

export interface InboxScreenProps {
  state: InboxState
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** The run on the screen, or null while the plan is. */
  run: ApplyStart | null
  onPlan: (refresh: boolean) => void
  onApply: (excludedKeys: string[]) => void
  onRunFinished: () => void
  onRunClosed: () => void
  onRunLost: () => void
  onRunFailed: (error: unknown) => void
  onError: (error: unknown) => void
  /** Opens the undo preview of the run that wrote this log. */
  onUndo: (logPath: string) => void
}

const NO_ITEMS: PlanItem[] = []

/** The page of new videos: their plan, then the run over it. It stays mounted, so a run is followed only once. */
export function InboxScreen(props: InboxScreenProps) {
  const { state, run, onPlan, onError } = props
  const spec = useMemo<RunSpec | null>(() => (run === null ? null : { kind: 'apply', slot: 'inbox', mode: 'Apply', start: run }), [run])
  const controls = useRun(spec, { onFinished: props.onRunFinished, onLost: props.onRunLost, onError: props.onRunFailed })
  const runState = run === null ? null : controls.state

  // A new plan starts right after the run, so from its first event on the run has its own items and selection.
  const isRunShown = runState !== null && runState.startedAt !== null
  const planItems = state.kind === 'ready' ? state.items : NO_ITEMS
  const items = isRunShown ? runState.items : planItems
  const selected = useMemo(() => {
    if (!isRunShown) return props.selected
    const excluded = new Set(runState.excludedKeys)
    return new Set(runState.items.filter((item) => !isItemExcluded(item, excluded)).map((item) => item.key))
  }, [isRunShown, runState?.items, runState?.excludedKeys, props.selected])

  // the search, the filter and the open detail belong to the plan or to the run, never to both
  const [view, setView] = useState<View>(() => freshView(run))
  if (view.run !== run) setView(freshView(run))
  const [groups, setGroups] = useState({ itemKeys: '', expanded: new Set<string>() })
  const itemKeys = items.map((item) => item.key).join('\n')
  if (groups.itemKeys !== itemKeys) setGroups({ itemKeys, expanded: defaultExpanded(items) })

  const folders = useConfigFolders(state.kind === 'ready')
  const { confirming, setConfirming } = usePlanConfirmation(planItems)
  const page = useRef<HTMLDivElement>(null)

  // the run's items and results were never received, so there is nothing true to draw
  if (run !== null && controls.hasEndedUnseen) {
    return (
      <>
        <PageHeader title={TAB_LABELS.inbox} />
        <EmptyState
          icon={Check}
          title="Beh medzitým skončil"
          text="Výsledok nájdeš v Procesoch."
          action={
            <Button kind="primary" icon={Check} onClick={props.onRunClosed}>
              Hotovo
            </Button>
          }
        />
      </>
    )
  }

  if (run === null) {
    switch (state.kind) {
      case 'planning':
        return <PlanningProgress title={TAB_LABELS.inbox} subtitle="Pripravujem plán" progress={state.progress} onError={onError} />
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

  const filters = filtersOf({ items, selected, run: runState })
  const filter = filters.some((offered) => offered.id === view.filter) ? view.filter : 'all'
  const rows = planTable({ items, selected, expanded: groups.expanded, filter, query: view.query, run: runState })
  const counts = countVideos(items, selected)
  const videoKeys = new Set(items.filter(isVideoItem).map((item) => item.key))
  const shownVideos = rows.filter((row) => row.depth === 0).flatMap((row) => row.leafKeys).filter((key) => videoKeys.has(key)).length
  const isNarrowed = filter !== 'all' || view.query.trim() !== ''
  // the server drops the plan when the run ends, and its details with it
  const opensDetails = runState === null || runState.outcome === null
  const opened = opensDetails ? items.find((item) => item.key === view.openedKey) : undefined

  function toggleExpanded(id: string) {
    const expanded = new Set(groups.expanded)
    if (!expanded.delete(id)) expanded.add(id)
    setGroups({ ...groups, expanded })
  }

  function openRow(row: PlanTableRow) {
    if (row.isExpandable) toggleExpanded(row.id)
    else if (opensDetails && !row.isShow && row.kind !== 'season') setView({ ...view, openedKey: row.id })
  }

  function showItem(key: string) {
    setGroups({ ...groups, expanded: new Set([...groups.expanded, ...groupsOf(items, key)]) })
    setView({ ...view, openedKey: key })
  }

  function closeDetail() {
    page.current?.querySelector<HTMLElement>('[data-row][aria-current]')?.focus()
    setView((current) => ({ ...current, openedKey: null }))
  }

  function toggleLeftOut(key: string) {
    const next = new Set(selected)
    if (!next.delete(key)) next.add(key)
    props.onSelectedChange(next)
  }

  function refreshPlan() {
    setView({ ...view, openedKey: null })
    onPlan(true)
  }

  return (
    <div className="inbox" ref={page}>
      <PageHeader
        title={TAB_LABELS.inbox}
        subtitle={
          runState === null
            ? planSubtitle({ ...counts, sourcePath: folders?.sourcePath ?? null })
            : RUN_STATUS_TEXTS[runStatus(runState)].subtitle
        }
        actions={
          runState === null ? (
            <>
              <Button icon={RefreshCw} onClick={refreshPlan}>
                Obnoviť z TMDb
              </Button>
              <Button
                kind="primary"
                icon={Check}
                disabled={counts.taken === 0}
                onClick={() => setConfirming(true)}
              >
                {organizeLabel(counts.taken)}
              </Button>
            </>
          ) : undefined
        }
      />
      <div className="inbox-body">
        <div className="inbox-main">
          <div className="inbox-table">
            {items.length > 0 ? (
              <>
                <PlanToolbar
                  query={view.query}
                  onQueryChange={(query) => setView({ ...view, query })}
                  filters={filters}
                  filter={filter}
                  onFilterChange={(next) => setView({ ...view, filter: next })}
                  resultText={isNarrowed ? outOfLabel(shownVideos, counts.videos, 'video') : undefined}
                />
                <PlanTable
                  rows={rows}
                  onToggleExpanded={toggleExpanded}
                  selected={selected}
                  onSelectedChange={props.onSelectedChange}
                  selectionLocked={runState !== null}
                  activeId={opened?.key ?? null}
                  opensDetails={opensDetails}
                  onOpen={openRow}
                  label="Plán nových videí"
                  onReset={() => setView({ ...view, query: '', filter: 'all' })}
                />
              </>
            ) : (
              opensDetails && <BusyBar label="Načítavam beh…" />
            )}
          </div>
          {opened !== undefined ? (
            <div className="inbox-side">
              <PlanDetailTabs
                slot="inbox"
                item={opened}
                isLeftOut={canExclude(opened) && !selected.has(opened.key)}
                excludedKeys={new Set(excludedFromSelection(items, selected))}
                onToggleLeftOut={runState === null ? () => toggleLeftOut(opened.key) : null}
                onRefreshPlan={runState === null ? refreshPlan : null}
                onClose={closeDetail}
                onError={onError}
              />
            </div>
          ) : (
            runState === null && (
              <div className="inbox-side inbox-summary">
                <PlanSummaryPanel items={items} selected={selected} onShow={showItem} />
              </div>
            )
          )}
        </div>
        {runState !== null && (
          <div className={opened === undefined ? 'inbox-run' : 'inbox-run-covered inbox-run'}>
            <RunPanel
              run={controls}
              now={new Date()}
              onUndo={(logPath) => {
                props.onRunClosed()
                props.onUndo(logPath)
              }}
              onDone={props.onRunClosed}
            />
          </div>
        )}
      </div>
      {confirming && run === null && (
        <ConfirmModal
          title={`${organizeLabel(counts.taken)}?`}
          confirmLabel={organizeLabel(counts.taken)}
          onConfirm={() => {
            setConfirming(false)
            props.onApply(excludedFromSelection(items, selected))
          }}
          onCancel={() => setConfirming(false)}
        >
          <PlanConfirmBody
            items={items}
            selected={selected}
            overwrites={false}
            removesEmptyFolders={folders?.removeEmptyFolders ?? false}
          />
        </ConfirmModal>
      )}
    </div>
  )
}

interface View {
  run: ApplyStart | null
  query: string
  filter: PlanFilter
  /** Key of the item whose detail is open. */
  openedKey: string | null
}

function freshView(run: ApplyStart | null): View {
  return { run, query: '', filter: 'all', openedKey: null }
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
