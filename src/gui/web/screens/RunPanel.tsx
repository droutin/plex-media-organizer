import {
  Ban, Check, CircleAlert, CircleCheck, Hourglass, LoaderCircle, Minus, Pause, Play, RefreshCw, Square, Undo2, X,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import { countVideos } from '../../../core/planSummary.ts'
import { audioRunSubtitle } from '../audioRun.ts'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { PanelFrame } from '../components/PlanDetailParts.tsx'
import { STEP_LABELS } from '../labels.ts'
import type { CellState } from '../planView.ts'
import type { ItemRow, RunState } from '../runState.ts'
import {
  columnCountLabel,
  controlText,
  currentStepView,
  fileName,
  isItemExcluded,
  leftBehindText,
  outOfLabel,
  ranText,
  RUN_STATUS_TEXTS,
  RUN_TITLES,
  runResult,
  runStatus,
  startedText,
  stoppedText,
  stoppingText,
  type RunSlot,
  type RunStatus,
} from '../runText.ts'
import { UNDO_BUSY_REASON } from '../processView.ts'
import { ACTION_COLUMNS, COLUMN_LABELS, PLAN_COLUMNS, runView, type RunView } from '../runView.ts'
import type { RunControls } from '../useRun.ts'

export type RunPanelProps = {
  /** What the run works on; its texts say where the other videos stay. */
  slot: RunSlot
  run: RunControls
  now: Date
} & (
  /** `onUndo` is null while another run goes on. */
  | { onUndo: ((logPath: string) => void) | null; onDone: () => void }
  /** On the process page, where the run is steered from its card. */
  | { footer: ReactNode; onClose: () => void }
  /** On the page of unrecognized videos: the name of the one video, whose run is steered from the process page. */
  | { video: string }
)

export const STATUS_ICONS: Record<RunStatus, LucideIcon> = {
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

export function RunPanel(props: RunPanelProps) {
  const { slot, run, now } = props
  const onClose = 'footer' in props ? props.onClose : undefined
  const { state, lostMessage, controlError, isEnding } = run
  const { outcome, startedAt, endedAt } = state
  if (lostMessage !== null) {
    return (
      <PanelFrame
        title={RUN_TITLES[slot]}
        onClose={onClose}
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
  const isPaused = state.control === 'paused'
  const step = currentStepView(state)
  const isSteeredElsewhere = !('onUndo' in props)
  const timeLine = startedAt === null ? undefined : endedAt === null ? startedText(startedAt, now) : ranText(startedAt, endedAt, now)
  const subtitle = 'video' in props ? props.video : ((slot === 'audio' ? audioRunSubtitle(state) : null) ?? timeLine)
  const written = PLAN_COLUMNS.filter((column) => view.written[column] > 0)
  const announcement = outcome?.kind === 'apply' ? runResult(outcome, slot).text : (step?.announcement ?? '')
  return (
    <PanelFrame title={RUN_TITLES[slot]} subtitle={subtitle} footer={footer()} onClose={onClose}>
      <RunProgress status={status} view={view} barValue={view.videosDone} />
      <p role="status" className="visually-hidden">
        {label}. {announcement}
      </p>
      {controlError !== null && (
        <Notice tone="danger" role="alert">
          {controlError}
        </Notice>
      )}
      {view.current !== null ? (
        <CurrentVideo current={view.current} isNamed={!('video' in props)} />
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
        // the hint of a run that goes on points to the page this one already is; an assigned video shows only its steps
        !(isSteeredElsewhere && state.control === 'running' && !state.isFinishing) && <p className="muted small">{hintOf(state, view, slot)}</p>
      ) : (
        outcome.kind === 'apply' && outcome.cancelled && <p className="muted panel-keep">{stoppedText(outcome.finishedVideos, outcome.remainingVideos, slot)}</p>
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
          <p className="muted small">{leftBehind(state, slot)}</p>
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
        <p className="muted small panel-keep">
          Log:{' '}
          <span className="path" title={outcome.logPath}>
            {fileName(outcome.logPath)}
          </span>
        </p>
      )}
    </PanelFrame>
  )

  function footer(): ReactNode {
    if ('footer' in props) return props.footer
    if ('video' in props) return undefined
    const { onUndo, onDone } = props
    // the keys keep a focused Pozastaviť from turning into Vrátiť under a key press
    if (outcome === null) {
      return (
        <>
          <Button
            key="pause"
            kind={isPaused ? 'primary' : 'normal'}
            icon={isPaused ? Play : Pause}
            disabled={isEnding}
            onClick={isPaused ? run.resume : run.pause}
          >
            {isPaused ? 'Pokračovať' : 'Pozastaviť'}
          </Button>
          <Button key="stop" icon={Square} disabled={isEnding} onClick={run.cancel}>
            Zastaviť
          </Button>
        </>
      )
    }
    return (
      <>
        {outcome.kind === 'apply' && written.length > 0 && (
          <Button
            key="undo"
            icon={Undo2}
            disabled={onUndo === null}
            title={onUndo === null ? UNDO_BUSY_REASON : undefined}
            onClick={() => onUndo?.(outcome.logPath)}
          >
            Vrátiť
          </Button>
        )}
        <DoneButton key="done" onClick={onDone} />
      </>
    )
  }
}

// Takes the focus from the footer it replaces, never from the search or a dialog.
function DoneButton({ onClick }: { onClick: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const focused = document.activeElement
    const isFree = focused === document.body || button.current?.parentElement?.contains(focused)
    if (isFree && document.querySelector('[aria-modal="true"]') === null) button.current?.focus()
  }, [])
  return (
    <Button ref={button} kind="primary" icon={Check} onClick={onClick}>
      Hotovo
    </Button>
  )
}

/** The state of a run with its bar; `barValue` is in videos and may count a part of the one in work. */
export function RunProgress({ status, view, barValue }: { status: RunStatus; view: RunView; barValue: number }) {
  const StatusIcon = STATUS_ICONS[status]
  return (
    <div className={`panel-run panel-run-${status}`}>
      <p>
        <StatusIcon size={20} className={status === 'running' ? 'spin' : undefined} />
        <strong>{RUN_STATUS_TEXTS[status].label}</strong>
        {view.videosTotal > 0 && <span>{outOfLabel(view.videosDone, view.videosTotal, 'video')}</span>}
      </p>
      {view.videosTotal > 0 ? (
        <progress value={barValue} max={view.videosTotal} aria-label="Priebeh behu" />
      ) : (
        <progress aria-label="Priebeh behu" />
      )}
    </div>
  )
}

export function CurrentVideo({ current, isNamed }: { current: NonNullable<RunView['current']>; isNamed: boolean }) {
  return (
    <section>
      {isNamed && <h3>{current.label}</h3>}
      <ul className="panel-steps">
        {current.steps.map((step) => {
          const Icon = STEP_ICONS[step.state]
          return (
            <li key={step.label} className={`panel-step-${step.state}`}>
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

function hintOf(state: RunState, view: RunView, slot: RunSlot): string {
  if (state.isFinishing) return currentStepView(state)?.label ?? ''
  switch (state.control) {
    case 'running':
      return 'Môžeš odísť na inú stránku, beh pokračuje. Nájdeš ho v Procesoch.'
    case 'paused':
      return runStatus(state) === 'paused' ? 'Rozrobený krok sa dokončil. Ďalší začne, keď dáš Pokračovať.' : controlText(state)
    case 'cancelling':
      return view.current === null ? controlText(state) : stoppingText(view.current.label, slot)
  }
}

// A step that failed, and a conflict the plan did not have, each with the server's reason.
function Problems({ state, view }: { state: RunState; view: RunView }) {
  const items = new Map(state.items.map((item) => [item.key, item]))
  const rows = state.itemRows.filter((entry) => !entry.isLeftOut)
  const failed = rows.filter((entry) => entry.row.status === 'Failed')
  const conflicts = rows.filter((entry) => entry.row.status === 'Conflict' && items.get(entry.itemKey)?.status !== 'Conflict')
  const labels = new Map(view.failed.map((video) => [video.key, video.label]))
  // one entry for each video and plan column, however many of its files failed
  const list = (title: string, entries: ItemRow[]) =>
    entries.length > 0 && (
      <section className={state.outcome === null ? undefined : 'panel-keep'}>
        <h3>{title}</h3>
        <ul className="panel-problems">
          {[...Map.groupBy(entries, ({ itemKey, row }) => `${itemKey}|${ACTION_COLUMNS[row.action] ?? row.action}`)].map(([key, group]) => {
            const { itemKey, row: first } = group[0]!
            const column = ACTION_COLUMNS[first.action]
            return (
              <li key={key}>
                <p>
                  <X size={16} />
                  <span>{labels.get(itemKey) ?? items.get(itemKey)?.title}</span>
                  <small>{column === null ? STEP_LABELS[first.action] : COLUMN_LABELS[column]}</small>
                </p>
                {[...Map.groupBy(group, ({ row }) => row.reason)].map(([reason, sameReason]) => (
                  <div key={reason}>
                    {group.length > 1 &&
                      sameReason.map(({ row }) => {
                        const path = row.destination || row.source
                        return (
                          <p key={`${row.action}|${row.source}|${row.destination}`} className="path" title={path}>
                            {fileName(path)}
                          </p>
                        )
                      })}
                    <p className="muted">{reason}</p>
                  </div>
                ))}
              </li>
            )
          })}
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

function leftBehind(state: RunState, slot: RunSlot): string {
  const excluded = new Set(state.excludedKeys)
  const taken = state.items.filter((item) => !isItemExcluded(item, excluded))
  const { leftOut, review } = countVideos(state.items, new Set(taken.map((item) => item.key)))
  return leftBehindText(leftOut, review, slot)
}
