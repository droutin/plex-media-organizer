import {
  Ban, Check, CircleAlert, CircleCheck, Hourglass, LoaderCircle, Minus, Pause, Play, RefreshCw, Square, Undo2, X,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { PanelFrame } from '../components/PlanDetailParts.tsx'
import { STEP_LABELS } from '../labels.ts'
import type { CellState } from '../planView.ts'
import type { ItemRow, RunState } from '../runState.ts'
import {
  canExclude,
  columnCountLabel,
  controlText,
  currentStepView,
  fileName,
  isItemExcluded,
  isVideoItem,
  leftBehindText,
  outOfLabel,
  ranText,
  RUN_STATUS_TEXTS,
  runResult,
  runStatus,
  startedText,
  stoppedText,
  stoppingText,
  type RunStatus,
} from '../runText.ts'
import { COLUMN_LABELS, PLAN_COLUMNS, runView, type RunView } from '../runView.ts'
import type { RunControls } from '../useRun.ts'

export interface RunPanelProps {
  run: RunControls
  now: Date
  onUndo: (logPath: string) => void
  onDone: () => void
}

const TITLE = 'Usporiadať videá'

const STATUS_ICONS: Record<RunStatus, LucideIcon> = {
  running: LoaderCircle,
  paused: Pause,
  stopping: Hourglass,
  done: CircleCheck,
  stopped: Ban,
  failed: CircleAlert,
}

const STEP_ICONS: Record<CellState, LucideIcon> = {
  running: LoaderCircle,
  planned: Hourglass,
  done: Check,
  failed: X,
  none: Minus,
}

export function RunPanel({ run, now, onUndo, onDone }: RunPanelProps) {
  const { state, lostMessage, controlError, isEnding, hasEndedUnseen } = run
  const { outcome, startedAt, endedAt } = state
  const doneButton = (
    <Button kind="primary" icon={Check} autoFocus onClick={onDone}>
      Hotovo
    </Button>
  )
  if (hasEndedUnseen) {
    return (
      <PanelFrame title={TITLE} footer={doneButton}>
        <Notice tone="info" role="status">
          Beh medzitým skončil. Výsledok nájdeš v Procesoch.
        </Notice>
      </PanelFrame>
    )
  }
  if (lostMessage !== null) {
    return (
      <PanelFrame
        title={TITLE}
        footer={
          <Button kind="primary" icon={RefreshCw} onClick={run.retry}>
            Skúsiť znova
          </Button>
        }
      >
        <Notice tone="danger" role="alert">
          {lostMessage}
        </Notice>
      </PanelFrame>
    )
  }

  const view = runView(state)
  const status = runStatus(state)
  const { label } = RUN_STATUS_TEXTS[status]
  const StatusIcon = STATUS_ICONS[status]
  const isPaused = state.control === 'paused'
  const step = currentStepView(state)
  const subtitle =
    startedAt === null ? undefined : endedAt === null ? startedText(startedAt, now) : ranText(startedAt, endedAt, now)
  const written = PLAN_COLUMNS.filter((column) => view.written[column] > 0)
  const announcement = outcome === null ? (step?.announcement ?? '') : runResult(outcome, 'inbox').text
  const footer =
    outcome === null ? (
      <>
        <Button
          kind={isPaused ? 'primary' : 'normal'}
          icon={isPaused ? Play : Pause}
          disabled={isEnding}
          onClick={isPaused ? run.resume : run.pause}
        >
          {isPaused ? 'Pokračovať' : 'Pozastaviť'}
        </Button>
        <Button icon={Square} disabled={isEnding} onClick={run.cancel}>
          Zastaviť
        </Button>
      </>
    ) : (
      <>
        {outcome.kind === 'apply' && written.length > 0 && (
          <Button icon={Undo2} onClick={() => onUndo(outcome.logPath)}>
            Vrátiť
          </Button>
        )}
        {doneButton}
      </>
    )

  return (
    <PanelFrame title={TITLE} subtitle={subtitle} footer={footer}>
      <div className={`panel-run panel-run-${status}`}>
        <p>
          <StatusIcon size={20} className={status === 'running' ? 'spin' : undefined} />
          <strong>{label}</strong>
          {view.videosTotal > 0 && <span>{outOfLabel(view.videosDone, view.videosTotal, 'video')}</span>}
        </p>
        {view.videosTotal > 0 ? (
          <progress value={view.videosDone} max={view.videosTotal} aria-label="Priebeh behu" />
        ) : (
          <progress aria-label="Priebeh behu" />
        )}
      </div>
      <p role="status" className="visually-hidden">
        {label}. {announcement}
      </p>
      {controlError !== null && (
        <Notice tone="danger" role="alert">
          {controlError}
        </Notice>
      )}
      {view.current !== null ? (
        <CurrentVideo current={view.current} />
      ) : (
        step !== null &&
        !state.isFinishing && (
          <p className="muted">
            {step.fileName !== null && <span className="path">{step.fileName} </span>}
            {step.label}
          </p>
        )
      )}
      {outcome === null ? (
        <p className="muted small">{hintOf(state, view)}</p>
      ) : (
        outcome.kind === 'apply' && outcome.cancelled && <p className="muted">{stoppedText(outcome.finishedVideos, outcome.remainingVideos)}</p>
      )}
      <Problems state={state} view={view} />
      {outcome !== null && !outcome.cancelled && (
        <>
          {written.length > 0 && (
            <section>
              <h3>Zapísané</h3>
              <dl className="panel-counts">
                {written.map((column) => (
                  <div key={column}>
                    <dt>{COLUMN_LABELS[column]}</dt>
                    <dd>{columnCountLabel(column, view.written[column])}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
          <p className="muted small">{leftBehind(state)}</p>
        </>
      )}
      {(outcome === null || outcome.cancelled) && view.recent.length > 0 && (
        <section>
          <h3>Posledné videá</h3>
          <ul className="panel-steps">
            {view.recent.map((video) => (
              <li key={video.key} className="panel-step-done">
                <Check size={16} />
                <span>{video.label}</span>
                <small>Všetko hotové</small>
              </li>
            ))}
          </ul>
        </section>
      )}
      {outcome?.kind === 'apply' && (
        <p className="muted small">
          Log:{' '}
          <span className="path" title={outcome.logPath}>
            {fileName(outcome.logPath)}
          </span>
        </p>
      )}
    </PanelFrame>
  )
}

function CurrentVideo({ current }: { current: NonNullable<RunView['current']> }) {
  return (
    <section>
      <h3>{current.label}</h3>
      <ul className="panel-steps">
        {current.steps.map((step) => {
          const Icon = STEP_ICONS[step.state]
          return (
            <li key={step.column} className={`panel-step-${step.state}`}>
              <Icon size={16} className={step.state === 'running' ? 'spin' : undefined} />
              <span>{step.label}</span>
              <small>{step.text}</small>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function hintOf(state: RunState, view: RunView): string {
  if (state.isFinishing) return currentStepView(state)?.label ?? ''
  switch (state.control) {
    case 'running':
      return 'Môžeš odísť na inú stránku, beh pokračuje. Nájdeš ho v Procesoch.'
    case 'paused':
      return runStatus(state) === 'paused' ? 'Rozrobený krok sa dokončil. Ďalší začne, keď dáš Pokračovať.' : controlText(state)
    case 'cancelling':
      return view.current === null ? controlText(state) : stoppingText(view.current.label)
  }
}

// A step that failed, and a conflict the plan did not have, each with the server's reason.
function Problems({ state, view }: { state: RunState; view: RunView }) {
  const items = new Map(state.items.map((item) => [item.key, item]))
  const rows = state.itemRows.filter((entry) => !entry.isLeftOut)
  const failed = rows.filter((entry) => entry.row.status === 'Failed')
  const conflicts = rows.filter((entry) => entry.row.status === 'Conflict' && items.get(entry.itemKey)?.status !== 'Conflict')
  const labels = new Map(view.failed.map((video) => [video.key, video.label]))
  const list = (title: string, entries: ItemRow[]) =>
    entries.length > 0 && (
      <section>
        <h3>{title}</h3>
        <ul className="panel-problems">
          {entries.map(({ itemKey, row }) => (
            <li key={`${row.action}|${row.source}|${row.destination}`}>
              <p title={row.destination || row.source}>
                <X size={16} />
                <span>{labels.get(itemKey) ?? items.get(itemKey)?.title}</span>
                <small>{STEP_LABELS[row.action]}</small>
              </p>
              <p className="muted">{row.reason}</p>
            </li>
          ))}
        </ul>
      </section>
    )
  return (
    <>
      {list('Zlyhalo', failed)}
      {list('Na kontrolu', conflicts)}
    </>
  )
}

function leftBehind(state: RunState): string {
  const excluded = new Set(state.excludedSources)
  const videos = state.items.filter(isVideoItem)
  const leftOut = videos.filter((item) => canExclude(item) && isItemExcluded(item, excluded)).length
  const review = videos.filter((item) => !canExclude(item) && (item.status === 'NeedsReview' || item.status === 'Conflict')).length
  return leftBehindText(leftOut, review)
}
