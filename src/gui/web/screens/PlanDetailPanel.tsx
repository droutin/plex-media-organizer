import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import type { PlanSlot } from '../../protocol.ts'
import { fetchPlanDetail } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { ImageCard, NfoDiff, TagTable } from '../components/PlanDetailParts.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { fileName } from '../runText.ts'

export interface PlanDetailPanelProps {
  slot: PlanSlot
  source: string
  /** Whether the clicked plan item is left out of the run; the detail's own video row may belong to another item. */
  itemExcluded: boolean
  excludedSources: ReadonlySet<string>
  onClose: () => void
  onError: (error: unknown) => void
}

export function PlanDetailPanel({ slot, source, itemExcluded, excludedSources, onClose, onError }: PlanDetailPanelProps) {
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
    fetchPlanDetail(slot, source).then(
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
  }, [slot, source])

  return (
    <aside className="detail-panel" role="dialog" aria-modal="false" aria-labelledby="detail-title">
      <header className="detail-header">
        <h2 id="detail-title">Detail položky</h2>
        <Button kind="quiet" icon={X} ref={closeRef} onClick={onClose}>
          Zavrieť
        </Button>
      </header>
      {detail === null ? <BusyBar label="Načítavam detail…" /> : <DetailBody detail={detail} excluded={itemExcluded} excludedSources={excludedSources} />}
    </aside>
  )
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
      {excluded && <Notice tone="info">Vynechané z behu: kroky tejto položky sa nespravia. Pri obrázkoch a titulkoch nižšie je označené, ktoré sa vynechajú.</Notice>}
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
          <TagTable fields={tags.fields} />
        </section>
      )}
      {(detail.artwork.length > 0 || cover !== null) && (
        <section>
          <h3>Obrázky</h3>
          <ul className="detail-artwork">
            {cover !== null && (
              <ImageCard
                src={cover.src}
                previousPath={null}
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
                previousPath={image.previousPath}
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
              {nfo.previous === null ? <pre className="detail-nfo">{nfo.content}</pre> : <NfoDiff before={nfo.previous} after={nfo.content} />}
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
