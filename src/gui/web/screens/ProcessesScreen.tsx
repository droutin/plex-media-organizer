import { Activity, CircleAlert, RefreshCw, Undo2 } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { errorMessage } from '../../../core/errors.ts'
import type { ProcessEntry } from '../../../core/runHistory.ts'
import type { RunMode } from '../../../core/types.ts'
import { undoRowPath } from '../../../core/undoRowPath.ts'
import type { UndoPreview } from '../../protocol.ts'
import { cancelRun, fetchProcesses, pauseRun, previewUndo, resumeRun } from '../api.ts'
import { hasApiCode } from '../apiError.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { Notice } from '../components/Notice.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ProcessCard, type ProcessControls } from '../components/ProcessCard.tsx'
import type { Tab } from '../flow.ts'
import { delay } from '../followRun.ts'
import { processList, undoConfirm, undoFile, type RunningCard } from '../processView.ts'
import { useRuns, type Runs } from '../RunsProvider.tsx'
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

type List = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; entries: ProcessEntry[] }

const RUNNING_ID = 'running'
const APPLY_TABS = ['inbox', 'movies', 'shows'] as const
// a starting guess, not measured
const BUSY_RETRY_MS = 500

export function ProcessesScreen({ workspace, undoOf, onOpen, onError }: ProcessesScreenProps) {
  const runs = useRuns()
  const [list, setList] = useState<List>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  // null follows the running process, else the newest
  const [selected, setSelected] = useState<string | null>(undoOf ?? null)
  const [isPanelOpen, setPanelOpen] = useState(false)
  const [undoTarget, setUndoTarget] = useState(workspace.isRunning ? null : (undoOf ?? null))
  const [isCancellingPlan, setCancellingPlan] = useState(false)
  const lastUndone = useRef<string | null>(null)
  const side = useRef<HTMLDivElement>(null)
  const page = useRef<HTMLDivElement>(null)

  useEffect(() => {
    workspace.followActiveRun().catch(onError)
  }, [])

  useEffect(() => {
    let cancelled = false
    fetchProcesses().then(
      (entries) => {
        if (!cancelled) setList({ kind: 'ready', entries })
      },
      (error: unknown) => {
        if (!cancelled) setList({ kind: 'error', message: errorMessage(error) })
      },
    )
    return () => {
      cancelled = true
    }
  }, [workspace.runEnds, attempt])

  useEffect(() => {
    if (isPanelOpen) side.current?.querySelector<HTMLElement>('.panel-close')?.focus()
  }, [isPanelOpen])

  const running = runningProcess(workspace, runs)
  if (running?.operation.kind !== 'planning' && isCancellingPlan) setCancellingPlan(false)
  // the undone run stays selected once its undo has ended
  if (running?.operation.kind === 'undo') lastUndone.current = running.operation.state.undo?.logPath ?? null
  else if (running?.operation.kind === 'apply') lastUndone.current = null

  const now = new Date()
  const entries = list.kind === 'ready' ? list.entries : []
  const { subtitle, running: runningCard, finished } = processList(running?.operation ?? null, entries, now)
  const isRunningSelected = runningCard !== null && (selected === null || selected === RUNNING_ID)
  const finishedId = selected === null || selected === RUNNING_ID ? lastUndone.current : selected
  const shown = isRunningSelected ? undefined : (finished.find((card) => card.id === finishedId) ?? finished[0])
  const shownEntry = entries.find((entry) => entry.logPath === shown?.logPath)
  const selectedId = isRunningSelected ? RUNNING_ID : shown?.id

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

  async function sendToPlan(request: () => Promise<void>) {
    try {
      await request()
    } catch (error) {
      setCancellingPlan(false)
      // a plan that has just finished takes no more control
      if (!hasApiCode(error, 'wrong-state')) onError(error)
    }
  }

  function controlsOf(process: RunningProcess, card: RunningCard): ProcessControls {
    if ('run' in process) {
      const { isEnding, lostMessage, pause, resume, cancel } = process.run
      return { isEnding: isEnding || lostMessage !== null, pause, resume, cancel }
    }
    return {
      isEnding: isCancellingPlan || card.control === 'cancelling',
      pause: () => void sendToPlan(pauseRun),
      resume: () => void sendToPlan(resumeRun),
      cancel: () => {
        setCancellingPlan(true)
        void sendToPlan(cancelRun)
      },
    }
  }

  return (
    <div className="processes" ref={page}>
      <PageHeader title="Procesy" subtitle={subtitle === '' ? undefined : subtitle} />
      {content()}
      {undoTarget !== null && (
        <UndoDialog
          key={undoTarget}
          logPath={undoTarget}
          mode={entries.find((entry) => entry.logPath === undoTarget)?.mode ?? null}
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
    if (runningCard === null) {
      switch (list.kind) {
        case 'loading':
          return (
            <div className="page-body">
              <BusyBar label="Načítavam procesy…" />
            </div>
          )
        case 'error':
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
                    onSelect={() => select(RUNNING_ID)}
                  />
                </li>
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
                    <ProcessCard card={card} isSelected={card.id === selectedId} onSelect={() => select(card.id)} onUndo={() => setUndoTarget(card.logPath)} />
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
            <FinishedDetail key={shown.id} card={shown} entry={shownEntry} now={now} onUndo={() => setUndoTarget(shown.logPath)} onClose={closePanel} />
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
  for (const tab of APPLY_TABS) {
    const run = runs[tab]
    if (workspace.applyRuns[tab] !== null && isOn(run)) {
      return { operation: { kind: 'apply', slot: tab === 'inbox' ? 'inbox' : 'library', state: run.state }, run, tab }
    }
  }
  const { inbox, libraryPlan } = workspace
  if (libraryPlan?.plan.kind === 'planning') {
    const { tab, overwrite, plan } = libraryPlan
    const { progress, control } = plan
    return { operation: { kind: 'planning', place: { slot: 'library', tab, overwrite }, progress, control }, tab }
  }
  if (inbox.kind === 'planning') {
    const { progress, control } = inbox
    return { operation: { kind: 'planning', place: { slot: 'inbox' }, progress, control }, tab: 'inbox' }
  }
  return null
}

type Preview =
  | { kind: 'loading'; isBlocked: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; preview: UndoPreview }

interface UndoDialogProps {
  logPath: string
  /** Null until the list says how the run wrote. */
  mode: RunMode | null
  onConfirm: (logPath: string) => void
  onCancel: () => void
}

/** Loads the preview of an undo and asks for it with every file it touches. */
function UndoDialog({ logPath, mode, onConfirm, onCancel }: UndoDialogProps) {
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
  const texts = preview === null || mode === null ? null : undoConfirm(mode, preview.counts)
  const canUndo = preview !== null && preview.rows.length > 0
  return (
    <ConfirmModal
      title={texts?.title ?? 'Vrátiť beh?'}
      confirmLabel="Vrátiť"
      confirmIcon={Undo2}
      onConfirm={canUndo ? () => onConfirm(preview.logPath) : null}
      onCancel={onCancel}
    >
      {state.kind === 'loading' && <BusyBar label={state.isBlocked ? 'Náhľad sa načíta, keď skončí príprava plánu.' : 'Načítavam náhľad…'} />}
      {state.kind === 'error' && (
        <Notice tone="danger" role="alert">
          {state.message}
        </Notice>
      )}
      {preview !== null && (
        <>
          {texts !== null && <p>{texts.text}</p>}
          {texts !== null && texts.note !== '' && <p className="muted">{texts.note}</p>}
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
