import { Check, Film, Image, Tv } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { AudioEdit } from '../../../core/audioTracks.ts'
import { fetchNfoText, fetchVideoCover } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { audioResult, editedVideos } from '../audioRun.ts'
import { audioEdits, audioReadings, EMPTY_DRAFT, removalConfirm, type AudioDraft } from '../audioView.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { Line, Lines, PanelFrame, TagTable, usePanelClose } from '../components/PlanDetailParts.tsx'
import { PosterThumb } from '../components/PosterThumb.tsx'
import type { PlaceQueue } from '../components/QueueNotices.tsx'
import { StatusBadge } from '../components/StatusBadge.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { isPending, isPlaceLocked, waitingWith } from '../flow.ts'
import { groupTagsSummary, groupTagsView, videoTagsSummary, videoTagsView, type GroupTagsView } from '../libraryTags.ts'
import type { LibraryImage, LibraryInfo, LibraryKind, LibraryNfo } from '../libraryView.ts'
import { useRuns } from '../RunsProvider.tsx'
import { fileName, missingImagesSentence, missingSentence, ofText, QUEUE_NOTE } from '../runText.ts'
import type { TagQueue, TagReading } from '../tagQueue.ts'
import { useImageCache } from '../useImageCache.ts'
import { useVideoTags } from '../useVideoTags.ts'
import type { ShownAudio } from '../useWorkspace.ts'
import { AudioTab } from './AudioTab.tsx'
import { ConfirmModal } from './ConfirmModal.tsx'

/** The run that changes audio tracks and what the panel does with it. */
export interface AudioRunProps {
  /** Kept after its end, until its result is closed. */
  run: ShownAudio | null
  isGoing: boolean
  /** The audio runs of the queue, of every video. */
  queue: PlaceQueue
  /** Resolves to false when the edits were refused. */
  onStart: (edits: AudioEdit[]) => Promise<boolean>
  onClose: () => void
}

export interface LibraryDetailProps {
  /** Id of the row the panel is about. */
  id: string
  info: LibraryInfo
  tags: TagQueue
  audio: AudioRunProps
  /** Told whether the open row has changes of audio tracks that are not saved. */
  onAudioEditing(isEditing: boolean): void
  onClose(): void
  onError(error: unknown): void
}

const TABS = [
  { id: 'overview', label: 'Prehľad' },
  { id: 'audio', label: 'Zvuk' },
  { id: 'tags', label: 'Tagy' },
  { id: 'images', label: 'Obrázky' },
  { id: 'nfo', label: 'NFO' },
] as const

type TabId = (typeof TABS)[number]['id']

const KIND_NOUNS: Record<LibraryKind, string> = {
  movie: 'Film',
  version: 'Video',
  show: 'Seriál',
  season: 'Séria',
  episode: 'Epizóda',
}

const NO_MAIN_VIDEO = 'V priečinku nie je hlavné video filmu.'

/** The panel beside the library. It stays while another row is opened, and so does the chosen tab. */
export function LibraryDetail({ id, info, tags, audio, onAudioEditing, onClose, onError }: LibraryDetailProps) {
  const [tab, setTab] = useState<TabId>('overview')
  const [audioDraft, setAudioDraft] = useState<{ id: string; draft: AudioDraft }>({ id, draft: EMPTY_DRAFT })
  const [isConfirming, setIsConfirming] = useState(false)
  const idBase = useId()
  const closeRef = usePanelClose(onClose)
  const readings = useVideoTags(tags, info.videos)
  const controls = useRuns().audio

  const isRunOfRow = editedVideos(audio.run, controls.state).some((video) => info.videos.includes(video))
  const isRunGoing = isRunOfRow && audio.isGoing
  const result = isRunOfRow && !audio.isGoing ? audioResult(controls) : null
  const queue = { ...audio.queue, entries: waitingWith(audio.queue.entries, info.videos) }
  const isLocked = isPlaceLocked(queue)
  // after the run the keys of the draft may name other tracks; a run that was refused leaves the draft alone
  const isDraftUsed = ((isRunGoing && controls.state.startedAt !== null) || queue.entries.some(isPending)) && audioDraft.draft !== EMPTY_DRAFT
  if (audioDraft.id !== id || isDraftUsed) setAudioDraft({ id, draft: EMPTY_DRAFT })

  const { draft } = audioDraft
  const tracks = audioReadings(info.videos, readings)
  const edits = tracks.kind === 'ready' ? audioEdits(tracks.videos, draft) : []
  const hasEdits = edits.length > 0
  const canSave = tab === 'audio' && hasEdits && !isLocked
  const question = canSave && tracks.kind === 'ready' ? removalConfirm(tracks, draft, info.title) : null
  // an operation that came in the way must not leave the question to pop up after it
  if (isConfirming && question === null) setIsConfirming(false)

  useEffect(() => {
    onAudioEditing(hasEdits)
    return () => onAudioEditing(false)
  }, [hasEdits])

  const isResultShown = useRef(false)
  // the cleanup of the row that is left still finds what was shown for it, as cleanups come before effects
  useEffect(() => {
    isResultShown.current = tab === 'audio' && result !== null
  })
  useEffect(
    () => () => {
      if (isResultShown.current) audio.onClose()
    },
    [id],
  )

  function changeDraft(next: AudioDraft) {
    setAudioDraft({ id, draft: next })
    if (result !== null) audio.onClose()
  }

  function discard() {
    // the footer goes away with the focused button
    closeRef.current?.focus()
    changeDraft(EMPTY_DRAFT)
  }

  function save() {
    setIsConfirming(false)
    closeRef.current?.focus()
    void audio.onStart(edits).then((isQueued) => {
      // a short run may be over before the page sees it go on
      if (isQueued) setAudioDraft((current) => (current.draft === draft ? { ...current, draft: EMPTY_DRAFT } : current))
    })
  }

  return (
    <>
      <PanelFrame
        title={info.title}
        subtitle={info.subtitle || undefined}
        onClose={onClose}
        closeRef={closeRef}
        tabs={<Tabs label="Časti detailu" idBase={idBase} tabs={TABS} active={tab} onChange={setTab} />}
        footer={
          canSave ? (
            <>
              <Button onClick={discard}>Zahodiť</Button>
              <Button kind="primary" icon={Check} onClick={() => (question === null ? save() : setIsConfirming(true))}>
                Uložiť zmeny
              </Button>
            </>
          ) : undefined
        }
      >
        <div className="panel-part" role="tabpanel" id={`${idBase}-panel-${tab}`} aria-labelledby={`${idBase}-tab-${tab}`}>
          {tab === 'audio' ? audioTab() : <TabContent key={id} tab={tab} info={info} tags={tags} readings={readings} onError={onError} />}
        </div>
      </PanelFrame>
      {isConfirming && question !== null && (
        <ConfirmModal title={question.title} confirmLabel={question.confirmLabel} isDanger onConfirm={save} onCancel={() => setIsConfirming(false)}>
          <p>{question.text}</p>
          <p className="muted">{question.note}</p>
          {queue.isBusy && <p className="muted">{QUEUE_NOTE}</p>}
        </ConfirmModal>
      )}
    </>
  )

  function audioTab() {
    if (info.videos.length === 0) return <NoVideo info={info} />
    return (
      <AudioTab
        key={id}
        readings={tracks}
        draft={draft}
        run={isRunGoing ? controls : null}
        result={result}
        queue={queue}
        onChange={changeDraft}
      />
    )
  }
}

interface TabContentProps extends Pick<LibraryDetailProps, 'info' | 'tags' | 'onError'> {
  tab: Exclude<TabId, 'audio'>
  readings: TagReading[]
}

function TabContent({ tab, info, tags, readings, onError }: TabContentProps) {
  const loadImage = useImageCache(info)

  switch (tab) {
    case 'overview':
      return <Overview info={info} readings={readings} loadImage={loadImage} />
    case 'tags':
      return <TagsTab info={info} readings={readings} />
    case 'images':
      return <ImagesTab info={info} tags={tags} readings={readings} loadImage={loadImage} onError={onError} />
    case 'nfo':
      // a season has no panel, so only a movie with no main video has no nfo here
      if (info.nfo === null) return <p className="muted">{NO_MAIN_VIDEO}</p>
      return <NfoTab kind={info.kind} nfo={info.nfo} onError={onError} />
  }
}

interface ContentProps {
  info: LibraryInfo
  readings: TagReading[]
}

type LoadImage = (path: string) => Promise<string>

function lacksMainVideo({ kind, videos }: LibraryInfo): boolean {
  return kind === 'movie' && videos.length === 0
}

function NoVideo({ info }: { info: LibraryInfo }) {
  return <p className="muted">{lacksMainVideo(info) ? NO_MAIN_VIDEO : 'Nie je tu žiadne video.'}</p>
}

function Overview({ info, readings, loadImage }: ContentProps & { loadImage: LoadImage }) {
  const [first] = readings
  const Placeholder = info.kind === 'show' || info.kind === 'episode' ? Tv : Film
  return (
    <>
      <div className="library-hero">
        {info.posterPath === null ? (
          <span className="thumb">
            <Placeholder size={20} />
          </span>
        ) : (
          <PosterThumb key={info.posterPath} path={info.posterPath} alt={`Plagát: ${info.title}`} load={loadImage} />
        )}
        <dl>
          {info.nfo !== null && (
            <>
              <dt>NFO</dt>
              <dd>
                <StatusBadge status={info.nfo.status} />
              </dd>
            </>
          )}
          {info.imagesExpected > 0 && (
            <>
              <dt>Obrázky</dt>
              <dd>{ofText(info.imagesPresent, info.imagesExpected)}</dd>
            </>
          )}
          {first !== undefined && (
            <>
              <dt>Tagy</dt>
              <dd>{info.file === null ? groupTagsSummary(readings) : videoTagsSummary(first)}</dd>
            </>
          )}
        </dl>
      </div>
      {lacksMainVideo(info) && <p className="muted">{NO_MAIN_VIDEO}</p>}
      {info.missing.length > 0 && (
        <section>
          <h3>Čo chýba</h3>
          <p className="muted">{missingSentence(info.writesTags)}</p>
          <MissingFiles label="NFO" files={info.missing.filter((file) => file.kind === 'nfo')} />
          <MissingFiles label="Obrázok" files={info.missing.filter((file) => file.kind === 'image')} />
        </section>
      )}
      {info.kind !== 'episode' && info.plot !== null && (
        <section>
          <h3>Popis</h3>
          <p className="muted">{info.plot}</p>
        </section>
      )}
      {info.seasons.length > 0 && (
        <section>
          <h3>Série</h3>
          <dl className="panel-counts">
            {info.seasons.map((season) => (
              <div key={season.label}>
                <dt>{season.label}</dt>
                <dd>{season.videosText}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {info.file !== null && info.missing.length === 0 && (
        <Lines label="Súbor">
          <Line kind="same" text={info.file} />
        </Lines>
      )}
      {info.folder !== null && (
        <Lines label="Priečinok">
          <Line kind="same" text={info.folder} />
        </Lines>
      )}
    </>
  )
}

function MissingFiles({ label, files }: { label: string; files: LibraryInfo['missing'] }) {
  if (files.length === 0) return null
  return (
    <Lines label={label}>
      {files.map((file, index) => (
        <Line key={index} kind="added" text={file.fileName} />
      ))}
    </Lines>
  )
}

function TagsTab({ info, readings }: ContentProps) {
  const [first] = readings
  if (first === undefined) return <NoVideo info={info} />
  if (info.file === null) {
    const { note, fields, other, status } = groupTagsView(readings, info.kind === 'show' ? 'show' : 'movie')
    return (
      <>
        <p className="muted small">{note}</p>
        {status !== null && (
          <Notice tone={status.tone} role="status">
            {status.text}
          </Notice>
        )}
        <Tags fields={fields} other={other} />
      </>
    )
  }
  const view = videoTagsView(first, info.nfo?.status !== 'nfoMissing')
  if (view.kind === 'notice') {
    return (
      <>
        <Notice tone={view.tone} role="status">
          {view.text}
        </Notice>
        <Lines label="Súbor">
          <Line kind="same" text={info.file} />
        </Lines>
      </>
    )
  }
  return (
    <>
      <p className="muted small">{view.note}</p>
      <Tags fields={view.fields} other={view.other} />
    </>
  )
}

function Tags({ fields, other }: Pick<GroupTagsView, 'fields' | 'other'>) {
  return (
    <>
      {fields.length > 0 && <TagTable fields={fields} />}
      {other.length > 0 && (
        <section>
          <h3>Ostatné tagy</h3>
          <TagTable fields={other.map((tag) => ({ label: tag.name, value: tag.value }))} />
        </section>
      )}
    </>
  )
}

function ImagesTab({
  info,
  tags,
  readings,
  loadImage,
  onError,
}: ContentProps & { tags: TagQueue; loadImage: LoadImage; onError: (error: unknown) => void }) {
  const video = info.file === null ? undefined : info.videos[0]
  const [first] = readings
  let cover: ReactNode = null
  if (video !== undefined && first?.kind === 'busy') {
    cover = <CoverCard key="cover" note="Obal sa prečíta po skončení behu." />
  } else if (video !== undefined && first?.kind === 'ok' && first.hasCover === null) {
    cover = <CoverCard key="cover" note="Nedá sa zistiť" />
  } else if (video !== undefined && first?.kind === 'ok' && first.hasCover) {
    cover = <StoredCover key="cover" video={video} tags={tags} onError={onError} />
  }
  // fanart and an episode's thumbnail are landscape, everything else is a poster
  const isWide = ({ image }: LibraryImage) => info.kind === 'episode' || /^fanart\./i.test(image.fileName)
  const card = (entry: LibraryImage) => (
    <ArtCard key={entry.image.path} label={entry.label} name={entry.image.fileName} isWide={isWide(entry)}>
      {entry.image.present ? (
        <PosterThumb path={entry.image.path} alt={`${entry.label}: ${entry.image.fileName}`} load={loadImage} />
      ) : (
        <span className="library-art-missing">
          <Image size={32} aria-label="Chýba" />
        </span>
      )}
    </ArtCard>
  )
  const wide = info.images.filter(isWide).map(card)
  const narrow = [...info.images.filter((entry) => !isWide(entry)).map(card), cover]
  const warning = missingImagesSentence(info.images)
  return (
    <>
      {warning !== '' && <Notice tone="warning">{warning}</Notice>}
      {info.images.length === 0 && cover === null ? (
        <p className="muted">{lacksMainVideo(info) ? NO_MAIN_VIDEO : 'Pre toto video sa neočakáva žiadny obrázok.'}</p>
      ) : (
        <ul className="panel-images library-images">
          {info.kind === 'movie' || info.kind === 'version' ? [narrow, wide] : [wide, narrow]}
        </ul>
      )}
    </>
  )
}

function ArtCard({ label, name, isWide, children }: { label: string; name: string; isWide?: boolean; children: ReactNode }) {
  return (
    <li className={isWide ? 'detail-art-card library-art-wide' : 'detail-art-card'}>
      {children}
      <strong className="small">{label}</strong>
      <span className="path">{name}</span>
    </li>
  )
}

/** The card of the cover in the video; `children` is its picture and `note` replaces the file name. */
function CoverCard({ note = 'cover.jpg (v MKV)', children }: { note?: string; children?: ReactNode }) {
  return (
    <ArtCard label="Obal v súbore" name={note}>
      {children ?? (
        <span className="library-art-missing">
          <Film size={20} />
        </span>
      )}
    </ArtCard>
  )
}

function StoredCover({ video, tags, onError }: { video: string; tags: TagQueue; onError: (error: unknown) => void }) {
  /** Undefined while it loads, null when the video has none. */
  const [src, setSrc] = useState<string | null>()
  const [failed, setFailed] = useState(false)
  const report = useRef(onError)
  report.current = onError

  useEffect(() => {
    const controller = new AbortController()
    let url: string | null = null
    fetchVideoCover(video, controller.signal).then(
      (loaded) => {
        if (!controller.signal.aborted) {
          url = loaded
          setSrc(loaded)
        } else if (loaded !== null) URL.revokeObjectURL(loaded)
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        // a run holds the file; reading its tags again answers busy too, and the queue repeats that when the run ends
        if (hasApiCode(error, 'busy')) return tags.forget([video])
        setFailed(true)
        report.current(error)
      },
    )
    return () => {
      controller.abort()
      if (url !== null) URL.revokeObjectURL(url)
    }
  }, [video, tags])

  if (failed) return <CoverCard note="Obal sa nenačítal." />
  if (src === null) return null
  return <CoverCard>{src === undefined ? undefined : <img src={src} alt="Obal v súbore" />}</CoverCard>
}

function NfoTab({ kind, nfo, onError }: { kind: LibraryKind; nfo: LibraryNfo; onError: (error: unknown) => void }) {
  if (nfo.status === 'nfoMissing') {
    return (
      <>
        <Notice tone="warning">{KIND_NOUNS[kind]} nemá NFO. Vytvorí ho Doplniť chýbajúce.</Notice>
        <Lines label="Súbor">
          <Line kind="added" text={fileName(nfo.path)} />
        </Lines>
      </>
    )
  }
  return (
    <>
      <p className="panel-state">
        <StatusBadge status={nfo.status} /> <span className="muted small">{nfo.note}</span>
      </p>
      <Lines label="Súbor">
        <Line kind="same" text={fileName(nfo.path)} />
      </Lines>
      <NfoText nfo={nfo} onError={onError} />
      {kind === 'show' && <p className="muted small">Epizódy majú vlastné NFO. Uvidíš ho pri epizóde.</p>}
    </>
  )
}

function NfoText({ nfo, onError }: { nfo: LibraryNfo; onError: (error: unknown) => void }) {
  const [loaded, setLoaded] = useState<{ nfo: LibraryNfo; text: string | null } | null>(null)
  const report = useRef(onError)
  report.current = onError

  useEffect(() => {
    const controller = new AbortController()
    fetchNfoText(nfo.path, controller.signal).then(
      (text) => {
        if (!controller.signal.aborted) setLoaded({ nfo, text })
      },
      (error: unknown) => {
        if (controller.signal.aborted) return
        setLoaded({ nfo, text: null })
        report.current(error)
      },
    )
    return () => controller.abort()
  }, [nfo])

  if (loaded?.nfo !== nfo) return <BusyBar label="Načítavam NFO…" />
  if (loaded.text === null) return <p className="muted">Obsah NFO sa nenačítal.</p>
  return (
    <pre className="detail-nfo" tabIndex={0} aria-label={`Obsah súboru ${fileName(nfo.path)}`}>
      {loaded.text}
    </pre>
  )
}
