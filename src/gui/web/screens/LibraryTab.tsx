import { Check, CircleAlert, Inbox, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { PlanItem } from '../../../core/planItems.ts'
import type { LibraryPlanRequest, PlanOutputs } from '../../protocol.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { NfoChip } from '../components/NfoChip.tsx'
import { PlanConfirmBody } from '../components/PlanConfirmBody.tsx'
import { OutputsModal } from './OutputsModal.tsx'
import { PlanningProgress } from '../components/PlanningProgress.tsx'
import { PosterThumb } from '../components/PosterThumb.tsx'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { TreeTable } from '../components/TreeTable.tsx'
import { TAB_LABELS } from '../labels.ts'
import type { LibraryRowInfo, LibraryView } from '../libraryRows.ts'
import { canExclude, itemCountLabel } from '../runText.ts'
import { excludedFromSelection } from '../tree.ts'
import { useImageCache } from '../useImageCache.ts'
import { usePlanConfirmation } from '../usePlanConfirmation.ts'
import type { LibraryPlanState, ScanState } from '../useWorkspace.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanTree } from './PlanTree.tsx'
import { RunProgress, type ApplyStart } from './RunProgress.tsx'

export interface LibraryTabProps {
  tab: LibraryPlanState['tab']
  scan: ScanState<LibraryView>
  libraryPlan: LibraryPlanState | null
  onSelectedChange: (selected: ReadonlySet<string>) => void
  /** The run on the screen, or null while the library or its plan is. */
  run: ApplyStart | null
  /** The outputs chosen for the previous library plan in this session. */
  lastOutputs: PlanOutputs | null
  onPlan: (request: LibraryPlanRequest) => void
  onCancelPlan: () => void
  onRetryPlan: () => void
  onRescan: () => void
  onApply: (excludedSources: string[]) => void
  onRunFinished: () => void
  onRunClosed: () => void
  onRunLost: () => void
  onRunFailed: (error: unknown) => void
  onError: (error: unknown) => void
}

export function LibraryTab({
  tab,
  scan,
  libraryPlan,
  onSelectedChange,
  run,
  lastOutputs,
  onPlan,
  onCancelPlan,
  onRetryPlan,
  onRescan,
  onApply,
  onRunFinished,
  onRunClosed,
  onRunLost,
  onRunFailed,
  onError,
}: LibraryTabProps) {
  const ownPlan = libraryPlan?.tab === tab ? libraryPlan : null

  if (run !== null) {
    return (
      <RunProgress
        run={{ kind: 'apply', slot: 'library', mode: 'Tag', start: run }}
        onFinished={onRunFinished}
        onExit={onRunClosed}
        onLost={onRunLost}
        onError={onRunFailed}
      />
    )
  }
  if (ownPlan !== null) {
    const { plan } = ownPlan
    switch (plan.kind) {
      case 'planning':
        return <PlanningProgress title={`${TAB_LABELS[tab]}: príprava plánu`} progress={plan.progress} onError={onError} />
      case 'closing':
        return (
          <>
            <PageHeader title="Kontrola plánu" />
            <div className="page-body">
              <BusyBar label="Zatváram plán…" />
            </div>
          </>
        )
      case 'lost':
        return (
          <>
            <PageHeader title={`${TAB_LABELS[tab]}: príprava plánu`} />
            <div className="page-body">
              <Notice tone="danger" role="alert">
                {plan.message}
              </Notice>
              <div className="actions">
                <Button kind="primary" icon={RefreshCw} onClick={onRetryPlan}>
                  Skúsiť znova
                </Button>
              </div>
            </div>
          </>
        )
      case 'ready':
        return (
          <LibraryReview
            items={plan.items}
            selected={plan.selected}
            onSelectedChange={onSelectedChange}
            overwrite={ownPlan.overwrite}
            onCancel={onCancelPlan}
            onApply={onApply}
            onError={onError}
          />
        )
    }
  }
  switch (scan.kind) {
    case 'scanning':
      return (
        <>
          <PageHeader title={TAB_LABELS[tab]} />
          <div className="page-body">
            <BusyBar label="Prechádzam knižnicu…" />
          </div>
        </>
      )
    case 'error':
      return (
        <>
          <PageHeader title={TAB_LABELS[tab]} />
          <EmptyState
            icon={CircleAlert}
            title="Knižnica sa nedá prejsť"
            text={scan.reason}
            action={
              <Button icon={RefreshCw} onClick={onRescan}>
                Skúsiť znova
              </Button>
            }
          />
        </>
      )
    case 'ready':
      return (
        <LibraryScan
          tab={tab}
          view={scan.view}
          warnings={scan.warnings}
          blockedBy={libraryPlan === null ? null : libraryPlan.tab}
          lastOutputs={lastOutputs}
          onPlan={onPlan}
          onError={onError}
        />
      )
  }
}

function LibraryScan({
  tab,
  view,
  warnings,
  blockedBy,
  lastOutputs,
  onPlan,
  onError,
}: {
  tab: LibraryPlanState['tab']
  view: LibraryView
  warnings: Array<{ path: string; reason: string }>
  /** The tab whose library plan is open; the session holds one at a time. */
  blockedBy: LibraryPlanState['tab'] | null
  lastOutputs: PlanOutputs | null
  onPlan: (request: LibraryPlanRequest) => void
  onError: (error: unknown) => void
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [infoId, setInfoId] = useState<string | null>(null)
  const [asking, setAsking] = useState<Pick<LibraryPlanRequest, 'overwrite' | 'refresh'> | null>(null)
  const loadImage = useImageCache(view)
  const info = infoId === null ? undefined : view.infos.get(infoId)
  const disabled = selected.size === 0 || blockedBy !== null
  const videos = [...selected]

  return (
    <>
      <PageHeader
        title={TAB_LABELS[tab]}
        subtitle={selected.size === 0 ? 'Nič nie je vybrané.' : `Vybrané videá: ${selected.size}`}
        actions={
          <>
            <Button
              icon={RefreshCw}
              disabled={disabled}
              title="Prepíše aj existujúce NFO a obrázky, pôvodné uloží do zálohy."
              onClick={() => setAsking({ overwrite: 'all', refresh: true })}
            >
              Pregenerovať
            </Button>
            <Button
              kind="primary"
              icon={Check}
              disabled={disabled}
              title="Doplní len chýbajúce NFO a obrázky."
              onClick={() => setAsking({ overwrite: 'none', refresh: false })}
            >
              Doplniť chýbajúce
            </Button>
          </>
        }
      />
      <div className="page-body">
      <ScanWarnings warnings={warnings} />
      {blockedBy !== null && <Notice tone="info">Najprv dokonči alebo zruš plán na stránke {TAB_LABELS[blockedBy]}.</Notice>}
      <div className="library-layout">
        <TreeTable
          nodes={view.tree}
          selected={selected}
          onSelectedChange={setSelected}
          labelHeader="Názov"
          dimUnselected={false}
          activeId={infoId}
          onRowClick={(node) => setInfoId(node.id)}
          columns={[
            { header: 'NFO', cell: (node) => nfoCell(view.infos.get(node.id)) },
            { header: 'Obrázky', cell: (node) => <span className="count">{view.infos.get(node.id)?.imagesText}</span> },
            { header: 'Plagát', cell: (node) => posterCell(view.infos.get(node.id), loadImage) },
          ]}
        />
        <InfoBox info={info} />
      </div>
      </div>
      {asking !== null && (
        <OutputsModal
          action={asking.overwrite === 'all' ? 'Pregenerovať' : 'Doplniť chýbajúce'}
          last={lastOutputs}
          onConfirm={(outputs) => {
            setAsking(null)
            onPlan({ tab, videos, ...asking, outputs })
          }}
          onCancel={() => setAsking(null)}
          onError={onError}
        />
      )}
    </>
  )
}

function nfoCell(info: LibraryRowInfo | undefined) {
  if (info === undefined || info.nfo === null) return null
  return <NfoChip nfo={info.nfo} />
}

function posterCell(info: LibraryRowInfo | undefined, load: (path: string) => Promise<string>) {
  if (info === undefined || info.posterPath === null) return null
  return <PosterThumb path={info.posterPath} alt={`Plagát: ${info.title}`} load={load} />
}

function InfoBox({ info }: { info: LibraryRowInfo | undefined }) {
  return (
    <aside className="info-box" aria-label="Popis vybraného riadku">
      {info === undefined ? (
        <p className="muted">Klikni na riadok pre popis z NFO.</p>
      ) : (
        <>
          <h3>{info.title}</h3>
          {info.nfo !== null && (
            <p>
              <NfoChip nfo={info.nfo} />
            </p>
          )}
          <p>{info.plot ?? <span className="muted">NFO nemá popis.</span>}</p>
        </>
      )}
    </aside>
  )
}

function LibraryReview({
  items,
  selected,
  onSelectedChange,
  overwrite,
  onCancel,
  onApply,
  onError,
}: {
  items: readonly PlanItem[]
  selected: ReadonlySet<string>
  onSelectedChange: (selected: ReadonlySet<string>) => void
  overwrite: LibraryPlanRequest['overwrite']
  onCancel: () => void
  onApply: (excludedSources: string[]) => void
  onError: (error: unknown) => void
}) {
  const { confirming, setConfirming } = usePlanConfirmation(items)
  const excluded = useMemo(() => excludedFromSelection(items, selected), [items, selected])
  const anyIncluded = items.some((item) => canExclude(item) && selected.has(item.key))

  if (items.length === 0) {
    return (
      <>
        <PageHeader title="Kontrola plánu" />
        <EmptyState
          icon={Inbox}
          title="Pre vybrané videá nie je čo zapísať."
          action={
            <Button kind="primary" onClick={onCancel}>
              Zavrieť plán
            </Button>
          }
        />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="Kontrola plánu"
        subtitle={itemCountLabel(items.length)}
        actions={
          <>
            <Button onClick={onCancel}>Zrušiť</Button>
            <Button kind="primary" icon={Check} disabled={!anyIncluded} onClick={() => setConfirming(true)}>
              Zapísať…
            </Button>
          </>
        }
      />
      <div className="page-body">
        <PlanTree
          slot="library"
          items={items}
          selected={selected}
          onSelectedChange={onSelectedChange}
          paused={confirming}
          onError={onError}
        />
      </div>
      {confirming && (
        <ConfirmModal title="Zapísať metadáta?" confirmLabel="Zapísať" onConfirm={() => onApply(excluded)} onCancel={() => setConfirming(false)}>
          <PlanConfirmBody items={items} selected={selected} overwrites={overwrite === 'all'} />
        </ConfirmModal>
      )}
    </>
  )
}
