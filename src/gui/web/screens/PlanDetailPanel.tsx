import { useEffect, useRef, useState } from 'react'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import type { PlanStatus } from '../../../core/types.ts'
import { fetchPlanDetail } from '../api.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { fileName } from '../runText.ts'

export interface PlanDetailPanelProps {
  source: string
  /** Whether the clicked plan item is left out of the run; the detail's own video row may belong to another item. */
  itemExcluded: boolean
  excludedSources: ReadonlySet<string>
  onClose: () => void
  onError: (error: unknown) => void
}

export function PlanDetailPanel({ source, itemExcluded, excludedSources, onClose, onError }: PlanDetailPanelProps) {
  const [detail, setDetail] = useState<PlanItemDetail | null>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const latest = useRef({ onClose, onError })
  latest.current = { onClose, onError }

  useEffect(() => {
    closeRef.current?.focus()
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') latest.current.onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    let ignore = false
    setDetail(null)
    fetchPlanDetail('inbox', source).then(
      (loaded) => {
        if (!ignore) setDetail(loaded)
      },
      (error: unknown) => {
        if (ignore) return
        latest.current.onError(error)
        latest.current.onClose()
      },
    )
    return () => {
      ignore = true
    }
  }, [source])

  return (
    <aside className="detail-panel" role="dialog" aria-modal="false" aria-labelledby="detail-title">
      <header className="detail-header">
        <h2 id="detail-title">Detail položky</h2>
        <button type="button" ref={closeRef} onClick={onClose}>
          Zavrieť
        </button>
      </header>
      {detail === null ? <p className="muted">Načítavam detail…</p> : <DetailBody detail={detail} excluded={itemExcluded} excludedSources={excludedSources} />}
    </aside>
  )
}

interface ImageCardProps {
  src: string
  name: string
  hidden: boolean
  excluded: boolean
  status: PlanStatus
  reason: string
}

function DetailBody({
  detail,
  excluded,
  excludedSources,
}: {
  detail: PlanItemDetail
  excluded: boolean
  excludedSources: ReadonlySet<string>
}) {
  const { tags } = detail
  const cover =
    tags?.container === 'MKV' && tags.coverUrl !== null
      ? { src: tags.coverUrl, status: tags.status, reason: tags.reason }
      : null
  return (
    <>
      {excluded && <p className="notice">Vynechané z behu: kroky tejto položky sa nespravia. Pri obrázkoch a titulkoch nižšie je označené, ktoré sa vynechajú.</p>}
      <section>
        <h3>Názov</h3>
        <p>
          <StatusBadge status={detail.row.status} /> <span className="muted">{detail.row.reason}</span>
        </p>
        <Change label="Súbor" from={detail.name.from} to={detail.name.to} />
        <Change label="Priečinok" from={detail.folder.from} to={detail.folder.to} />
      </section>
      {tags !== null && (
        <section>
          <h3>Tagy v súbore</h3>
          <p>
            <strong>{tags.container}</strong> · {tags.title} <StatusBadge status={tags.status} />{' '}
            <span className="muted">{tags.reason}</span>
          </p>
          <table className="detail-fields">
            <tbody>
              {tags.fields.map((field) => (
                <tr key={field.label}>
                  <th scope="row">{field.label}</th>
                  <td>{field.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {(detail.artwork.length > 0 || cover !== null) && (
        <section>
          <h3>Obrázky</h3>
          <ul className="detail-artwork">
            {cover !== null && (
              <ImageCard
                src={cover.src}
                name="cover.jpg (príloha MKV)"
                hidden={false}
                excluded={excluded}
                status={cover.status}
                reason={cover.reason}
              />
            )}
            {detail.artwork.map((image) => (
              <ImageCard
                key={image.destination}
                src={image.previewUrl}
                name={image.fileName}
                hidden={image.hidden}
                excluded={excludedSources.has(image.source)}
                status={image.status}
                reason={image.reason}
              />
            ))}
          </ul>
        </section>
      )}
      {detail.nfos.length > 0 && (
        <section>
          <h3>NFO</h3>
          {detail.nfos.map((nfo) => (
            <details key={nfo.destination}>
              <summary>
                <span className="path">{fileName(nfo.destination)}</span> <StatusBadge status={nfo.status} />
              </summary>
              <p className="muted">{nfo.destination}</p>
              <p className="muted">{nfo.reason}</p>
              <pre className="detail-nfo">{nfo.content}</pre>
            </details>
          ))}
        </section>
      )}
      {detail.sidecars.length > 0 && (
        <section>
          <h3>Titulky a prílohy</h3>
          <ul className="detail-sidecars">
            {detail.sidecars.map((sidecar) => (
              <li key={sidecar.destination}>
                <span className="path">
                  {sidecar.source} → {sidecar.destination}
                </span>{' '}
                <StatusBadge status={sidecar.status} />
                {excludedSources.has(sidecar.source) && <span className="muted"> vynechané</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}

function ImageCard({ src, name, hidden, excluded, status, reason }: ImageCardProps) {
  return (
    <li className="detail-art-card">
      <img src={src} loading="lazy" alt={name} />
      <span className="path">{name}</span>
      {hidden && <span className="detail-tag">skrytý</span>}
      {excluded && <span className="detail-tag">vynechané</span>}
      <StatusBadge status={status} />
      <span className="muted">{reason}</span>
    </li>
  )
}

function Change({ label, from, to }: { label: string; from: string; to: string }) {
  return (
    <p>
      <strong>{label}:</strong>{' '}
      {from === to ? (
        <>
          <span className="path">{to}</span> <span className="muted">(bez zmeny)</span>
        </>
      ) : (
        <span className="path">
          {from} → {to}
        </span>
      )}
    </p>
  )
}
