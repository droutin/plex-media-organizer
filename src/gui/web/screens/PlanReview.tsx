import { useEffect, useState } from 'react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import { filterByStatus, STATUS_FILTERS } from '../../../core/planSummary.ts'
import type { RunMode } from '../../../core/types.ts'
import { closePlan, getConfig } from '../api.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { MODE_LABELS, STATUS_LABELS } from '../labels.ts'
import {
  canExclude,
  countExcludedItems,
  countPlannedSteps,
  emptyPlanText,
  isItemExcluded,
  selectionState,
  withItemsExcluded,
  itemCountLabel,
  stepsSentence,
  undoHint,
} from '../runText.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanDetailPanel } from './PlanDetailPanel.tsx'

export interface PlanReviewProps {
  mode: RunMode
  items: PlanItem[]
  onApply: (excludedSources: string[]) => void
  onExit: () => void
  onOpenSettings: () => void
  onError: (error: unknown) => void
}

type Filter = (typeof STATUS_FILTERS)[number]

const TITLES: Record<RunMode, string> = {
  Preview: 'Náhľad usporiadania',
  Apply: 'Usporiadať: kontrola plánu',
  Tag: 'Doplniť metadáta: kontrola plánu',
}

const CONFIRM_TITLES: Record<Exclude<RunMode, 'Preview'>, string> = {
  Apply: 'Usporiadať videá?',
  Tag: 'Doplniť metadáta?',
}

const EMPTY_SET: ReadonlySet<string> = new Set()

export function PlanReview({ mode, items, onApply, onExit, onOpenSettings, onError }: PlanReviewProps) {
  const [filter, setFilter] = useState<Filter>('All')
  const [excludedSources, setExcludedSources] = useState<ReadonlySet<string>>(EMPTY_SET)
  const [confirming, setConfirming] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [detailItem, setDetailItem] = useState<PlanItem | null>(null)
  const canWrite = mode !== 'Preview'
  const visibleItems = filterByStatus(items, filter)
  const emptyFolders = useEmptyPlanFolders(items.length === 0)
  const plannedSteps = countPlannedSteps(items, excludedSources)
  const includedItems = items.filter((item) => item.steps.length > 0 && !isItemExcluded(item, excludedSources))
  const excludedCount = countExcludedItems(items, excludedSources)

  function toggleExclude(item: PlanItem) {
    setExcludedSources((current) => withItemsExcluded(current, [item], !isItemExcluded(item, current)))
  }

  // Acts on the rows the filter shows, so a filter plus this box leaves out, say, every item under review.
  const visibleSelection = selectionState(visibleItems, excludedSources)
  function toggleVisible() {
    const runnable = visibleItems.filter(canExclude)
    // From a partial selection a click includes everything, as in Finder and Mail; only a full one clears.
    setExcludedSources((current) => withItemsExcluded(current, runnable, visibleSelection === 'all'))
  }

  async function leave(then: () => void) {
    setLeaving(true)
    setDetailItem(null)
    try {
      await closePlan()
      then()
    } catch (error) {
      setLeaving(false)
      onError(error)
    }
  }

  if (items.length === 0) {
    return (
      <section className="card">
        <h2>{TITLES[mode]}</h2>
        <p>{emptyPlanText(mode, emptyFolders)}</p>
        <div className="actions">
          <button type="button" disabled={leaving} onClick={() => void leave(onExit)}>
            Späť do menu
          </button>
          <button type="button" className="primary" disabled={leaving} onClick={() => void leave(onOpenSettings)}>
            Otvoriť nastavenia
          </button>
        </div>
      </section>
    )
  }

  return (
    <section className="card">
      <h2>{TITLES[mode]}</h2>
      <p className="muted">
        {itemCountLabel(items.length)}
        {plannedSteps.length > 0 && ` · ${stepsSentence(plannedSteps, 'all')}`}
      </p>
      <div className="filters" role="group" aria-label="Filter podľa stavu">
        {STATUS_FILTERS.map((candidate) => {
          const count = filterByStatus(items, candidate).length
          if (count === 0 && candidate !== filter) return null
          return (
            <button
              key={candidate}
              type="button"
              className="segment"
              aria-pressed={candidate === filter}
              onClick={() => setFilter(candidate)}
            >
              {candidate === 'All' ? 'Všetko' : STATUS_LABELS[candidate]} <span className="count">{count}</span>
            </button>
          )
        })}
      </div>
      <div className="table-wrap">
        <table className="plan-table">
          <thead>
            <tr>
              {canWrite && (
                <th scope="col" className="col-include">
                  {visibleItems.some(canExclude) && (
                    <input
                      type="checkbox"
                      ref={(box) => {
                        if (box) box.indeterminate = visibleSelection === 'some'
                      }}
                      checked={visibleSelection === 'all'}
                      title={visibleSelection === 'all' ? 'Vynechať všetky zobrazené' : 'Zahrnúť všetky zobrazené'}
                      aria-label={visibleSelection === 'all' ? 'Vynechať všetky zobrazené' : 'Zahrnúť všetky zobrazené'}
                      onChange={toggleVisible}
                    />
                  )}
                </th>
              )}
              <th scope="col">Video</th>
              <th scope="col">Cieľový priečinok</th>
              <th scope="col">Kroky</th>
              <th scope="col">Stav</th>
            </tr>
          </thead>
          <tbody>
            {visibleItems.map((item) => {
              const excluded = canExclude(item) && isItemExcluded(item, excludedSources)
              return (
                <tr
                  key={item.key}
                  className={excluded ? 'excluded' : undefined}
                  onClick={() => {
                    // The session is saving the preview log while leaving and rejects detail requests.
                    if (!leaving) setDetailItem(item)
                  }}
                >
                  {canWrite && (
                    <td className="col-include" onClick={(event) => event.stopPropagation()}>
                      {canExclude(item) && (
                        <input
                          type="checkbox"
                          checked={!excluded}
                          aria-label={`Zahrnúť ${item.name}`}
                          onChange={() => toggleExclude(item)}
                        />
                      )}
                    </td>
                  )}
                  <td>
                    <button type="button" className="item-name" title={item.key}>
                      {item.name}
                    </button>
                    {item.kind === 'folder' && <div className="muted small">spoločné pre všetky epizódy</div>}
                    {item.kind !== 'folder' && item.from !== item.name && <div className="muted small">z {item.from}</div>}
                    {[item.reason, ...item.notes]
                      .filter((text) => text !== '')
                      .map((text) => (
                        <div key={text} className="muted small">
                          {text}
                        </div>
                      ))}
                  </td>
                  <td className="path" title={item.folder}>
                    {item.folder}
                  </td>
                  <td className="small">{item.steps.length > 0 ? stepsSentence(item.steps, 'repeated') : <span className="muted">žiadne</span>}</td>
                  <td>
                    <StatusBadge status={item.status} />
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="actions">
        <button type="button" disabled={leaving} onClick={() => void leave(onExit)}>
          Späť do menu
        </button>
        {canWrite && (
          <button
            type="button"
            className="primary"
            disabled={leaving || includedItems.length === 0}
            onClick={() => {
              // Both the panel and the modal close on Esc; only one may be open.
              setDetailItem(null)
              setConfirming(true)
            }}
          >
            {MODE_LABELS[mode]}…
          </button>
        )}
      </div>
      {detailItem !== null && (
        <PlanDetailPanel
          source={detailItem.key}
          itemExcluded={canExclude(detailItem) && isItemExcluded(detailItem, excludedSources)}
          excludedSources={excludedSources}
          onClose={() => setDetailItem(null)}
          onError={onError}
        />
      )}
      {confirming && canWrite && (
        <ConfirmModal
          title={CONFIRM_TITLES[mode]}
          confirmLabel={MODE_LABELS[mode]}
          onConfirm={() => onApply([...excludedSources])}
          onCancel={() => setConfirming(false)}
        >
          <p>
            {itemCountLabel(includedItems.length)}: {stepsSentence(plannedSteps, 'all')}.
          </p>
          {excludedCount > 0 && <p className="muted">Vynechané položky: {excludedCount}.</p>}
          <p className="muted">{undoHint(plannedSteps)}</p>
        </ConfirmModal>
      )}
    </section>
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
