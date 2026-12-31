import { useMemo, useState } from 'react'
import type { PlanItem } from '../../../core/planItems.ts'
import type { LibraryPlanRequest, PlanOutputs } from '../../protocol.ts'
import { BusyBar } from '../components/BusyBar.tsx'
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
          <section className="card">
            <h2>Kontrola plánu</h2>
            <BusyBar label="Zatváram plán…" />
          </section>
        )
      case 'lost':
        return (
          <section className="card">
            <h2>{TAB_LABELS[tab]}: príprava plánu</h2>
            <p role="alert" className="error-text">
              {plan.message}
            </p>
            <div className="actions">
              <button type="button" className="primary" onClick={onRetryPlan}>
                Skúsiť znova
              </button>
            </div>
          </section>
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
        <section className="card">
          <h2>{TAB_LABELS[tab]}</h2>
          <BusyBar label="Prechádzam knižnicu…" />
        </section>
      )
    case 'error':
      return (
        <section className="card">
          <h2>{TAB_LABELS[tab]}</h2>
          <p className="error-text">{scan.reason}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={onRescan}>
              Skúsiť znova
            </button>
          </div>
        </section>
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
    <section className="card">
      <h2>{TAB_LABELS[tab]}</h2>
      <ScanWarnings warnings={warnings} />
      {blockedBy !== null && <p className="notice">Najprv dokonči alebo zruš plán v záložke {TAB_LABELS[blockedBy]}.</p>}
      <div className="action-bar">
        <span className="muted">{selected.size === 0 ? 'Nič nie je vybrané.' : `Vybrané videá: ${selected.size}`}</span>
        <button
          type="button"
          disabled={disabled}
          title="Prepíše aj existujúce NFO a obrázky, pôvodné uloží do zálohy."
          onClick={() => setAsking({ overwrite: 'all', refresh: true })}
        >
          Pregenerovať
        </button>
        <button
          type="button"
          className="primary"
          disabled={disabled}
          title="Doplní len chýbajúce NFO a obrázky."
          onClick={() => setAsking({ overwrite: 'none', refresh: false })}
        >
          Doplniť chýbajúce
        </button>
      </div>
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
    </section>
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
      <section className="card">
        <h2>Kontrola plánu</h2>
        <p>Pre vybrané videá nie je čo zapísať.</p>
        <div className="actions">
          <button type="button" className="primary" onClick={onCancel}>
            Zavrieť plán
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="card">
      <h2>Kontrola plánu</h2>
      <p className="muted">{itemCountLabel(items.length)}</p>
      <PlanTree
        slot="library"
        items={items}
        selected={selected}
        onSelectedChange={onSelectedChange}
        paused={confirming}
        onError={onError}
      />
      <div className="actions">
        <button type="button" onClick={onCancel}>
          Zrušiť
        </button>
        <button type="button" className="primary" disabled={!anyIncluded} onClick={() => setConfirming(true)}>
          Zapísať…
        </button>
      </div>
      {confirming && (
        <ConfirmModal title="Zapísať metadáta?" confirmLabel="Zapísať" onConfirm={() => onApply(excluded)} onCancel={() => setConfirming(false)}>
          <PlanConfirmBody items={items} selected={selected} overwrites={overwrite === 'all'} />
        </ConfirmModal>
      )}
    </section>
  )
}
