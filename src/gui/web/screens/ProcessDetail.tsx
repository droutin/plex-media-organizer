import { ArrowRight, RefreshCw, Undo2, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { errorMessage } from '../../../core/errors.ts'
import type { ProcessDetail as RunDetail, ProcessEntry } from '../../../core/runHistory.ts'
import { fetchProcessDetail } from '../api.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { PanelFrame } from '../components/PlanDetailParts.tsx'
import { PROCESS_ICONS } from '../components/ProcessCard.tsx'
import type { Tab } from '../flow.ts'
import {
  finishedPanel,
  undoWorkRows,
  type FinishedCard,
  type LabelledText,
  type ProcessOperation,
  type ProcessStatus,
  type RunningCard,
} from '../processView.ts'
import { controlText, planningProgress, startedText } from '../runText.ts'
import type { RunControls } from '../useRun.ts'
import { RunPanel } from './RunPanel.tsx'

/** The operation that goes on, with the run that follows it and the page it belongs to. */
export type RunningProcess =
  | { operation: Extract<ProcessOperation, { kind: 'apply' }>; run: RunControls; tab: Tab }
  | { operation: Extract<ProcessOperation, { kind: 'undo' }>; run: RunControls }
  | { operation: Extract<ProcessOperation, { kind: 'planning' }>; tab: Tab }

const OPEN_LABELS: Record<Tab, string> = {
  inbox: 'Otvoriť v Nových videách',
  movies: 'Otvoriť vo Filmoch',
  shows: 'Otvoriť v Seriáloch',
  unmatched: 'Otvoriť v Nerozpoznaných',
}

export interface RunningDetailProps {
  card: RunningCard
  process: RunningProcess
  now: Date
  onOpen: (tab: Tab) => void
  onClose: () => void
}

export function RunningDetail({ card, process, now, onOpen, onClose }: RunningDetailProps) {
  const openButton = (tab: Tab) => (
    <Button icon={ArrowRight} onClick={() => onOpen(tab)}>
      {OPEN_LABELS[tab]}
    </Button>
  )
  if (!('run' in process)) {
    const { progress, control } = process.operation
    const { detail, announcement } = planningProgress(progress, control)
    return (
      <PanelFrame title={card.title} footer={openButton(process.tab)} onClose={onClose}>
        <StateRow status={card} countText={card.countText} />
        <p className="muted">{detail}</p>
        <p role="status" className="visually-hidden">
          {announcement}
        </p>
      </PanelFrame>
    )
  }
  if ('tab' in process) {
    return <RunPanel slot={process.operation.slot} run={process.run} now={now} footer={openButton(process.tab)} onClose={onClose} />
  }
  const { state, lostMessage, controlError, retry } = process.run
  const waitText = controlText(state)
  // the state row says the same once the step before a pause is done
  const isRepeated = waitText === card.statusText
  return (
    <PanelFrame
      title={card.title}
      subtitle={state.startedAt === null ? undefined : startedText(state.startedAt, now)}
      onClose={onClose}
      footer={
        lostMessage === null ? undefined : (
          <Button kind="primary" icon={RefreshCw} onClick={retry}>
            Skúsiť znova
          </Button>
        )
      }
    >
      {lostMessage === null ? (
        <StateRow status={card} countText={card.countText} />
      ) : (
        <Notice tone="danger" role="alert">
          {lostMessage}
        </Notice>
      )}
      <p role="status" className="muted small">
        {isRepeated ? '' : waitText}
      </p>
      {controlError !== null && (
        <Notice tone="danger" role="alert">
          {controlError}
        </Notice>
      )}
      {state.undo !== null && <Counts title="Čo sa robí" rows={undoWorkRows(state.undo.counts)} />}
    </PanelFrame>
  )
}

export interface FinishedDetailProps {
  card: FinishedCard
  entry: ProcessEntry
  now: Date
  /** An undo was asked for just now. */
  isUndoLocked: boolean
  onUndo: () => void
  onClose: () => void
}

type Loaded = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; detail: RunDetail }

export function FinishedDetail({ card, entry, now, isUndoLocked, onUndo, onClose }: FinishedDetailProps) {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoaded({ kind: 'loading' })
    fetchProcessDetail(entry.logPath).then(
      (detail) => {
        if (!cancelled) setLoaded({ kind: 'ready', detail })
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ kind: 'error', message: errorMessage(error) })
      },
    )
    return () => {
      cancelled = true
    }
  }, [entry.logPath, attempt])

  const { undoButton } = card
  const footer =
    undoButton === null ? undefined : (
      <Button icon={Undo2} disabled={undoButton.kind === 'disabled' || isUndoLocked} title={undoButton.kind === 'disabled' ? undoButton.reason : undefined} onClick={onUndo}>
        Vrátiť
      </Button>
    )
  const panel = loaded.kind === 'ready' ? finishedPanel(entry, loaded.detail, now) : null
  return (
    <PanelFrame title={card.title} subtitle={panel?.timeText} footer={footer} onClose={onClose}>
      {body()}
    </PanelFrame>
  )

  function body(): ReactNode {
    switch (loaded.kind) {
      case 'loading':
        return <BusyBar label="Načítavam podrobnosti…" />
      case 'error':
        return (
          <Notice
            tone="danger"
            role="alert"
            action={
              <Button icon={RefreshCw} onClick={() => setAttempt(attempt + 1)}>
                Skúsiť znova
              </Button>
            }
          >
            {loaded.message}
          </Notice>
        )
      case 'ready':
        return finished()
    }
  }

  function finished() {
    if (panel === null) return null
    const { bar, countText, error, written, problems, leftBehind, undone } = panel
    return (
      <>
        <div>
          <StateRow status={panel} countText={countText} />
          {bar !== null && <progress className={`process-bar-${panel.tone}`} value={bar.value} max={bar.max} aria-label="Priebeh behu" />}
        </div>
        {error !== null && <Notice tone="danger">{error}</Notice>}
        {written.length > 0 && <Counts title="Zapísané" rows={written} />}
        {problems.length > 0 && <Problems title="Problémy" problems={problems} />}
        {leftBehind !== '' && <p className="muted small">{leftBehind}</p>}
        {undone !== null && (
          <>
            {undone.rows.length > 0 && <Counts title="Vrátenie" rows={undone.rows} />}
            {undone.error !== null && <Notice tone="danger">{undone.error}</Notice>}
            {undone.problems.length > 0 && <Problems title="Nevrátené" problems={undone.problems} />}
          </>
        )}
      </>
    )
  }
}

function StateRow({ status, countText }: { status: ProcessStatus; countText: string | null }) {
  const Icon = PROCESS_ICONS[status.icon]
  return (
    <p className={`process-state process-tone-${status.tone}`}>
      <Icon size={20} className={status.icon === 'running' ? 'spin' : undefined} />
      <strong>{status.statusText}</strong>
      <span>{countText}</span>
    </p>
  )
}

function Counts({ title, rows }: { title: string; rows: LabelledText[] }) {
  return (
    <section>
      <h3>{title}</h3>
      <dl className="panel-counts">
        {rows.map(({ label, text }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

function Problems({ title, problems }: { title: string; problems: Array<{ file: string; step?: string; reason: string }> }) {
  return (
    <section>
      <h3>{title}</h3>
      <ul className="panel-problems">
        {problems.map(({ file, step, reason }, position) => (
          <li key={position}>
            <p>
              <X size={16} />
              <span className="path">{file}</span>
              <small>{step}</small>
            </p>
            <p className="muted">{reason}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
