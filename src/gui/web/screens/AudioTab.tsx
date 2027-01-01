import { RefreshCw, Trash2, Volume2 } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { currentVideoPart, removesTracks, type AudioResult } from '../audioRun.ts'
import {
  audioCards,
  audioNotice,
  chooseMain,
  readingsNotice,
  toggleRemoved,
  undoMain,
  type AudioCard,
  type AudioDraft,
  type AudioReadings,
  type VideoAudio,
} from '../audioView.ts'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { QueueNotices, type PlaceQueue } from '../components/QueueNotices.tsx'
import { isPlaceLocked } from '../flow.ts'
import { controlText, currentStepView, RUN_STATUS_TEXTS, runStatus } from '../runText.ts'
import { runView } from '../runView.ts'
import type { RunControls } from '../useRun.ts'
import { CurrentVideo, RunProgress } from './RunPanel.tsx'

export interface AudioTabProps {
  readings: AudioReadings
  draft: AudioDraft
  /** The run that changes videos of this row now. */
  run: RunControls | null
  result: AudioResult | null
  /** The runs of the queue that change videos of this row. */
  queue: PlaceQueue
  onChange: (draft: AudioDraft) => void
}

/** The audio tracks of a row and their changes, or the run that writes them. */
export function AudioTab({ readings, draft, run, result, queue, onChange }: AudioTabProps) {
  if (run !== null) return <AudioRun run={run} />
  const ready = readings.kind === 'ready' ? readings : null
  const notice = ready === null ? readingsNotice(readings) : audioNotice(ready, draft)
  return (
    <>
      {result !== null && <Result result={result} />}
      <QueueNotices {...queue} />
      {notice !== null && (
        <Notice tone={notice.tone} role="status">
          {notice.text}
        </Notice>
      )}
      {ready !== null && <Tracks videos={ready.videos} draft={draft} isLocked={isPlaceLocked(queue)} onChange={onChange} />}
    </>
  )
}

function AudioRun({ run: { state, lostMessage, retry } }: { run: RunControls }) {
  if (lostMessage !== null) {
    return (
      <Notice
        tone="danger"
        role="alert"
        action={
          <Button icon={RefreshCw} onClick={retry}>
            Skúsiť znova
          </Button>
        }
      >
        {lostMessage}
      </Notice>
    )
  }
  const view = runView(state)
  const status = runStatus(state)
  const waitText = controlText(state)
  return (
    <>
      <RunProgress status={status} view={view} barValue={view.videosDone + currentVideoPart(state)} />
      <p role="status" className="visually-hidden">
        {RUN_STATUS_TEXTS[status].label}. {currentStepView(state)?.announcement}
      </p>
      {view.current !== null && <CurrentVideo current={view.current} isNamed={view.videosTotal > 1} />}
      {waitText !== '' && <p className="muted small">{waitText}</p>}
      {removesTracks(state) && <p className="muted small">Pôvodné video ostane na mieste, kým nové nie je skontrolované.</p>}
    </>
  )
}

function Result({ result: { success, problems, note } }: { result: AudioResult }) {
  return (
    <>
      {success !== null && (
        <Notice tone="success" role="status">
          {success}
        </Notice>
      )}
      {problems.length > 0 && (
        <Notice tone="danger" role="alert">
          {problems.map(({ file, reason }, position) => (
            <span key={position} className="audio-problem">
              <strong>{file}</strong> {reason}
            </span>
          ))}
        </Notice>
      )}
      {note !== null && (
        <Notice tone="info" role="status">
          {note}
        </Notice>
      )}
    </>
  )
}

interface TracksProps {
  videos: VideoAudio
  draft: AudioDraft
  /** Locked tracks can only be looked at. */
  isLocked: boolean
  onChange: (draft: AudioDraft) => void
}

function Tracks({ videos, draft, isLocked, onChange }: TracksProps) {
  const cards = audioCards(videos, draft)
  if (cards.length === 0) return null
  return (
    <ul className="audio-tracks" aria-label="Zvukové stopy">
      {cards.map((card) => (
        <TrackCard
          key={card.key}
          card={card}
          isLocked={isLocked}
          onChoose={() => onChange(chooseMain(videos, draft, card.key))}
          onUndoMain={() => onChange(undoMain(videos, draft))}
          onToggleRemoved={() => onChange(toggleRemoved(videos, draft, card.key))}
        />
      ))}
    </ul>
  )
}

interface TrackCardProps {
  card: AudioCard
  isLocked: boolean
  onChoose: () => void
  onUndoMain: () => void
  onToggleRemoved: () => void
}

function TrackCard({ card, isLocked, onChoose, onUndoMain, onToggleRemoved }: TrackCardProps) {
  const { name, detail, role, pending, statusText, blockedReason } = card
  const actionButton = useRef<HTMLButtonElement>(null)
  // the delete button is gone once it was pressed
  useEffect(() => {
    if (pending === 'willBeRemoved' && document.activeElement === document.body) actionButton.current?.focus()
  }, [pending])
  const Icon = pending === 'willBeRemoved' ? Trash2 : Volume2
  const action = isLocked ? null : actionOf()
  return (
    <li className={`audio-track audio-track-${pending ?? role}`}>
      <div className="audio-track-head">
        <Icon size={16} />
        <strong>{name}</strong>
        {statusText !== '' && <span className="audio-track-status">{statusText}</span>}
        {!isLocked && card.canBeRemoved && (
          <button type="button" className="button button-quiet audio-track-remove" aria-label={`Zmazať stopu ${name}, ${detail}`} onClick={onToggleRemoved}>
            <Trash2 size={20} />
          </button>
        )}
      </div>
      <p className="muted small">{detail}</p>
      {blockedReason !== null && <p className="muted small">{blockedReason}</p>}
      {action !== null && (
        <Button ref={actionButton} onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </li>
  )

  function actionOf(): { label: string; onClick: () => void } | null {
    switch (pending) {
      case 'willBeMain':
        return { label: 'Vrátiť späť', onClick: onUndoMain }
      case 'willBeRemoved':
        return { label: 'Nechať stopu', onClick: onToggleRemoved }
      case null:
        return card.canBeMain ? { label: 'Nastaviť ako hlavnú', onClick: onChoose } : null
    }
  }
}
