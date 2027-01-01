import { Ban, RefreshCw, Undo2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { canExclude } from '../../../core/planSummary.ts'
import type { PlanItemDetail } from '../../../core/planDetail.ts'
import type { PlanItem } from '../../../core/planItems.ts'
import type { PlanStatus } from '../../../core/types.ts'
import type { PreparedSlot } from '../../protocol.ts'
import { fetchPlanDetail } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { ImageCard, Line, Lines, NfoDiff, PanelFrame, TagTable, usePanelClose } from '../components/PlanDetailParts.tsx'
import { Poster } from '../components/PlanTable.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { episodeSubtitle, fileName, leftOutSentence } from '../runText.ts'

export interface PlanDetailTabsProps {
  slot: PreparedSlot
  item: PlanItem
  isLeftOut: boolean
  excludedKeys: ReadonlySet<string>
  /** Null while a run holds the selection and the plan. */
  onToggleLeftOut: (() => void) | null
  /** Why the plan cannot be made again now. */
  refreshLockedReason: string | undefined
  onRefreshPlan: (() => void) | null
  onClose: () => void
  onError: (error: unknown) => void
}

const TABS = [
  { id: 'overview', label: 'Prehľad' },
  { id: 'tags', label: 'Tagy' },
  { id: 'images', label: 'Obrázky' },
  { id: 'nfo', label: 'NFO' },
] as const

type TabId = (typeof TABS)[number]['id']

export function PlanDetailTabs(props: PlanDetailTabsProps) {
  const { slot, item, isLeftOut, excludedKeys } = props
  const [tab, setTab] = useState<TabId>('overview')
  const [loaded, setLoaded] = useState<{ item: PlanItem; detail: PlanItemDetail } | null>(null)
  const idBase = useId()
  const closeRef = usePanelClose(props.onClose)
  const latest = useRef(props)
  latest.current = props

  useEffect(() => {
    let ignore = false
    fetchPlanDetail(slot, item.key).then(
      (detail) => {
        if (!ignore) setLoaded({ item, detail })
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
  }, [slot, item])

  const detail = loaded?.item === item ? loaded.detail : null
  // only the video's own conflict stops it; a conflicting sidecar leaves the rest of the plan to show.
  // Until the detail tells them apart, the item's status keeps a stopped video's tabs from flashing.
  // A shared folder is never moved, so its conflict is one file's and the other files are still written.
  const isConflict = item.kind !== 'folder' && (detail === null ? item.status : detail.row.status) === 'Conflict'
  const hasTabs = item.kind === 'video' && !isConflict
  const active = hasTabs ? tab : 'overview'
  return (
    <PanelFrame
      title={item.title}
      subtitle={episodeSubtitle(item)}
      poster={<Poster url={item.posterUrl} isShow={item.episode !== null} />}
      onClose={props.onClose}
      closeRef={closeRef}
      tabs={hasTabs ? <Tabs label="Časti detailu" idBase={idBase} tabs={TABS} active={tab} onChange={setTab} /> : undefined}
      footer={footerOf(props, isConflict)}
    >
      {detail === null ? (
        <BusyBar label="Načítavam detail…" />
      ) : (
        <div
          className="panel-part"
          {...(hasTabs ? { role: 'tabpanel', id: `${idBase}-panel-${active}`, 'aria-labelledby': `${idBase}-tab-${active}` } : {})}
        >
          {isConflict ? <Conflict detail={detail} /> : tabContent(active, { slot, item, detail, isLeftOut, excludedKeys })}
        </div>
      )}
    </PanelFrame>
  )
}

function tabContent(tab: TabId, content: ContentProps): ReactElement {
  switch (tab) {
    case 'overview':
      return <Overview {...content} />
    case 'tags':
      return <TagsTab tags={content.detail.tags} />
    case 'images':
      return <ImagesTab {...content} />
    case 'nfo':
      return <NfoTab nfos={content.detail.nfos} />
  }
}

function footerOf({ item, isLeftOut, onToggleLeftOut, refreshLockedReason, onRefreshPlan }: PlanDetailTabsProps, isConflict: boolean): ReactNode {
  if (isConflict) {
    if (onRefreshPlan === null) return undefined
    return (
      <Button icon={RefreshCw} disabled={refreshLockedReason !== undefined} title={refreshLockedReason} onClick={onRefreshPlan}>
        Obnoviť plán
      </Button>
    )
  }
  if (onToggleLeftOut === null || !canExclude(item)) return undefined
  return (
    <Button icon={isLeftOut ? Undo2 : Ban} onClick={onToggleLeftOut}>
      {isLeftOut ? 'Zaradiť späť' : item.kind === 'video' ? 'Vynechať video' : 'Vynechať položku'}
    </Button>
  )
}

function Conflict({ detail }: { detail: PlanItemDetail }) {
  return (
    <>
      <Notice tone="warning">{detail.row.reason}</Notice>
      <Lines label="Súbor">
        <Line kind="same" text={detail.name.from} />
      </Lines>
      <Lines label="Cieľ, ktorý už existuje">
        <Line kind="same" text={detail.row.destination} />
      </Lines>
      <p className="muted">Zmaž alebo premenuj jeden z týchto súborov a potom plán obnov.</p>
    </>
  )
}

type ContentProps = Pick<PlanDetailTabsProps, 'slot' | 'item' | 'isLeftOut' | 'excludedKeys'> & { detail: PlanItemDetail }

function Overview({ slot, item, detail, isLeftOut, excludedKeys }: ContentProps) {
  if (isLeftOut) {
    return (
      <>
        <Notice tone="info">{leftOutSentence(item.kind, slot)}</Notice>
        <Lines label="Súbor">
          <Line kind="same" text={detail.name.from} />
        </Lines>
        <Lines label="Priečinok">
          <Line kind="same" text={detail.folder.from} />
        </Lines>
      </>
    )
  }
  const { own } = splitArtwork(item, detail)
  return (
    <>
      <div>
        <p className="panel-state">
          <StatusBadge status={item.status} /> <span className="muted small">{item.reason}</span>
        </p>
        {item.notes.map((note) => (
          <p key={note} className="muted small">
            {note}
          </p>
        ))}
      </div>
      {item.kind !== 'folder' && (
        <Lines label="Súbor">
          <Change from={detail.name.from} to={detail.name.to} />
        </Lines>
      )}
      <Lines label="Priečinok">
        <Change from={detail.folder.from} to={detail.folder.to} />
      </Lines>
      {detail.sidecars.length > 0 && (
        <Lines label="Titulky">
          {detail.sidecars.map((sidecar) => (
            <FileChange
              key={sidecar.destination}
              from={fileName(sidecar.source)}
              to={fileName(sidecar.destination)}
              status={sidecar.status}
              isExcluded={excludedKeys.has(sidecar.itemKey)}
            />
          ))}
        </Lines>
      )}
      {detail.nfos.length > 0 && (
        <Lines label="NFO">
          {detail.nfos.map((nfo) => (
            <FileChange
              key={nfo.destination}
              from={nfo.previous === null ? null : fileName(nfo.destination)}
              to={fileName(nfo.destination)}
              status={nfo.status}
            />
          ))}
        </Lines>
      )}
      {own.length > 0 && (
        <Lines label="Obrázok">
          {own.map((image) => (
            <FileChange
              key={image.destination}
              from={image.previousPath === null ? null : image.fileName}
              to={image.fileName}
              status={image.status}
              isExcluded={excludedKeys.has(image.itemKey)}
            />
          ))}
        </Lines>
      )}
    </>
  )
}

function TagsTab({ tags }: { tags: PlanItemDetail['tags'] }) {
  if (tags === null) return <p className="muted">Do súboru sa nezapíšu žiadne tagy.</p>
  return (
    <>
      <p className="panel-state">
        <StatusBadge status={tags.status} />{' '}
        <span className="muted small">{[tags.container, tags.reason].filter(Boolean).join(' · ')}</span>
      </p>
      <TagTable fields={tags.fields} />
    </>
  )
}

// An episode owns only the thumbnail named like its video; the other images belong to its show.
function splitArtwork(item: PlanItem, { artwork, name }: PlanItemDetail) {
  const thumb = `${name.to.slice(0, name.to.lastIndexOf('.'))}.jpg`
  const isShared = (image: PlanItemDetail['artwork'][number]) => item.episode !== null && image.fileName !== thumb
  return { own: artwork.filter((image) => !isShared(image)), shared: artwork.filter(isShared) }
}

function imageCaption(name: string, item: PlanItem): string {
  if (/^season/i.test(name)) return 'Plagát série'
  if (name === 'fanart.jpg') return 'Pozadie'
  if (name === 'poster.jpg' || name === 'folder.jpg') return item.episode === null ? 'Plagát' : 'Plagát seriálu'
  return 'Náhľad epizódy'
}

function ImagesTab({ item, detail, isLeftOut, excludedKeys }: ContentProps) {
  const { tags } = detail
  const cover = tags?.container === 'MKV' && tags.coverUrl !== null ? { src: tags.coverUrl, tags } : null
  const { own, shared } = splitArtwork(item, detail)
  const card = (image: PlanItemDetail['artwork'][number]) => (
    <ImageCard
      key={image.destination}
      src={image.previewUrl}
      previousPath={image.previousPath}
      caption={imageCaption(image.fileName, item)}
      name={image.fileName}
      hidden={image.hidden}
      excluded={excludedKeys.has(image.itemKey)}
      status={image.status}
      reason={image.reason}
    />
  )
  if (own.length === 0 && shared.length === 0 && cover === null) {
    return <p className="muted">Pre toto video sa neuloží žiadny obrázok.</p>
  }
  return (
    <>
      {(own.length > 0 || cover !== null) && (
        <ul className="panel-images">
          {own.map(card)}
          {cover !== null && (
            <ImageCard
              src={cover.src}
              previousPath={null}
              caption="Obal v súbore"
              name="cover.jpg (príloha MKV)"
              hidden={false}
              excluded={isLeftOut}
              status={cover.tags.status}
              reason={cover.tags.reason}
            />
          )}
        </ul>
      )}
      {shared.length > 0 && (
        <section>
          <h3>Spoločné pre seriál</h3>
          <ul className="panel-images panel-images-shared">{shared.map(card)}</ul>
        </section>
      )}
    </>
  )
}

function NfoTab({ nfos }: { nfos: PlanItemDetail['nfos'] }) {
  if (nfos.length === 0) return <p className="muted">Pre toto video sa nezapíše žiadne NFO.</p>
  return (
    <>
      {nfos.map((nfo) => (
        <section key={nfo.destination} className="panel-part">
          <Lines label="Súbor">
            <FileChange
              from={nfo.previous === null ? null : fileName(nfo.destination)}
              to={fileName(nfo.destination)}
              status={nfo.status}
            />
          </Lines>
          <div>
            <p className="path muted">{nfo.destination}</p>
            <p className="muted small">{nfo.reason}</p>
          </div>
          {nfo.previous === null ? <pre className="detail-nfo">{nfo.content}</pre> : <NfoDiff before={nfo.previous} after={nfo.content} />}
          {nfo.previous === null && nfo.status === 'Planned' && (
            <p className="muted small">Súbor dnes neexistuje. Keby existoval, uvidíš tu rozdiel po riadkoch.</p>
          )}
        </section>
      ))}
    </>
  )
}

function Change({ from, to }: { from: string; to: string }) {
  if (from === to) return <Line kind="same" text={to} />
  return (
    <>
      <Line kind="removed" text={from} />
      <Line kind="added" text={to} />
    </>
  )
}

/** A file the run writes or moves; `from` is null for a new one. A step that will not run shows its status. */
function FileChange({ from, to, status, isExcluded }: { from: string | null; to: string; status: PlanStatus; isExcluded?: boolean }) {
  if (isExcluded || status !== 'Planned') {
    return (
      <Line kind="same" text={from ?? to}>
        {isExcluded ? <span className="detail-tag">vynechané</span> : <StatusBadge status={status} />}
      </Line>
    )
  }
  if (from === null) return <Line kind="added" text={to} />
  return (
    <>
      <Line kind="removed" text={from} />
      <Line kind="added" text={to} />
    </>
  )
}
