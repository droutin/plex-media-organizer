import { Power } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { getConfig, getStatus } from './api.ts'
import { AppShell, type NavigationProps, type Page } from './components/AppShell.tsx'
import { Button } from './components/Button.tsx'
import { EmptyState } from './components/EmptyState.tsx'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { Notice } from './components/Notice.tsx'
import type { PlaceQueue } from './components/QueueNotices.tsx'
import { isPending, TABS, waitingAt, type FollowedRun, type openedPlace, type PlaceKey, type Tab } from './flow.ts'
import { TAB_LABELS } from './labels.ts'
import { quitDialogText, unfinishedRunText } from './runText.ts'
import { RunsProvider } from './RunsProvider.tsx'
import { navigate, type Screen } from './screen.ts'
import { ConfirmModal } from './screens/ConfirmModal.tsx'
import { InboxScreen } from './screens/InboxScreen.tsx'
import { LibraryScreen } from './screens/LibraryScreen.tsx'
import { ProcessesScreen } from './screens/ProcessesScreen.tsx'
import { QuitProgress } from './screens/QuitProgress.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UnmatchedScreen } from './screens/UnmatchedScreen.tsx'
import type { FollowedRunCallbacks } from './useRun.ts'
import { processCount, tabStatusOf, useWorkspace } from './useWorkspace.ts'

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'tabs' })
  const [activeTab, setActiveTab] = useState<Tab>('inbox')
  const [bannerMessage, setBannerMessage] = useState<string | null>(null)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const [quitDialog, setQuitDialog] = useState<ReturnType<typeof quitDialogText>>(null)
  const showError = useCallback((error: unknown) => setBannerMessage(errorMessage(error)), [])
  const open = useCallback((next: Screen) => setScreen((current) => navigate(current, next)), [])
  const openPlace = useCallback((place: NonNullable<ReturnType<typeof openedPlace>>) => {
    if (place === 'processes') {
      open({ kind: 'processes' })
      return
    }
    setActiveTab(place)
    open({ kind: 'tabs' })
  }, [])
  const workspace = useWorkspace(showError, openPlace)
  const { start } = workspace

  useEffect(() => {
    let cancelled = false
    Promise.all([getStatus(), getConfig()]).then(
      ([{ unfinishedRun, errorsLogPath, activeRun, waiting, quitting }, { exists }]) => {
        if (cancelled) return
        if (unfinishedRun !== null) setStartupNotice(unfinishedRunText(unfinishedRun, errorsLogPath))
        if (quitting) requestQuit()
        else if (exists) start({ activeRun, waiting, quitting })
        else open({ kind: 'settings', firstRun: true })
      },
      (error: unknown) => {
        if (!cancelled) showError(error)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  function requestQuit() {
    workspace.setQuitting(true)
    setScreen({ kind: 'quitting' })
  }

  async function askToQuit() {
    try {
      const { activeRun, waiting } = await getStatus()
      const dialog = quitDialogText(activeRun, waiting.filter(isPending).length)
      if (dialog === null) requestQuit()
      else setQuitDialog(dialog)
    } catch (error) {
      quitFailed(error)
    }
  }

  function quitFailed(error: unknown) {
    workspace.setQuitting(false)
    setScreen({ kind: 'tabs' })
    workspace.requestFailed(error)
  }

  /** Takes a run that failed or never began off its page. */
  function closeRun(run: FollowedRun) {
    switch (run.kind) {
      case 'inboxApply':
        workspace.closeApply('inbox')
        break
      case 'libraryApply':
        workspace.closeApply(run.tab)
        break
      case 'assignApply':
        workspace.closeApply('unmatched')
        break
      case 'audioApply':
        workspace.closeAudio()
        break
      case 'undo':
        workspace.closeUndo()
        break
    }
  }

  const runCallbacks: FollowedRunCallbacks = {
    onFinished: (run, id) => workspace.refreshAfter(run, id, 'finished'),
    onLost: (run, id) => workspace.refreshAfter(run, id, 'lost'),
    onError: (run, id, error) => {
      closeRun(run)
      workspace.runFailed(run, id, error)
    },
    onRemoved: (run) => {
      closeRun(run)
      // the next run of the place may have waited for it to be free
      workspace.requestSync()
    },
  }

  const exitToTabs = () => open({ kind: 'tabs' })
  const exitSettings = () => open({ kind: workspace.undoRun === null ? 'tabs' : 'processes' })

  function openPage(page: Page) {
    switch (page) {
      case 'processes':
        open({ kind: 'processes' })
        break
      case 'settings':
        open({ kind: 'settings', firstRun: false })
        break
      case 'inbox':
      case 'movies':
      case 'shows':
      case 'unmatched':
        setActiveTab(page)
        exitToTabs()
        break
    }
  }

  function navigation(): NavigationProps | null {
    switch (screen.kind) {
      case 'quitting':
      case 'closed':
        return null
      case 'tabs':
      case 'settings':
      case 'processes':
        return {
          current: screen.kind === 'tabs' ? activeTab : screen.kind,
          statuses: {
            inbox: tabStatusOf('inbox', workspace),
            movies: tabStatusOf('movies', workspace),
            shows: tabStatusOf('shows', workspace),
            unmatched: tabStatusOf('unmatched', workspace),
          },
          // no plan is made before the first settings are saved
          processCount: screen.kind === 'settings' && screen.firstRun ? null : processCount(workspace),
          locked: screen.kind === 'settings' && screen.firstRun,
          onOpen: openPage,
          onQuit: () => void askToQuit(),
        }
    }
  }

  return (
    <RunsProvider applyRuns={workspace.applyRuns} audioRun={workspace.audioRun} undoRun={workspace.undoRun} callbacks={runCallbacks} onUndoEnded={workspace.endUndo}>
      <AppShell navigation={navigation()}>
        <div className="shell-banners">
          {bannerMessage !== null && <ErrorBanner message={bannerMessage} onDismiss={() => setBannerMessage(null)} />}
          {startupNotice !== null && (
            <Notice
              tone="warning"
              role="status"
              action={
                <Button kind="quiet" onClick={() => setStartupNotice(null)}>
                  Zavrieť
                </Button>
              }
            >
              {startupNotice}
            </Notice>
          )}
        </div>
        <div className="shell-page">
          {renderScreen()}
          {TABS.map((tab) => (
            <section key={tab} className="tab-page" aria-label={TAB_LABELS[tab]} hidden={screen.kind !== 'tabs' || tab !== activeTab}>
              {renderTab(tab)}
            </section>
          ))}
        </div>
        {quitDialog !== null && (
          <ConfirmModal
            title={quitDialog.title}
            confirmLabel={quitDialog.confirmLabel}
            onConfirm={() => {
              setQuitDialog(null)
              requestQuit()
            }}
            onCancel={() => setQuitDialog(null)}
          >
            <p>{quitDialog.text}</p>
          </ConfirmModal>
        )}
      </AppShell>
    </RunsProvider>
  )

  function openUndoOf(logPath: string) {
    open({ kind: 'processes', undoOf: logPath })
  }

  function queueOf(key: PlaceKey): PlaceQueue {
    return {
      entries: waitingAt(workspace.waiting, key),
      isStarting: workspace.starting.has(key),
      isBusy: workspace.isBusy,
      onRemove: (id) => void workspace.removeWaiting(id),
    }
  }

  function renderTab(tab: Tab) {
    switch (tab) {
      case 'inbox':
        return (
          <InboxScreen
            state={workspace.inbox}
            selected={workspace.inboxSelected}
            onSelectedChange={workspace.selectInbox}
            run={workspace.applyRuns.inbox}
            queue={queueOf('inbox')}
            onPlan={workspace.planInbox}
            onApply={(excludedKeys) => workspace.startApply('inbox', excludedKeys)}
            onRunClosed={() => workspace.closeApply('inbox')}
            onError={showError}
            onUndo={openUndoOf}
          />
        )
      case 'movies':
      case 'shows':
        return (
          <LibraryScreen
            tab={tab}
            scan={workspace[tab]}
            libraryPlan={workspace.libraryPlan}
            viewMode={workspace.libraryViewMode}
            onViewModeChange={workspace.setLibraryViewMode}
            activeRunId={workspace.activeRunId}
            runEnds={workspace.runEnds}
            onSelectedChange={workspace.selectLibrary}
            run={workspace.applyRuns[tab]}
            queue={queueOf(tab)}
            lastOutputs={workspace.lastOutputs}
            onPlan={(request) => workspace.planLibrary(tab, request)}
            onCancelPlan={() => void workspace.cancelLibraryPlan()}
            onRetryPlan={workspace.retryLibraryPlan}
            onRescan={workspace.rescan[tab]}
            onApply={(excludedKeys) => workspace.startApply(tab, excludedKeys)}
            onRunClosed={() => workspace.closeApply(tab)}
            onError={showError}
            onUndo={openUndoOf}
            audio={{
              run: workspace.audioRun,
              isGoing: workspace.isAudioGoing,
              queue: queueOf('audio'),
              onStart: (edits) => workspace.startAudio(tab, edits),
              onClose: workspace.closeAudio,
            }}
          />
        )
      case 'unmatched':
        return (
          <UnmatchedScreen
            scan={workspace.unmatched}
            run={workspace.applyRuns.unmatched}
            runEnds={workspace.runEnds}
            activeRunId={workspace.activeRunId}
            queue={queueOf('unmatched')}
            onRescan={workspace.rescan.unmatched}
            onMove={workspace.startAssign}
            onRunClosed={() => workspace.closeApply('unmatched')}
            onOpen={openPage}
          />
        )
    }
  }

  function renderScreen() {
    switch (screen.kind) {
      case 'tabs':
        return null
      case 'settings':
        return (
          <SettingsForm
            firstRun={screen.firstRun}
            blocker={workspace.isRunning ? 'run' : workspace.isWaiting ? 'waiting' : null}
            onSaved={() => {
              if (screen.firstRun) exitSettings()
              // only runs that could not begin are left in a queue that lets the settings be saved
              workspace.start({ activeRun: null, waiting: workspace.waiting, quitting: false })
            }}
            onError={showError}
          />
        )
      case 'processes':
        return (
          <ProcessesScreen workspace={workspace} undoOf={screen.undoOf} onOpen={openPage} onError={showError} />
        )
      case 'quitting':
        return (
          <QuitProgress
            onClosed={(runError) => setScreen({ kind: 'closed', runError: runError === null ? null : runError.message })}
            onLost={quitFailed}
            onError={quitFailed}
          />
        )
      case 'closed':
        return (
          <>
            {screen.runError !== null && (
              <div className="shell-banners">
                <Notice tone="danger" role="alert">
                  Posledná operácia zlyhala: {screen.runError}
                </Notice>
              </div>
            )}
            <EmptyState icon={Power} title="Program je ukončený" text="Okno môžeš zavrieť." />
          </>
        )
    }
  }
}
