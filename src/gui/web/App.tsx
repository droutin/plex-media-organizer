import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { getConfig, getStatus } from './api.ts'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { tabStatusText, type StartDecision, type Tab } from './flow.ts'
import { TAB_LABELS } from './labels.ts'
import { quitDialogText, unfinishedRunText } from './runText.ts'
import { navigate, type Screen } from './screen.ts'
import { ConfirmModal } from './screens/ConfirmModal.tsx'
import { InboxTab } from './screens/InboxTab.tsx'
import { LibraryTab } from './screens/LibraryTab.tsx'
import { QuitProgress } from './screens/QuitProgress.tsx'
import { RunProgress } from './screens/RunProgress.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UndoPicker } from './screens/UndoPicker.tsx'
import { UnmatchedTab } from './screens/UnmatchedTab.tsx'
import { tabStatusOf, useWorkspace } from './useWorkspace.ts'

const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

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

  function closeUndo() {
    workspace.closeUndo()
    // the undo can end while the user is on another screen
    setScreen((current) => (current.kind === 'undo' ? { kind: 'tabs' } : current))
  }

  const exitToTabs = () => open({ kind: 'tabs' })
  const exitSettings = () => open({ kind: workspace.undoRun === null ? 'tabs' : 'undo' })
  const canQuit = screen.kind !== 'quitting' && screen.kind !== 'closed'

  return (
    <div className="app">
      <header className="app-header">
        <h1>Plex Media Organizer</h1>
        {canQuit && (
          <div className="header-actions">
            <button type="button" onClick={openUndo}>
              Vrátiť beh
            </button>
            <button type="button" onClick={() => open({ kind: 'settings', firstRun: false })}>
              Nastavenia
            </button>
            <button type="button" onClick={() => void askToQuit()}>
              Ukončiť
            </button>
          </div>
        )}
      </header>
      {bannerMessage !== null && <ErrorBanner message={bannerMessage} onDismiss={() => setBannerMessage(null)} />}
      {startupNotice !== null && (
        <div className="notice notice-row" role="status">
          <span>{startupNotice}</span>
          <button type="button" onClick={() => setStartupNotice(null)}>
            Zavrieť
          </button>
        </div>
      )}
      <main>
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
        <div hidden={screen.kind !== 'tabs'}>
          <div className="tab-bar" role="tablist" aria-label="Zdroje">
            {TABS.map((tab) => {
              const status = tabStatusOf(tab, workspace)
              const reason = status.kind === 'error' ? status.reason : undefined
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  id={`tab-${tab}`}
                  aria-selected={tab === activeTab}
                  aria-controls={`panel-${tab}`}
                  className={`tab${status.kind === 'error' ? ' tab-error' : ''}`}
                  title={reason}
                  onClick={() => setActiveTab(tab)}
                >
                  {TAB_LABELS[tab]} <span className="count">{tabStatusText(status)}</span>
                  {reason !== undefined && <span className="visually-hidden">: {reason}</span>}
                </button>
              )
            })}
          </div>
          {TABS.map((tab) => (
            <div key={tab} role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} hidden={tab !== activeTab}>
              {renderTab(tab)}
            </div>
          ))}
        </div>
      </main>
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
    </div>
  )

  function renderTab(tab: Tab) {
    switch (tab) {
      case 'inbox':
        return (
          <InboxTab
            state={workspace.inbox}
            selected={workspace.inboxSelected}
            onSelectedChange={workspace.selectInbox}
            run={workspace.applyRuns.inbox}
            onPlan={workspace.planInbox}
            onApply={(excludedSources) => workspace.startApply('inbox', excludedSources)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'inboxApply' }, 'finished')}
            onRunClosed={() => workspace.closeApply('inbox')}
            onRunLost={() => workspace.refreshAfter({ kind: 'inboxApply' }, 'lost')}
            onRunFailed={(error) => {
              workspace.closeApply('inbox')
              workspace.runFailed({ kind: 'inboxApply' }, error)
            }}
            onError={showError}
          />
        )
      case 'movies':
      case 'shows':
        return (
          <LibraryTab
            tab={tab}
            scan={workspace[tab]}
            libraryPlan={workspace.libraryPlan}
            onSelectedChange={workspace.selectLibrary}
            run={workspace.applyRuns[tab]}
            lastOutputs={workspace.lastOutputs}
            onPlan={(request) => workspace.planLibrary(tab, request)}
            onCancelPlan={() => void workspace.cancelLibraryPlan()}
            onRetryPlan={workspace.retryLibraryPlan}
            onRescan={workspace.rescan[tab]}
            onApply={(excludedSources) => workspace.startApply(tab, excludedSources)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'libraryApply', tab }, 'finished')}
            onRunClosed={() => workspace.closeApply(tab)}
            onRunLost={() => workspace.refreshAfter({ kind: 'libraryApply', tab }, 'lost')}
            onRunFailed={(error) => {
              workspace.closeApply(tab)
              workspace.runFailed({ kind: 'libraryApply', tab }, error)
            }}
            onError={showError}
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
      case 'undo':
        if (workspace.undoRun !== null) return null
        return <UndoPicker onStart={workspace.startUndo} onExit={exitToTabs} onError={showError} />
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
            <p className="notice">Program je ukončený. Okno môžeš zavrieť.</p>
            {screen.runError !== null && (
              <p role="alert" className="error-text">
                Posledná operácia zlyhala: {screen.runError}
              </p>
            )}
          </>
        )
    }
  }
}
