import { Activity, CircleAlert, RefreshCw, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { errorMessage } from '../../../core/errors.ts'
import type { ProcessEntry } from '../../../core/runHistory.ts'
import { undoRowPath } from '../../../core/undoRowPath.ts'
import type { UndoPreview } from '../../protocol.ts'
import { fetchProcesses, previewUndo } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ProcessCard, WaitingProcessCard, type ProcessControls } from '../components/ProcessCard.tsx'
import { TABS, type Tab } from '../flow.ts'
import { delay } from '../followRun.ts'
import { planControls } from '../planControls.ts'
import { processList, undoConfirm, undoFile, undoWaitText, type RunningCard } from '../processView.ts'
import { useRuns, type Runs } from '../RunsProvider.tsx'
import { QUEUE_NOTE, type RunSlot } from '../runText.ts'
import type { Workspace } from '../useWorkspace.ts'
import { ConfirmModal } from './ConfirmModal.tsx'
import { FinishedDetail, RunningDetail, type RunningProcess } from './ProcessDetail.tsx'

export interface ProcessesScreenProps {
  workspace: Workspace
  /** The run whose undo dialog opens at once. */
  undoOf?: string
  onOpen: (tab: Tab) => void
  onError: (error: unknown) => void
}

type List = { kind: 'loading' } | { kind: 'error'; message: string; entries: ProcessEntry[] } | { kind: 'ready'; entries: ProcessEntry[] }

/** The plan the run of each page applies. */
const TAB_SLOTS: Record<Tab, RunSlot> = { inbox: 'inbox', movies: 'library', shows: 'library', unmatched: 'unmatched' }
// a starting guess, not measured
const BUSY_RETRY_MS = 500

export function ProcessesScreen({ workspace, undoOf, onOpen, onError }: ProcessesScreenProps) {
  const runs = useRuns()
  const [list, setList] = useState<List>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  // the log of a finished run or the kind of the running operation; null follows the running one, else the newest
  const [selected, setSelected] = useState<string | null>(undoOf ?? null)
  const [isPanelOpen, setPanelOpen] = useState(false)
  const [undoTarget, setUndoTarget] = useState(undoOf ?? null)
  // the run or undo that went on last while the page is open; `undone` is the run an undo was of
  const lastRun = useRef<{ undone: string | null } | null>(null)
  const side = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)

  useEffect(() => {
    workspace.requestSync()
    // another tab may have started or finished a run meanwhile
    const catchUp = () => {
      workspace.requestSync()
      setAttempt((count) => count + 1)
    }
    window.addEventListener('focus', catchUp)
    return () => window.removeEventListener('focus', catchUp)
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchProcesses().then(
      (entries) => {
        if (!cancelled) setList({ kind: 'ready', entries })
      },
      (error: unknown) => {
        if (!cancelled) setList((shown) => ({ kind: 'error', message: errorMessage(error), entries: shown.kind === 'loading' ? [] : shown.entries }))
      },
    )
    return () => {
      cancelled = true
    }
  }, [workspace.runEnds, attempt])

  const running = runningProcess(workspace, runs)
  if (running?.operation.kind === 'undo') lastRun.current = { undone: running.operation.state.undo?.logPath ?? null }
  else if (running?.operation.kind === 'apply') lastRun.current = { undone: null }

  const now = new Date()
  const entries = list.kind === 'loading' ? [] : list.entries
  const { subtitle, running: runningCard, waiting, finished } = processList(running?.operation ?? null, workspace.waiting, entries, now)
  const isUndoStarting = workspace.starting.has('undo')
  // the plan made after a run does not take the panel from its result
  const isFollowed = runningCard?.operation !== 'planning' || lastRun.current === null
  const chosen = finished.find((card) => card.id === selected)
  const isRunningSelected = runningCard !== null && (selected === runningCard.operation || (chosen === undefined && isFollowed))
  const shown = isRunningSelected ? undefined : (chosen ?? finished.find((card) => card.id === lastRun.current?.undone) ?? finished[0])
  const shownEntry = entries.find((entry) => entry.logPath === shown?.logPath)
  const selectedId = isRunningSelected ? runningCard.operation : shown?.id

  useEffect(() => {
    if (isPanelOpen) side.current?.querySelector<HTMLElement>('.panel-close')?.focus()
  }, [isPanelOpen])

  // the panel that showed the end of an operation took the focused button away
  useEffect(() => {
    const isFocusLost = document.activeElement === document.body && document.querySelector('[aria-modal="true"]') === null
    if (isPanelOpen && isFocusLost) side.current?.querySelector<HTMLElement>('.panel-close')?.focus()
  }, [selectedId])

  function select(id: string) {
    setSelected(id)
    setPanelOpen(true)
  }

  function closePanel() {
    page.current?.querySelector<HTMLElement>('.process-select[aria-pressed="true"]')?.focus()
    setPanelOpen(false)
  }

  function closeOnEscape(event: KeyboardEvent) {
    if (event.key === 'Escape') closePanel()
  }

  function controlsOf(process: RunningProcess, card: RunningCard): ProcessControls {
    if ('run' in process) {
      const { isEnding, lostMessage, pause, resume, cancel } = process.run
      return { isEnding: isEnding || lostMessage !== null, pause, resume, cancel }
    }
    return { isEnding: card.control === 'cancelling' || process.operation.runId === null, ...planControls(process.operation.runId, onError) }
  }

  return (
    <div className="processes" ref={page}>
      <PageHeader title="Procesy" subtitle={subtitle === '' ? undefined : subtitle} />
      {content()}
      {undoTarget !== null && (
        <UndoDialog
          key={undoTarget}
          logPath={undoTarget}
          waitText={undoWaitText(undoTarget, running?.operation ?? null, workspace.waiting)}
          isQueueBusy={workspace.isBusy}
          onBusy={workspace.requestSync}
          onConfirm={(logPath) => {
            setUndoTarget(null)
            setSelected(null)
            workspace.startUndo(logPath)
          }}
          onCancel={() => setUndoTarget(null)}
        />
      )}
    </div>
  )

  function content() {
    const retry = (
      <Button
        icon={RefreshCw}
        onClick={() => {
          setList({ kind: 'loading' })
          setAttempt(attempt + 1)
        }}
      >
        Skúsiť znova
      </Button>
    )
    if (runningCard === null && waiting.length === 0) {
      switch (list.kind) {
        case 'loading':
          return (
            <div className="page-body">
              <BusyBar label="Načítavam procesy…" />
            </div>
          )
        case 'error':
          if (finished.length > 0) break
          return <EmptyState icon={CircleAlert} title="Zoznam procesov sa nedá načítať" text={<span role="alert">{list.message}</span>} action={retry} />
        case 'ready':
          if (finished.length === 0) {
            return <EmptyState icon={Activity} title="Zatiaľ žiadny proces" text="Ukáže sa tu po tom, čo niečo usporiadaš alebo zapíšeš metadáta." />
          }
      }
    }
    return (
      <div className="processes-body">
        <div className="processes-list">
          {runningCard !== null && running !== null && (
            <>
              <h2>Prebieha</h2>
              <ul aria-label="Prebieha">
                <li>
                  <ProcessCard
                    card={runningCard}
                    controls={controlsOf(running, runningCard)}
                    isSelected={isRunningSelected}
                    onSelect={() => select(runningCard.operation)}
                  />
                </li>
              </ul>
            </>
          )}
          {waiting.length > 0 && (
            <>
              <h2>Čaká</h2>
              <ul aria-label="Čaká">
                {waiting.map((card) => (
                  <li key={card.id}>
                    <WaitingProcessCard card={card} onRemove={() => void workspace.removeWaiting(card.id)} />
                  </li>
                ))}
              </ul>
            </>
          )}
          {list.kind === 'loading' && <BusyBar label="Načítavam procesy…" />}
          {list.kind === 'error' && (
            <Notice tone="danger" role="alert" action={retry}>
              {list.message}
            </Notice>
          )}
          {finished.length > 0 && (
            <>
              <h2>Skončené</h2>
              <ul aria-label="Skončené">
                {finished.map((card) => (
                  <li key={card.id}>
                    <ProcessCard card={card} isSelected={card.id === selectedId} onSelect={() => select(card.id)} isUndoLocked={isUndoStarting} onUndo={() => setUndoTarget(card.logPath)} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div className={`processes-side${isPanelOpen ? ' processes-side-open' : ''}`} ref={side} onKeyDown={closeOnEscape}>
          {isRunningSelected && running !== null && (
            <RunningDetail card={runningCard} process={running} now={now} onOpen={onOpen} onClose={closePanel} />
          )}
          {shown !== undefined && shownEntry !== undefined && (
            <FinishedDetail key={shown.id} card={shown} entry={shownEntry} now={now} isUndoLocked={isUndoStarting} onUndo={() => setUndoTarget(shown.logPath)} onClose={closePanel} />
          )}
        </div>
      </div>
    )
  }
}

/** The one operation that goes on; a run with a result or one that ended unseen is over. */
function runningProcess(workspace: Workspace, runs: Runs): RunningProcess | null {
  const isOn = (run: Runs['undo']) => run.state.outcome === null && !run.hasEndedUnseen
  if (workspace.undoRun !== null && isOn(runs.undo)) return { operation: { kind: 'undo', state: runs.undo.state }, run: runs.undo }
  for (const tab of TABS) {
    const run = runs[tab]
    if (workspace.applyRuns[tab] !== null && isOn(run)) {
      return { operation: { kind: 'apply', slot: TAB_SLOTS[tab], state: run.state }, run, tab }
    }
  }
  const { inbox, libraryPlan, audioRun } = workspace
  if (audioRun !== null && isOn(runs.audio)) {
    return { operation: { kind: 'apply', slot: 'audio', state: runs.audio.state }, run: runs.audio, tab: audioRun.tab }
  }
  if (libraryPlan?.plan.kind === 'planning') {
    const { tab, overwrite, plan } = libraryPlan
    const { runId, progress, control } = plan
    return { operation: { kind: 'planning', place: { slot: 'library', tab, overwrite }, runId, progress, control }, tab }
  }
  if (inbox.kind === 'planning') {
    const { runId, progress, control } = inbox
    return { operation: { kind: 'planning', place: { slot: 'inbox' }, runId, progress, control }, tab: 'inbox' }
  }
  return null
}

type Preview =
  | { kind: 'loading'; isBlocked: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; preview: UndoPreview }

interface UndoDialogProps {
  logPath: string
  waitText: string
  /** The undo will have to wait for its turn. */
  isQueueBusy: boolean
  /** Called when the preview has to wait for another operation. */
  onBusy: () => void
  onConfirm: (logPath: string) => void
  onCancel: () => void
}

/** Loads the preview of an undo and asks for it with every file it touches. */
function UndoDialog({ logPath, waitText, isQueueBusy, onBusy, onConfirm, onCancel }: UndoDialogProps) {
  const [state, setState] = useState<Preview>({ kind: 'loading', isBlocked: false })

  useEffect(() => {
    let cancelled = false
    async function load() {
      // no attempt limit: a plan takes as long as its lookups
      while (!cancelled) {
        try {
          const preview = await previewUndo(logPath)
          if (!cancelled) setState({ kind: 'ready', preview })
          return
        } catch (error) {
          if (cancelled) return
          if (!hasApiCode(error, 'busy')) {
            setState({ kind: 'error', message: errorMessage(error) })
            return
          }
          setState({ kind: 'loading', isBlocked: true })
          onBusy()
          await delay(BUSY_RETRY_MS)
        }
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [logPath])

  const preview = state.kind === 'ready' ? state.preview : null
  const texts = preview === null ? null : undoConfirm(preview.mode, preview.counts)
  const canUndo = preview !== null && preview.rows.length > 0
  return (
    <ConfirmModal
      title={texts?.title ?? 'Vrátiť beh?'}
      confirmLabel="Vrátiť"
      confirmIcon={Undo2}
      onConfirm={canUndo ? () => onConfirm(preview.logPath) : null}
      onCancel={onCancel}
    >
      {state.kind === 'loading' && <BusyBar label={state.isBlocked ? waitText : 'Načítavam náhľad…'} />}
      {state.kind === 'error' && (
        <Notice tone="danger" role="alert">
          {state.message}
        </Notice>
      )}
      {preview !== null && (
        <>
          {texts !== null && <p>{texts.text}</p>}
          {texts !== null && texts.note !== '' && <p className="muted">{texts.note}</p>}
          {canUndo && isQueueBusy && <p className="muted">{QUEUE_NOTE}</p>}
          {preview.rows.length === 0 ? (
            <p className="muted">Niet čo vrátiť.</p>
          ) : (
            <ul className="undo-files" tabIndex={0} aria-label="Súbory, ktorých sa vrátenie týka">
              {preview.rows.map((row) => {
                const { action, name, path } = undoFile(row)
                return (
                  <li key={`${row.kind}:${undoRowPath(row)}`}>
                    <span className="muted">{action}</span> {name}
                    <small className="path">{path}</small>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </ConfirmModal>
  )
}
