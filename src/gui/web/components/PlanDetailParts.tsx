import { X } from 'lucide-react'
import { useEffect, useId, useState, type ReactNode, type Ref } from 'react'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import type { PlanStatus } from '../../../core/types.ts'
import { fetchImageBlobUrl } from '../api.ts'
import { lineDiff, type DiffLine } from '../lineDiff.ts'
import { StatusBadge } from './StatusBadge.tsx'

export interface PanelFrameProps {
  title: string
  subtitle?: string
  poster?: ReactNode
  onClose?: () => void
  closeRef?: Ref<HTMLButtonElement>
  /** Tabs between the title and the scrolling content. */
  tabs?: ReactNode
  /** Actions at the bottom; none leaves the footer out. */
  footer?: ReactNode
  children: ReactNode
}

/** The panel beside the plan table. */
export function PanelFrame({ title, subtitle, poster, onClose, closeRef, tabs, footer, children }: PanelFrameProps) {
  const titleId = useId()
  return (
    <aside className="side-panel" aria-labelledby={titleId}>
      <header className="panel-title">
        {poster}
        <div className="panel-heading">
          <h2 id={titleId} title={title}>
            {title}
          </h2>
          {subtitle !== undefined && <p title={subtitle}>{subtitle}</p>}
        </div>
        {onClose !== undefined && (
          <button type="button" className="button button-quiet panel-close" aria-label="Zavrieť" ref={closeRef} onClick={onClose}>
            <X size={16} />
          </button>
        )}
      </header>
      {tabs}
      <div className="panel-content">{children}</div>
      {footer !== undefined && <footer className="panel-footer">{footer}</footer>}
    </aside>
  )
}

export function TagTable({ fields }: { fields: NonNullable<PlanItemDetail['tags']>['fields'] }) {
  return (
    <table className="detail-fields">
      <tbody>
        {fields.map((field) => (
          <tr key={field.label}>
            <th scope="row">{field.label}</th>
            <td>{field.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export interface ImageCardProps {
  src: string
  /** Server path of the image this one replaces, or null when nothing is replaced. */
  previousPath: string | null
  /** What the image is, shown over its file name. */
  caption?: string
  name: string
  hidden: boolean
  excluded: boolean
  status: PlanStatus
  reason: string
}

export function ImageCard({ src, previousPath, caption, name, hidden, excluded, status, reason }: ImageCardProps) {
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
      {caption !== undefined && <strong className="small">{caption}</strong>}
      <span className="path">{name}</span>
      {hidden && <span className="detail-tag">skrytý</span>}
      {excluded && <span className="detail-tag">vynechané</span>}
      <StatusBadge status={status} />
      <span className="muted">{reason}</span>
    </li>
  )
}

const DIFF_PREFIX: Record<DiffLine['kind'], string> = { same: ' ', added: '+', removed: '−' }

/** Unchanged runs longer than this collapse into a gap marker. */
const MAX_SHOWN_SAME_LINES = 3

type DiffRow = DiffLine | { kind: 'gap'; count: number }

export function NfoDiff({ before, after }: { before: string; after: string }) {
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
