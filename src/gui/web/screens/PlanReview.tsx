import { useState } from 'react'
import { filterByStatus, STATUS_FILTERS } from '../../../core/planSummary.ts'
import type { RunMode } from '../../../core/types.ts'
import type { PlanEvent, PlanRowView } from '../../protocol.ts'
import { closePlan } from '../api.ts'
import { StatusBadge, StatusSummary } from '../components/StatusBadge.tsx'
import { ConfirmModal } from './ConfirmModal.tsx'
import { PlanDetailPanel } from './PlanDetailPanel.tsx'

export type PlanSummary = Extract<PlanEvent, { type: 'plan' }>['summary']

export interface PlanReviewProps {
  mode: RunMode
  rows: PlanRowView[]
  summary: PlanSummary
  onApply: (excludedSources: string[]) => void
  onExit: () => void
  onError: (error: unknown) => void
}

const TITLES: Record<RunMode, string> = {
  Preview: 'Preview — kontrola plánu',
  Apply: 'Apply — kontrola plánu',
  Tag: 'Tag — kontrola zápisu metadát',
}

export function PlanReview({ mode, rows, summary, onApply, onExit, onError }: PlanReviewProps) {
  const [filter, setFilter] = useState<(typeof STATUS_FILTERS)[number]>('All')
  const [excludedSources, setExcludedSources] = useState<ReadonlySet<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [detailSource, setDetailSource] = useState<string | null>(null)
  const filteredRows = filterByStatus(rows, filter)
  const processedCount = rows.filter((row) => row.status === 'Planned' && !excludedSources.has(row.source)).length

  function toggleExclude(source: string) {
    setExcludedSources((current) => {
      const next = new Set(current)
      if (next.has(source)) next.delete(source)
      else next.add(source)
      return next
    })
  }

  async function leave() {
    setLeaving(true)
    setDetailSource(null)
    try {
      await closePlan()
      onExit()
    } catch (error) {
      setLeaving(false)
      onError(error)
    }
  }

  return (
    <section className="card">
      <h2>{TITLES[mode]}</h2>
      <div className="filters" role="group" aria-label="Filter podľa stavu">
        {STATUS_FILTERS.map((candidate) => (
          <button
            key={candidate}
            type="button"
            className="segment"
            aria-pressed={candidate === filter}
            onClick={() => setFilter(candidate)}
          >
            {candidate} ({countFor(candidate, rows.length, summary)})
          </button>
        ))}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {mode !== 'Preview' && <th scope="col">Zahrnúť</th>}
              <th scope="col">Status</th>
              <th scope="col">Typ</th>
              <th scope="col">Zdroj</th>
              <th scope="col">Cieľ</th>
              <th scope="col">Dôvod</th>
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row) => {
              const excluded = excludedSources.has(row.source)
              return (
                <tr
                  key={`${row.action}|${row.source}|${row.destination}`}
                  className={excluded ? 'excluded' : undefined}
                  onClick={() => {
                    // The session is saving the preview log while leaving and rejects detail requests.
                    if (!leaving) setDetailSource(row.source)
                  }}
                >
                  {mode !== 'Preview' && (
                    <td onClick={(event) => event.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={!excluded}
                        aria-label={`Zahrnúť ${row.source}`}
                        onChange={() => toggleExclude(row.source)}
                      />
                    </td>
                  )}
                  <td>
                    <StatusBadge status={row.status} />
                  </td>
                  <td>{row.mediaType}</td>
                  <td className="path" title={row.source}>
                    <button type="button" className="link">
                      {row.source}
                    </button>
                  </td>
                  <td className="path" title={row.destination}>
                    {row.destination}
                  </td>
                  <td title={row.reason}>{row.reason}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {filteredRows.length === 0 && <p className="muted">Žiadne riadky.</p>}
      <h3>Súhrn</h3>
      <StatusSummary summary={summary} />
      <div className="actions">
        {mode !== 'Preview' && (
          <button
            type="button"
            className="primary"
            disabled={leaving || processedCount === 0}
            onClick={() => {
              // Both the panel and the modal close on Esc; only one may be open.
              setDetailSource(null)
              setConfirming(true)
            }}
          >
            Spustiť zápis
          </button>
        )}
        <button type="button" disabled={leaving} onClick={() => void leave()}>
          Späť do menu
        </button>
      </div>
      {detailSource !== null && (
        <PlanDetailPanel
          source={detailSource}
          excludedSources={excludedSources}
          onClose={() => setDetailSource(null)}
          onError={onError}
        />
      )}
      {confirming && (
        <ConfirmModal
          title={mode === 'Tag' ? 'Spustiť zápis metadát?' : 'Spustiť zápis?'}
          onConfirm={() => onApply([...excludedSources])}
          onCancel={() => setConfirming(false)}
        >
          <p>Režim: {mode}</p>
          <p>Spracuje sa plánovaných riadkov: {processedCount}</p>
          <p>Vylúčených zdrojov: {excludedSources.size}</p>
        </ConfirmModal>
      )}
    </section>
  )
}

function countFor(filter: (typeof STATUS_FILTERS)[number], total: number, summary: PlanSummary): number {
  if (filter === 'All') return total
  return summary.find(([status]) => status === filter)?.[1] ?? 0
}
