import { useEffect, useRef, useState } from 'react'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import { fetchPlanDetail } from '../api.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'

export interface PlanDetailPanelProps {
  source: string
  excluded: boolean
  onClose: () => void
  onError: (error: unknown) => void
}

export function PlanDetailPanel({ source, excluded, onClose, onError }: PlanDetailPanelProps) {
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
    fetchPlanDetail(source).then(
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
      {detail === null ? <p className="muted">Načítavam detail…</p> : <DetailBody detail={detail} excluded={excluded} />}
    </aside>
  )
}

function DetailBody({ detail, excluded }: { detail: PlanItemDetail; excluded: boolean }) {
  const { tags } = detail
  return (
    <>
      {excluded && <p className="muted">Vylúčené z behu: presun, tagy a NFO tohto videa sa nespravia.</p>}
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
          {tags.container === 'MKV' && tags.coverUrl !== null && (
            <figure className="detail-cover">
              <img src={tags.coverUrl} loading="lazy" alt="Obal vložený do MKV" />
              <figcaption className="muted">Obal vložený do MKV</figcaption>
            </figure>
          )}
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
      {detail.artwork.length > 0 && (
        <section>
          <h3>Obrázky</h3>
          <ul className="detail-artwork">
            {detail.artwork.map((image) => (
              <li key={image.destination} className="detail-art-card">
                <img src={image.previewUrl} loading="lazy" alt={image.fileName} />
                <span className="path">{image.fileName}</span>
                {image.hidden && <span className="detail-tag">skrytý</span>}
                <StatusBadge status={image.status} />
                <span className="muted">{image.reason}</span>
              </li>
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
                <span className="path">{fileNameOf(nfo.destination)}</span> <StatusBadge status={nfo.status} />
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
          <h3>Sidecary</h3>
          <ul className="detail-sidecars">
            {detail.sidecars.map((sidecar) => (
              <li key={sidecar.destination}>
                <span className="path">
                  {sidecar.source} → {sidecar.destination}
                </span>{' '}
                <StatusBadge status={sidecar.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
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

function fileNameOf(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
