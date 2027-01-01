import { Check, CircleCheck, Film, RefreshCw, Search, Settings } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'
import type { Assignment } from '../../../core/assignPlan.ts'
import { errorMessage } from '../../../core/errors.ts'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { ASSIGN_TABS, type AssignPreview } from '../../protocol.ts'
import { previewAssign, searchTmdb } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import {
  keptFilesText,
  mediaOf,
  MOVE_LABELS,
  moveDecision,
  nextStepHint,
  numberFields,
  parentFolder,
  previewNote,
  refusalText,
  titleRows,
  type AssignAction,
  type AssignFailure,
  type AssignKind,
  type AssignState,
  type NumberFieldNote,
} from '../assignView.ts'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { Line, Lines, PanelFrame, usePanelClose } from '../components/PlanDetailParts.tsx'
import { QueueNotices, type PlaceQueue } from '../components/QueueNotices.tsx'
import { isPlaceLocked } from '../flow.ts'
import { fileName, QUEUE_NOTE } from '../runText.ts'
import { useSlashFocus } from '../useSlashFocus.ts'
import type { ShownAssign } from '../useWorkspace.ts'

export interface AssignPanelProps {
  node: UnmatchedNode
  state: AssignState
  /** Null until the settings arrive. */
  config: ConfigDraft | null
  /** The runs of the queue that assign this video. */
  queue: PlaceQueue
  onChange: (action: AssignAction) => void
  onMove: (tab: ShownAssign['tab'], previewId: string) => void
  onOpenSettings: () => void
  onCancel: () => void
  onClose: () => void
}

/** How long the user pauses before what was typed is sent; a starting guess, not measured. */
const TYPING_PAUSE_MS = 400

const KINDS: ReadonlyArray<{ id: AssignKind; label: string }> = [
  { id: 'movie', label: 'Film' },
  { id: 'episode', label: 'Epizóda' },
]

/** Finds the movie or the episode a video is on TMDb and shows where the video would go. */
export function AssignPanel(props: AssignPanelProps) {
  const { node, state, config, queue, onChange, onOpenSettings } = props
  const closeRef = usePanelClose(props.onClose)
  const field = useRef<HTMLInputElement>(null)
  const reasonId = useId()

  useEffect(() => {
    // after usePanelClose, which gives the focus to the close button
    field.current?.focus()
  }, [])
  useSlashFocus(field)

  useEffect(() => {
    if (state.search.kind !== 'searching') return
    const { kind, query, searchRound: round } = state
    return requestAfterPause(
      (signal) => searchTmdb({ kind, query }, signal),
      (titles) => onChange({ type: 'titlesFound', round, titles }),
      (failure) => onChange({ type: 'searchFailed', round, failure }),
    )
  }, [state.searchRound])

  useEffect(() => {
    const media = mediaOf(state)
    if (state.preview.kind !== 'loading' || media === null) return
    const { previewRound: round } = state
    return requestAfterPause(
      (signal) => previewAgainOnce({ video: node.path, media }, signal),
      (preview) => onChange({ type: 'previewed', round, preview }),
      (failure) => onChange({ type: 'previewFailed', round, failure }),
    )
  }, [state.previewRound])

  const { search, preview } = state
  const retry = () => onChange({ type: 'refreshed' })
  const titles = titleRows(state)
  const notes = numberFields(state)
  const hint = nextStepHint(state)
  const decision = moveDecision(state)
  const blockedReason = decision.kind === 'blocked' ? decision.reason : null
  const answer = preview.kind === 'answered' ? preview.answer : null
  const refusal = answer === null ? null : refusalText(answer)
  return (
    <PanelFrame
      title="Priradiť"
      subtitle={fileName(node.path)}
      onClose={props.onClose}
      closeRef={closeRef}
      footer={
        <>
          <Button onClick={props.onCancel}>Zrušiť</Button>
          <Button
            kind="primary"
            icon={Check}
            disabled={decision.kind === 'blocked' || isPlaceLocked(queue)}
            aria-describedby={reasonId}
            onClick={() => {
              if (decision.kind === 'allowed') props.onMove(ASSIGN_TABS[state.kind], decision.previewId)
            }}
          >
            {MOVE_LABELS[state.kind]}
          </Button>
        </>
      }
    >
      <QueueNotices {...queue} />
      <div className="assign-search">
        <div className="plan-filters" role="group" aria-label="Čo je to za video">
          {KINDS.map(({ id, label }) => (
            <button key={id} type="button" className="plan-chip" aria-pressed={id === state.kind} onClick={() => onChange({ type: 'kindChanged', kind: id })}>
              {id === state.kind && <Check size={16} />}
              {label}
            </button>
          ))}
        </div>
        <div className="plan-search">
          <Search size={16} />
          <input
            ref={field}
            type="text"
            value={state.query}
            placeholder="Hľadať na TMDb"
            aria-label="Hľadať na TMDb"
            aria-keyshortcuts="/"
            onChange={(event) => onChange({ type: 'queryChanged', query: event.target.value })}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || state.query === '') return
              event.preventDefault()
              event.stopPropagation()
              onChange({ type: 'queryChanged', query: '' })
            }}
          />
          <kbd aria-hidden="true">/</kbd>
        </div>
      </div>
      {'message' in search && <Failure failure={search} onRetry={retry} onOpenSettings={onOpenSettings} />}
      {search.kind === 'found' && titles.length === 0 && (
        <Notice tone="warning" role="status">
          TMDb nič nenašlo. Skús pôvodný alebo anglický názov.
        </Notice>
      )}
      {titles.length > 0 && (
        <ul className="assign-titles" aria-label="Výsledky hľadania">
          {titles.map(({ title, text, isChosen, isDisabled }) => (
            <li key={title.id}>
              <button
                type="button"
                className="assign-title"
                aria-pressed={isChosen}
                disabled={isDisabled}
                onClick={() => onChange({ type: 'titleChosen', title })}
              >
                <span className="plan-poster">
                  <Film size={16} />
                </span>
                <span className="assign-title-text">
                  <span>{title.title}</span>
                  <small>{text}</small>
                </span>
                {isChosen && <CircleCheck size={16} />}
              </button>
            </li>
          ))}
        </ul>
      )}
      {state.kind === 'episode' && state.chosen !== null && (
        <div className="assign-numbers">
          <NumberField label="Séria" value={state.season} note={notes.season} onChange={(text) => onChange({ type: 'seasonChanged', text })} />
          <NumberField label="Epizóda" value={state.episode} note={notes.episode} onChange={(text) => onChange({ type: 'episodeChanged', text })} />
        </div>
      )}
      {'message' in preview && <Failure failure={preview} onRetry={retry} onOpenSettings={onOpenSettings} />}
      {refusal !== null && (
        <Notice tone="warning" role="status">
          {refusal}
        </Notice>
      )}
      {answer?.kind === 'ready' && <Preview preview={answer} config={config} />}
      <div id={reasonId} role="status">
        {hint !== null && <p className="muted small">{hint}</p>}
        {blockedReason !== null && <Notice tone="warning">{blockedReason}</Notice>}
        {decision.kind === 'allowed' && queue.isBusy && <p className="muted small">{QUEUE_NOTE}</p>}
      </div>
    </PanelFrame>
  )
}

function Failure({ failure, onRetry, onOpenSettings }: { failure: AssignFailure; onRetry: () => void; onOpenSettings: () => void }) {
  switch (failure.kind) {
    case 'off':
      return (
        <div className="assign-failure">
          <Notice tone="warning" role="alert">
            {failure.message}
          </Notice>
          <Button icon={Settings} onClick={onOpenSettings}>
            Otvoriť Nastavenia
          </Button>
        </div>
      )
    case 'failed':
    case 'other':
      return (
        <div className="assign-failure">
          <Notice tone="danger" role="alert">
            {failure.kind === 'failed' ? `${failure.message}. Skontroluj pripojenie a TMDb API kľúč.` : failure.message}
          </Notice>
          <Button icon={RefreshCw} onClick={onRetry}>
            Skúsiť znova
          </Button>
        </div>
      )
  }
}

interface NumberFieldProps {
  label: string
  value: string
  note: NumberFieldNote | null
  onChange: (text: string) => void
}

function NumberField({ label, value, note, onChange }: NumberFieldProps) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={value}
        aria-invalid={note?.isError || undefined}
        aria-describedby={`${id}-note`}
        onChange={(event) => onChange(event.target.value)}
      />
      <small id={`${id}-note`} className={note?.isError ? 'assign-error' : undefined} role={note?.isError ? 'alert' : undefined}>
        {note?.text}
      </small>
    </div>
  )
}

function Preview({ preview, config }: { preview: Extract<AssignPreview, { kind: 'ready' }>; config: ConfigDraft | null }) {
  const { source, destination, companions } = preview
  const kept = keptFilesText(preview)
  return (
    <>
      <Lines label="Súbor">
        <Line kind="removed" text={fileName(source)} />
        <Line kind="added" text={fileName(destination)} />
      </Lines>
      <Lines label="Priečinok">
        <Line kind="removed" text={parentFolder(source)} />
        <Line kind="added" text={parentFolder(destination)} />
      </Lines>
      {kept !== null && <Notice tone="warning">{kept}</Notice>}
      <p className="muted small">{previewNote(config, companions)}</p>
    </>
  )
}

/** A run that began or ended meanwhile drops the preview, so that refusal is not worth a word unless it comes twice. */
async function previewAgainOnce(assignment: Assignment, signal: AbortSignal): Promise<AssignPreview> {
  try {
    return await previewAssign(assignment, signal)
  } catch (error) {
    if (!hasApiCode(error, 'wrong-state')) throw error
    return previewAssign(assignment, signal)
  }
}

/** Sends the request once the user pauses; the returned cleanup drops it, answer included. */
function requestAfterPause<Answer>(
  request: (signal: AbortSignal) => Promise<Answer>,
  onAnswer: (answer: Answer) => void,
  onFailure: (failure: AssignFailure) => void,
): () => void {
  const controller = new AbortController()
  const { signal } = controller
  const timer = setTimeout(() => {
    request(signal).then(
      (answer) => {
        if (!signal.aborted) onAnswer(answer)
      },
      (error: unknown) => {
        if (signal.aborted) return
        const kind = hasApiCode(error, 'tmdb-off') ? 'off' : hasApiCode(error, 'tmdb-failed') ? 'failed' : 'other'
        onFailure({ kind, message: errorMessage(error) })
      },
    )
  }, TYPING_PAUSE_MS)
  return () => {
    clearTimeout(timer)
    controller.abort()
  }
}
