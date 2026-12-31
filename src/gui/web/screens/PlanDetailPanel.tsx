import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import type { PlanStatus } from '../../../core/types.ts'
import type { PlanSlot } from '../../protocol.ts'
import { fetchImageBlobUrl, fetchPlanDetail } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { lineDiff, type DiffLine } from '../lineDiff.ts'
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

interface ImageCardProps {
  src: string
  /** Server path of the image this one replaces, or null when nothing is replaced. */
  previousPath: string | null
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

function ImageCard({ src, previousPath, name, hidden, excluded, status, reason }: ImageCardProps) {
  return (
    <li className="detail-art-card">
      {previousPath === null ? (
        <img src={src} loading="lazy" alt={name} />
      ) : (
        <div className="detail-art-compare">
          <PreviousImage path={previousPath} name={name} />
          <figure>
            <figcaption>Nový</figcaption>
            <img src={src} loading="lazy" alt={`${name} (nový)`} />
          </figure>
        </div>
      )}
      <span className="path">{name}</span>
      {hidden && <span className="detail-tag">skrytý</span>}
      {excluded && <span className="detail-tag">vynechané</span>}
      <StatusBadge status={status} />
      <span className="muted">{reason}</span>
    </li>
  )
}

function PreviousImage({ path, name }: { path: string; name: string }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let ignore = false
    let url: string | null = null
    fetchImageBlobUrl(path).then(
      (loaded) => {
        if (ignore) URL.revokeObjectURL(loaded)
        else {
          url = loaded
          setSrc(loaded)
        }
      },
      (error: unknown) => {
        if (ignore) return
        console.error(error)
        setFailed(true)
      },
    )
    return () => {
      ignore = true
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [path])

  return (
    <figure>
      <figcaption>Teraz</figcaption>
      {src !== null && <img src={src} alt={`${name} (teraz)`} />}
      {failed && <span className="muted">Pôvodný obrázok sa nenačítal.</span>}
    </figure>
  )
}

const DIFF_PREFIX: Record<DiffLine['kind'], string> = { same: ' ', added: '+', removed: '−' }

/** Unchanged runs longer than this collapse into a gap marker. */
const MAX_SHOWN_SAME_LINES = 3

type DiffRow = DiffLine | { kind: 'gap'; count: number }

function NfoDiff({ before, after }: { before: string; after: string }) {
  return (
    <pre className="detail-nfo">
      {collapseSameRuns(lineDiff(before, after)).map((entry, index) =>
        entry.kind === 'gap' ? (
          <div key={index} className="diff-gap">
            … {entry.count} nezmenených riadkov …
          </div>
        ) : (
          <div key={index} className={`diff-${entry.kind}`}>
            {DIFF_PREFIX[entry.kind]} {entry.text}
          </div>
        ),
      )}
    </pre>
  )
}

function collapseSameRuns(lines: DiffLine[]): DiffRow[] {
  const rows: DiffRow[] = []
  let run: DiffLine[] = []
  const flush = () => {
    if (run.length > MAX_SHOWN_SAME_LINES) rows.push({ kind: 'gap', count: run.length })
    else rows.push(...run)
    run = []
  }
  for (const line of lines) {
    if (line.kind === 'same') run.push(line)
    else {
      flush()
      rows.push(line)
    }
  }
  flush()
  return rows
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
