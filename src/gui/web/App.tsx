import { Activity, Power } from 'lucide-react'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { getConfig, getStatus } from './api.ts'
import { AppShell, type NavigationProps, type Page } from './components/AppShell.tsx'
import { Button } from './components/Button.tsx'
import { EmptyState } from './components/EmptyState.tsx'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { Notice } from './components/Notice.tsx'
import { PageHeader } from './components/PageHeader.tsx'
import { startDecision, TABS, type StartDecision, type Tab } from './flow.ts'
import { TAB_LABELS } from './labels.ts'
import { quitDialogText, unfinishedRunText } from './runText.ts'
import { navigate, type Screen } from './screen.ts'
import { ConfirmModal } from './screens/ConfirmModal.tsx'
import { InboxScreen } from './screens/InboxScreen.tsx'
import { LibraryScreen } from './screens/LibraryScreen.tsx'
import { QuitProgress } from './screens/QuitProgress.tsx'
import { RunProgress } from './screens/RunProgress.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UndoPicker } from './screens/UndoPicker.tsx'
import { UnmatchedTab } from './screens/UnmatchedTab.tsx'
import { tabStatusOf, useWorkspace } from './useWorkspace.ts'

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'tabs' })
  const [activeTab, setActiveTab] = useState<Tab>('inbox')
  const [bannerMessage, setBannerMessage] = useState<string | null>(null)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const [quitDialog, setQuitDialog] = useState<ReturnType<typeof quitDialogText>>(null)
  const showError = useCallback((error: unknown) => setBannerMessage(errorMessage(error)), [])
  const open = useCallback((next: Screen) => setScreen((current) => navigate(current, next)), [])
  const openPlace = useCallback((place: NonNullable<StartDecision['open']>) => {
    if (place === 'undo') {
      open({ kind: 'undo' })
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
      ([{ unfinishedRun, errorsLogPath, activeRun, quitting }, { exists }]) => {
        if (cancelled) return
        if (unfinishedRun !== null) setStartupNotice(unfinishedRunText(unfinishedRun, errorsLogPath))
        if (quitting) requestQuit()
        else if (exists) start(activeRun)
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
      const dialog = quitDialogText((await getStatus()).activeRun)
      if (dialog === null) requestQuit()
      else setQuitDialog(dialog)
    } catch (error) {
      quitFailed(error)
    }
  }

  function quitFailed(error: unknown) {
    workspace.setQuitting(false)
    setScreen({ kind: 'tabs' })
    void workspace.requestFailed(error)
  }

  function openUndo() {
    open({ kind: 'undo' })
    if (workspace.undoRun === null) workspace.joinActiveUndo()
  }

  function openUndoOf(logPath: string) {
    // an undo result left open would show instead of the preview
    if (!workspace.isRunning) workspace.closeUndo()
    open({ kind: 'undo', logPath })
  }

  function closeUndo() {
    workspace.closeUndo()
    // the undo can end while the user is on another screen
    setScreen((current) => (current.kind === 'undo' ? { kind: 'tabs' } : current))
  }

  const exitToTabs = () => open({ kind: 'tabs' })
  const exitSettings = () => open({ kind: workspace.undoRun === null ? 'tabs' : 'undo' })

  function openPage(page: Page) {
    switch (page) {
      case 'processes':
        openUndo()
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
      case 'undo':
        return {
          current: screen.kind === 'tabs' ? activeTab : screen.kind === 'undo' ? 'processes' : 'settings',
          statuses: {
            inbox: tabStatusOf('inbox', workspace),
            movies: tabStatusOf('movies', workspace),
            shows: tabStatusOf('shows', workspace),
            unmatched: tabStatusOf('unmatched', workspace),
          },
          processCount: workspace.isRunning ? 1 : null,
          locked: screen.kind === 'settings' && screen.firstRun,
          onOpen: openPage,
          onQuit: () => void askToQuit(),
        }
    }
  }

  return (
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
        {workspace.undoRun !== null && (
          <div hidden={screen.kind !== 'undo'}>
            <RunProgress
              run={{ kind: 'undo', start: workspace.undoRun }}
              onFinished={() => workspace.refreshAfter({ kind: 'undo' }, 'finished')}
              onExit={closeUndo}
              onLost={() => workspace.refreshAfter({ kind: 'undo' }, 'lost')}
              onError={(error) => {
                closeUndo()
                workspace.runFailed({ kind: 'undo' }, error)
              }}
            />
          </div>
        )}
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
  )

  function renderTab(tab: Tab) {
    switch (tab) {
      case 'inbox':
        return (
          <InboxScreen
            state={workspace.inbox}
            selected={workspace.inboxSelected}
            onSelectedChange={workspace.selectInbox}
            run={workspace.applyRuns.inbox}
            onPlan={workspace.planInbox}
            onApply={(excludedKeys) => workspace.startApply('inbox', excludedKeys)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'inboxApply' }, 'finished')}
            onRunClosed={() => workspace.closeApply('inbox')}
            onRunLost={() => workspace.refreshAfter({ kind: 'inboxApply' }, 'lost')}
            onRunFailed={(error) => {
              workspace.closeApply('inbox')
              workspace.runFailed({ kind: 'inboxApply' }, error)
            }}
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
            isRunning={workspace.isRunning}
            onSelectedChange={workspace.selectLibrary}
            run={workspace.applyRuns[tab]}
            lastOutputs={workspace.lastOutputs}
            onPlan={(request) => workspace.planLibrary(tab, request)}
            onCancelPlan={() => void workspace.cancelLibraryPlan()}
            onRetryPlan={workspace.retryLibraryPlan}
            onRescan={workspace.rescan[tab]}
            onApply={(excludedKeys) => workspace.startApply(tab, excludedKeys)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'libraryApply', tab }, 'finished')}
            onRunClosed={() => workspace.closeApply(tab)}
            onRunLost={() => workspace.refreshAfter({ kind: 'libraryApply', tab }, 'lost')}
            onRunFailed={(error) => {
              workspace.closeApply(tab)
              workspace.runFailed({ kind: 'libraryApply', tab }, error)
            }}
            onError={showError}
            onUndo={openUndoOf}
          />
        )
      case 'unmatched':
        return <UnmatchedTab scan={workspace.unmatched} onRescan={workspace.rescan.unmatched} />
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
            onSaved={() => {
              exitSettings()
              workspace.start(null)
            }}
            onBack={exitSettings}
            onError={showError}
          />
        )
      case 'undo': {
        if (workspace.undoRun !== null) return null
        const picker = (
          <UndoPicker onStart={workspace.startUndo} onExit={exitToTabs} onError={showError} initialLogPath={screen.logPath} />
        )
        if (!workspace.isRunning) return picker
        return (
          <ProcessesDuringRun onShow={openPage} onError={showError}>
            {picker}
          </ProcessesDuringRun>
        )
      }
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

/** Procesy while an apply run is on, when no undo can start; `children` show if the server runs no apply. */
function ProcessesDuringRun({ children, onShow, onError }: { children: ReactNode; onShow: (tab: Tab) => void; onError: (error: unknown) => void }) {
  // the page of the running apply; undefined until the server says
  const [runTab, setRunTab] = useState<Tab | null>()

  useEffect(() => {
    let cancelled = false
    getStatus().then(
      ({ activeRun }) => {
        if (cancelled) return
        const open = activeRun?.kind === 'applying' ? startDecision(activeRun).open : null
        setRunTab(open === 'undo' ? null : open)
      },
      (error: unknown) => {
        if (!cancelled) onError(error)
      },
    )
    return () => {
      cancelled = true
    }
  }, [])

  if (runTab === null) return children
  return (
    <>
      <PageHeader title="Procesy" />
      {runTab !== undefined && (
        <EmptyState
          icon={Activity}
          title={runTab === 'inbox' ? 'Práve beží usporiadanie videí' : 'Práve beží dopĺňanie metadát'}
          action={<Button onClick={() => onShow(runTab)}>Ukázať beh</Button>}
        />
      )}
    </>
  )
}
