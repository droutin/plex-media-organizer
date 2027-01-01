import { CircleAlert, Film, Inbox, Plus, RefreshCw, Search, Tv } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PlanItem } from '../../../core/planItems.ts'
import type { LibraryPlanRequest, PlanOutputs } from '../../protocol.ts'
import { fetchVideoTags } from '../api.ts'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { LibraryGrid } from '../components/LibraryGrid.tsx'
import { LibraryTable, type LibraryRowsProps } from '../components/LibraryTable.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { PlanToolbar } from '../components/PlanToolbar.tsx'
import { QueueNotices, type PlaceQueue } from '../components/QueueNotices.tsx'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { ViewSwitch, type LibraryViewMode } from '../components/ViewSwitch.tsx'
import { TAB_LABELS } from '../labels.ts'
import { keepSelection, libraryFilters, libraryTable, type LibraryFilter, type LibraryView } from '../libraryView.ts'
import type { LibraryPlanState } from '../planState.ts'
import { useRuns } from '../RunsProvider.tsx'
import { itemCountLabel, librarySubtitle, writeLabel } from '../runText.ts'
import { createTagQueue, type TagQueue } from '../tagQueue.ts'
import { expandedDefault } from '../tree.ts'
import { useImageCache } from '../useImageCache.ts'
import type { ScanState, ShownRun } from '../useWorkspace.ts'
import { LibraryDetail, type AudioRunProps } from './LibraryDetail.tsx'
import { OutputsModal } from './OutputsModal.tsx'
import { PlanRunView, usePlanViewState, type PlanRunViewProps } from './PlanRunView.tsx'

export interface LibraryScreenProps {
  tab: LibraryPlanState['tab']
  scan: ScanState<LibraryView>
  libraryPlan: LibraryPlanState | null
  viewMode: LibraryViewMode
  onViewModeChange: (viewMode: LibraryViewMode) => void
  /** The operation the server is busy with; each one may hold other videos. */
  activeRunId: string | null
  /** Counts the ends of runs. */
  runEnds: number
  /** The selection in the plan. */
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** The run on the screen, or null while the library or its plan is. */
  run: ShownRun | null
  queue: PlaceQueue
  /** The outputs chosen for the previous library plan in this session. */
  lastOutputs: PlanOutputs | null
  onPlan: (request: LibraryPlanRequest) => void
  onCancelPlan: () => void
  onRetryPlan: () => void
  onRescan: () => void
  onApply: (excludedKeys: string[]) => void
  onRunClosed: () => void
  onError: (error: unknown) => void
  /** Opens the undo dialog of the run that wrote this log. */
  onUndo: (logPath: string) => void
  audio: AudioRunProps
}

const NO_ITEMS: PlanItem[] = []
const NO_KEYS: ReadonlySet<string> = new Set()

/** A library page: its titles, then their plan and the run over it. It stays mounted, so what was chosen on it is kept. */
export function LibraryScreen(props: LibraryScreenProps) {
  const { tab, scan, libraryPlan, run, queue, onError } = props
  const title = TAB_LABELS[tab]
  const view = scan.kind === 'ready' ? scan.view : null
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<LibraryFilter>('all')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(NO_KEYS)
  const [openedId, setOpenedId] = useState<string | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(NO_KEYS)
  const [asking, setAsking] = useState<Pick<LibraryPlanRequest, 'overwrite' | 'refresh'> | null>(null)
  const [hasAudioEdits, setHasAudioEdits] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const loadImage = useImageCache(view)

  const [tags] = useState(() => createTagQueue(fetchVideoTags))
  // a run that began and ended between two statuses changes only the count of ends
  useEffect(() => tags.resume(), [props.activeRunId, props.runEnds])
  useEffect(() => {
    if (scan.kind === 'scanning') tags.forget()
  }, [scan])

  const [seenView, setSeenView] = useState<LibraryView | null>(null)
  if (view !== null && view !== seenView) {
    setSeenView(view)
    if (seenView === null) setExpanded(expandedDefault(view.tree))
    setSelected(keepSelection(view, selected))
    if (openedId !== null && !view.infos.has(openedId)) setOpenedId(null)
    setAsking(null)
  }

  const rows = useMemo(() => (view === null ? [] : libraryTable(view, { query, filter, expanded })), [view, query, filter, expanded])
  const ownPlan = libraryPlan?.tab === tab ? libraryPlan : null
  const planItems = ownPlan?.plan.kind === 'ready' ? ownPlan.plan.items : NO_ITEMS
  const [planViewState, changePlanViewState] = usePlanViewState(run ?? planItems.length > 0)

  if (run !== null || planItems.length > 0) {
    return (
      <LibraryPlanRun
        tab={tab}
        slot="library"
        title={title}
        subtitle={() => itemCountLabel(planItems.length)}
        tableLabel="Plán zápisu metadát"
        items={planItems}
        selected={ownPlan?.plan.kind === 'ready' ? ownPlan.plan.selected : NO_KEYS}
        onSelectedChange={props.onSelectedChange}
        viewState={planViewState}
        onViewStateChange={changePlanViewState}
        run={run}
        queue={queue}
        confirm={{
          label: (counts) => writeLabel(counts.taken),
          title: () => 'Zapísať metadáta?',
          overwrites: ownPlan?.overwrite === 'all',
          removesEmptyFolders: false,
        }}
        extraAction={{ label: 'Zrušiť', onClick: props.onCancelPlan }}
        onApply={props.onApply}
        onRefreshPlan={null}
        onUndo={props.onUndo}
        onRunClosed={props.onRunClosed}
        // titles a filter hides would stay selected and be written again by the next run
        onRunFinished={() => setSelected(NO_KEYS)}
        onError={onError}
      />
    )
  }
  if (ownPlan !== null) return planState(ownPlan.plan)
  switch (scan.kind) {
    case 'scanning':
      return (
        <>
          <PageHeader title={title} />
          <EmptyState icon={Search} title="Prechádzam knižnicu…" progress={<progress aria-label="Prechádzam knižnicu" />} />
        </>
      )
    case 'error':
      return (
        <>
          <PageHeader title={title} />
          <EmptyState
            icon={CircleAlert}
            title="Knižnica sa nedá prejsť"
            text={scan.reason}
            action={
              <Button icon={RefreshCw} onClick={props.onRescan}>
                Skúsiť znova
              </Button>
            }
          />
        </>
      )
    case 'ready':
      return library(scan)
  }

  /** The page while its plan has nothing to review. */
  function planState(plan: LibraryPlanState['plan']) {
    switch (plan.kind) {
      case 'planning':
        return <PlanningProgress title={title} subtitle="Pripravujem plán" runId={plan.runId} progress={plan.progress} control={plan.control} onError={onError} />
      case 'closing':
        return (
          <>
            <PageHeader title={title} />
            <EmptyState icon={Inbox} title="Zatváram plán…" progress={<progress aria-label="Zatváram plán" />} />
          </>
        )
      case 'lost':
        return (
          <>
            <PageHeader title={title} subtitle="Plán nie je pripravený" />
            <EmptyState
              icon={CircleAlert}
              title="Spojenie s prípravou plánu sa prerušilo"
              text={<span role="alert">{plan.message}</span>}
              action={
                <Button kind="primary" icon={RefreshCw} onClick={props.onRetryPlan}>
                  Skúsiť znova
                </Button>
              }
            />
          </>
        )
      case 'ready':
        return (
          <>
            <PageHeader title={title} />
            <EmptyState
              icon={Inbox}
              title="Pre vybrané videá nie je čo zapísať."
              action={
                <Button kind="primary" onClick={props.onCancelPlan}>
                  Zavrieť plán
                </Button>
              }
            />
          </>
        )
    }
  }

  function library({ view, warnings }: Extract<ScanState<LibraryView>, { kind: 'ready' }>) {
    const subtitle = librarySubtitle(tab, view.tree.length, selected.size)
    if (view.tree.length === 0) {
      return (
        <>
          <PageHeader title={title} subtitle={subtitle} />
          <div className="library-notices">
            <QueueNotices {...queue} />
            <ScanWarnings warnings={warnings} />
          </div>
          <EmptyState
            icon={tab === 'movies' ? Film : Tv}
            title={tab === 'movies' ? 'Žiadne filmy' : 'Žiadne seriály'}
            text="Najprv usporiadaj nové videá alebo skontroluj priečinok v Nastaveniach."
          />
        </>
      )
    }
    const disabled = selected.size === 0 || libraryPlan !== null || queue.isBusy || hasAudioEdits
    const unsavedReason = hasAudioEdits ? 'Najprv ulož alebo zahoď zmeny zvukových stôp.' : null
    const opened = openedId === null ? undefined : view.infos.get(openedId)
    const shared: LibraryRowsProps = {
      rows,
      selected,
      onSelectedChange: setSelected,
      activeId: openedId,
      onOpen: setOpenedId,
      label: title,
      onReset: () => {
        setQuery('')
        setFilter('all')
      },
      loadImage,
    }
    return (
      <div className="inbox" ref={page}>
        <EditedVideosReader tags={tags} runEnds={props.runEnds} />
        <PageHeader
          title={title}
          subtitle={subtitle}
          actions={
            <>
              <Button
                icon={RefreshCw}
                disabled={disabled}
                title={unsavedReason ?? 'Prepíše aj existujúce NFO a obrázky, pôvodné uloží do zálohy.'}
                onClick={() => setAsking({ overwrite: 'all', refresh: true })}
              >
                Pregenerovať
              </Button>
              <Button
                kind="primary"
                icon={Plus}
                disabled={disabled}
                title={unsavedReason ?? 'Doplní len chýbajúce NFO a obrázky.'}
                onClick={() => setAsking({ overwrite: 'none', refresh: false })}
              >
                Doplniť chýbajúce
              </Button>
            </>
          }
        />
        <div className="inbox-body">
          <div className="inbox-main">
            <div className="inbox-table">
              <div className="library-notices">
                <QueueNotices {...queue} />
                <ScanWarnings warnings={warnings} />
                {libraryPlan !== null && <Notice tone="info">Najprv dokonči alebo zruš plán na stránke {TAB_LABELS[libraryPlan.tab]}.</Notice>}
              </div>
              <div className="library-toolbar">
                <PlanToolbar query={query} onQueryChange={setQuery} filters={libraryFilters(view)} filter={filter} onFilterChange={setFilter} />
                <ViewSwitch view={props.viewMode} onViewChange={props.onViewModeChange} />
              </div>
              {props.viewMode === 'table' ? <LibraryTable {...shared} onToggleExpanded={toggleExpanded} /> : <LibraryGrid {...shared} />}
            </div>
            {openedId !== null && opened !== undefined && (
              <div className="inbox-side">
                <LibraryDetail
                  id={openedId}
                  info={opened}
                  tags={tags}
                  audio={props.audio}
                  onAudioEditing={setHasAudioEdits}
                  onClose={closeDetail}
                  onError={onError}
                />
              </div>
            )}
          </div>
        </div>
        {asking !== null && (
          <OutputsModal
            action={asking.overwrite === 'all' ? 'Pregenerovať' : 'Doplniť chýbajúce'}
            last={props.lastOutputs}
            onConfirm={(outputs) => {
              setAsking(null)
              props.onPlan({ tab, videos: [...selected], ...asking, outputs })
            }}
            onCancel={() => setAsking(null)}
            onError={onError}
          />
        )}
      </div>
    )
  }

  function toggleExpanded(id: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  function closeDetail() {
    page.current?.querySelector<HTMLElement>('[data-row][aria-current]')?.focus()
    setOpenedId(null)
  }
}

/** Has the videos of an audio run read again after it; a component of its own, so the events of runs leave the titles alone. */
function EditedVideosReader({ tags, runEnds }: { tags: TagQueue; runEnds: number }) {
  const { state, hasEndedUnseen } = useRuns().audio
  // a run that failed as a whole is gone from the page once it has ended
  const edited = useRef<string[]>([])
  useEffect(() => {
    if (state.items.length > 0) edited.current = state.items.map((item) => item.key)
  }, [state.items])
  useEffect(() => {
    // which videos an unseen run changed is not known
    tags.forget(hasEndedUnseen ? undefined : edited.current)
    edited.current = []
  }, [runEnds, hasEndedUnseen])
  return null
}

/** Reads the runs only while the plan or run is up, so their events leave the titles alone. */
function LibraryPlanRun({
  tab,
  onRunFinished,
  ...props
}: Omit<PlanRunViewProps, 'controls'> & { tab: LibraryScreenProps['tab']; onRunFinished: () => void }) {
  const controls = useRuns()[tab]
  // a run that failed as a whole has neither
  const isFinished = controls.state.outcome !== null || controls.hasEndedUnseen
  useEffect(() => {
    if (isFinished) onRunFinished()
  }, [isFinished])
  return <PlanRunView {...props} controls={controls} />
}
