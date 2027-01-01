import { Check, type LucideIcon } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { canExclude, countVideos, isVideoItem } from '../../../core/planSummary.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import type { PreparedSlot } from '../../protocol.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PlanConfirmBody } from '../components/PlanConfirmBody.tsx'
import { PlanTable } from '../components/PlanTable.tsx'
import { PlanToolbar } from '../components/PlanToolbar.tsx'
import { QueueNotices, type PlaceQueue } from '../components/QueueNotices.tsx'
import { isPlaceLocked } from '../flow.ts'
import { defaultExpanded, filtersOf, groupsOf, planTable, type PlanFilter, type PlanTableRow } from '../planView.ts'
import { isItemExcluded, outOfLabel, PLAN_LOCKED_REASON, QUEUE_NOTE, runStatus, runSubtitle, unselectedKeys } from '../runText.ts'
import { visibleColumns } from '../runView.ts'
import { usePlanConfirmation } from '../usePlanConfirmation.ts'
import type { RunControls } from '../useRun.ts'
import type { ShownRun } from '../useWorkspace.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanDetailTabs } from './PlanDetailTabs.tsx'
import { PlanSummaryPanel } from './PlanSummaryPanel.tsx'
import { RunPanel } from './RunPanel.tsx'

export type VideoCounts = ReturnType<typeof countVideos>

export interface PlanSearch {
  query: string
  filter: PlanFilter
}

/** The open groups of a plan or run, valid for the items with these keys. */
export interface PlanGroups {
  itemKeys: string
  expanded: ReadonlySet<string>
}

export interface PlanViewState {
  search: PlanSearch
  groups: PlanGroups
}

const NO_SEARCH: PlanSearch = { query: '', filter: 'all' }
const NO_GROUPS: PlanGroups = { itemKeys: '', expanded: new Set() }

export interface PlanRunViewProps {
  slot: PreparedSlot
  title: string
  /** The line under the title before a run. */
  subtitle: (counts: VideoCounts) => string
  tableLabel: string
  /** The plan's items; a run shows its own. */
  items: readonly PlanItem[]
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** From `usePlanViewState` of the parent, as this view unmounts while a plan is made anew. */
  viewState: PlanViewState
  onViewStateChange: (change: Partial<PlanViewState>) => void
  /** The run on the screen, or null while the plan is. */
  run: ShownRun | null
  /** What `run` has come to. */
  controls: RunControls
  queue: PlaceQueue
  confirm: {
    /** The button that asks and the one that confirms. */
    label: (counts: VideoCounts) => string
    title: (counts: VideoCounts) => string
    overwrites: boolean
    removesEmptyFolders: boolean
  }
  /** The button beside the confirming one; it changes the plan, so it waits until nothing else goes on. */
  extraAction: { label: string; icon?: LucideIcon; onClick: () => void }
  onApply: (excludedKeys: string[]) => void
  onRefreshPlan: (() => void) | null
  /** Opens the undo dialog of the run that wrote this log. */
  onUndo: (logPath: string) => void
  onRunClosed: () => void
  onError: (error: unknown) => void
}

/** A plan under review, then the run over it. */
export function PlanRunView(props: PlanRunViewProps) {
  const { slot, run, controls, queue, viewState, onViewStateChange, confirm, extraAction, onRefreshPlan, onError } = props
  const { search } = viewState
  const onSearchChange = (next: PlanSearch) => onViewStateChange({ search: next })
  const isLocked = isPlaceLocked(queue)
  const planLockedReason = isLocked || queue.isBusy ? PLAN_LOCKED_REASON : undefined
  const runState = run === null ? null : controls.state

  // A new plan starts right after the run, so from its first event on the run has its own items and selection.
  const isRunShown = runState !== null && runState.startedAt !== null
  const items = isRunShown ? runState.items : props.items
  const selected = useMemo(() => {
    if (!isRunShown) return props.selected
    const excluded = new Set(runState.excludedKeys)
    return new Set(runState.items.filter((item) => !isItemExcluded(item, excluded)).map((item) => item.key))
  }, [isRunShown, runState?.items, runState?.excludedKeys, props.selected])

  // an open detail belongs to the plan or to the run, never to both
  const [detail, setDetail] = useState<{ run: ShownRun | null; openedKey: string | null }>({ run, openedKey: null })
  if (detail.run !== run) setDetail({ run, openedKey: null })
  const setOpenedKey = (openedKey: string | null) => setDetail({ run, openedKey })
  const itemKeys = items.map((item) => item.key).join('\n')
  const groups = viewState.groups.itemKeys === itemKeys ? viewState.groups : { itemKeys, expanded: defaultExpanded(items) }
  const setGroups = (next: PlanGroups) => onViewStateChange({ groups: next })
  // the parent's state cannot be set while this view renders
  useLayoutEffect(() => {
    if (groups !== viewState.groups) setGroups(groups)
  })

  const { confirming, setConfirming } = usePlanConfirmation(props.items)
  const page = useRef<HTMLDivElement>(null)

  // the run's items and results were never received, so there is nothing true to draw
  if (run !== null && controls.hasEndedUnseen) {
    return (
      <>
        <PageHeader title={props.title} />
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

  const filters = filtersOf({ items, selected, run: runState })
  const filter = filters.some((offered) => offered.id === search.filter) ? search.filter : 'all'
  const rows = planTable({ items, selected, expanded: groups.expanded, filter, query: search.query, run: runState })
  const counts = countVideos(items, selected)
  const videoKeys = new Set(items.filter(isVideoItem).map((item) => item.key))
  const shownVideos = rows.filter((row) => row.depth === 0).flatMap((row) => row.leafKeys).filter((key) => videoKeys.has(key)).length
  const isNarrowed = filter !== 'all' || search.query.trim() !== ''
  // a library plan may hold only files shared by a show, which count as no video
  const canStart = slot === 'inbox' ? counts.taken > 0 : items.some((item) => canExclude(item) && selected.has(item.key))
  // the server drops the plan when the run ends, and its details with it
  const opensDetails = runState === null || runState.outcome === null
  const opened = opensDetails ? items.find((item) => item.key === detail.openedKey) : undefined

  function toggleExpanded(id: string) {
    const expanded = new Set(groups.expanded)
    if (!expanded.delete(id)) expanded.add(id)
    setGroups({ ...groups, expanded })
  }

  function openRow(row: PlanTableRow) {
    if (row.isExpandable) toggleExpanded(row.id)
    else if (opensDetails && !row.isShow && row.kind !== 'season') setOpenedKey(row.id)
  }

  function showItem(key: string) {
    setGroups({ ...groups, expanded: new Set([...groups.expanded, ...groupsOf(items, key)]) })
    setOpenedKey(key)
  }

  function closeDetail() {
    page.current?.querySelector<HTMLElement>('[data-row][aria-current]')?.focus()
    setOpenedKey(null)
  }

  function toggleLeftOut(key: string) {
    const next = new Set(selected)
    if (!next.delete(key)) next.add(key)
    props.onSelectedChange(next)
  }

  // the open detail belongs to the plan the action leaves
  function leavePlan(action: () => void) {
    setOpenedKey(null)
    action()
  }

  return (
    <div className="inbox" ref={page}>
      <PageHeader
        title={props.title}
        subtitle={runState === null ? props.subtitle(counts) : runSubtitle(runStatus(runState), slot)}
        actions={
          runState === null ? (
            <>
              <Button icon={extraAction.icon} disabled={planLockedReason !== undefined} title={planLockedReason} onClick={() => leavePlan(extraAction.onClick)}>
                {extraAction.label}
              </Button>
              <Button kind="primary" icon={Check} disabled={!canStart || isLocked} onClick={() => setConfirming(true)}>
                {confirm.label(counts)}
              </Button>
            </>
          ) : undefined
        }
      />
      <div className="inbox-body">
        <div className="inbox-main">
          <div className="inbox-table">
            {runState === null && (
              <div className="library-notices">
                <QueueNotices {...queue} />
              </div>
            )}
            {items.length > 0 ? (
              <>
                <PlanToolbar
                  query={search.query}
                  onQueryChange={(query) => onSearchChange({ ...search, query })}
                  filters={filters}
                  filter={filter}
                  onFilterChange={(next) => onSearchChange({ ...search, filter: next })}
                  resultText={isNarrowed ? outOfLabel(shownVideos, counts.videos, 'video') : undefined}
                />
                <PlanTable
                  rows={rows}
                  columns={visibleColumns(slot, items)}
                  onToggleExpanded={toggleExpanded}
                  selected={selected}
                  onSelectedChange={props.onSelectedChange}
                  selectionLocked={runState !== null || isLocked}
                  activeId={opened?.key ?? null}
                  opensDetails={opensDetails}
                  onOpen={openRow}
                  label={props.tableLabel}
                  onReset={() => onSearchChange(NO_SEARCH)}
                />
              </>
            ) : (
              opensDetails && <BusyBar label="Načítavam beh…" />
            )}
          </div>
          {opened !== undefined ? (
            <div className="inbox-side">
              <PlanDetailTabs
                slot={slot}
                item={opened}
                isLeftOut={canExclude(opened) && !selected.has(opened.key)}
                excludedKeys={unselectedKeys(items, selected)}
                onToggleLeftOut={runState === null && !isLocked ? () => toggleLeftOut(opened.key) : null}
                refreshLockedReason={planLockedReason}
                onRefreshPlan={runState === null && onRefreshPlan !== null ? () => leavePlan(onRefreshPlan) : null}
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
              slot={slot}
              run={controls}
              now={new Date()}
              onUndo={props.onUndo}
              onDone={props.onRunClosed}
            />
          </div>
        )}
      </div>
      {confirming && run === null && !isLocked && (
        <ConfirmModal
          title={confirm.title(counts)}
          confirmLabel={confirm.label(counts)}
          onConfirm={() => {
            setConfirming(false)
            props.onApply([...unselectedKeys(items, selected)])
          }}
          onCancel={() => setConfirming(false)}
        >
          <PlanConfirmBody
            items={items}
            selected={selected}
            overwrites={confirm.overwrites}
            removesEmptyFolders={confirm.removesEmptyFolders}
          />
          {queue.isBusy && <p className="muted">{QUEUE_NOTE}</p>}
        </ConfirmModal>
      )}
    </div>
  )
}

/** The search, filter and open groups over a plan or run; search and filter start anew whenever `owner` changes. */
export function usePlanViewState(owner: unknown): [PlanViewState, (change: Partial<PlanViewState>) => void] {
  const [state, setState] = useState({ owner, search: NO_SEARCH, groups: NO_GROUPS })
  if (state.owner !== owner) setState({ ...state, owner, search: NO_SEARCH })
  return [state, (change) => setState((current) => ({ ...current, ...change }))]
}
