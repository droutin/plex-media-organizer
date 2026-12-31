import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { getConfig, getStatus } from './api.ts'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { tabStatusText, type StartDecision, type Tab } from './flow.ts'
import { TAB_LABELS } from './labels.ts'
import { unfinishedRunText } from './runText.ts'
import { InboxTab } from './screens/InboxTab.tsx'
import { LibraryTab } from './screens/LibraryTab.tsx'
import { QuitProgress } from './screens/QuitProgress.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UndoPicker } from './screens/UndoPicker.tsx'
import { UnmatchedTab } from './screens/UnmatchedTab.tsx'
import { tabStatusOf, useWorkspace } from './useWorkspace.ts'

type Screen =
  | { kind: 'tabs' }
  | { kind: 'settings'; firstRun: boolean }
  | { kind: 'undo'; isJoining: boolean }
  | { kind: 'quitting' }
  | { kind: 'closed'; runError: string | null }

const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'tabs' })
  const [activeTab, setActiveTab] = useState<Tab>('inbox')
  const [bannerMessage, setBannerMessage] = useState<string | null>(null)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const showError = useCallback((error: unknown) => setBannerMessage(errorMessage(error)), [])
  const openPlace = useCallback((place: NonNullable<StartDecision['open']>) => {
    if (place === 'undo') {
      setScreen({ kind: 'undo', isJoining: true })
      return
    }
    setActiveTab(place)
    setScreen({ kind: 'tabs' })
  }, [])
  const workspace = useWorkspace(showError, openPlace)
  const { start } = workspace

  useEffect(() => {
    let cancelled = false
    Promise.all([getStatus(), getConfig()]).then(
      ([{ unfinishedRun, errorsLogPath, activeRun }, { exists }]) => {
        if (cancelled) return
        if (unfinishedRun !== null) setStartupNotice(unfinishedRunText(unfinishedRun, errorsLogPath))
        if (exists) start(activeRun)
        else setScreen({ kind: 'settings', firstRun: true })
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

  function quitFailed(error: unknown) {
    workspace.setQuitting(false)
    exitToTabs()
    void workspace.runFailed(error)
  }

  const exitToTabs = () => setScreen({ kind: 'tabs' })
  const canQuit = screen.kind !== 'quitting' && screen.kind !== 'closed'

  return (
    <div className="app">
      <header className="app-header">
        <h1>Plex Media Organizer</h1>
        {canQuit && (
          <div className="header-actions">
            <button type="button" onClick={() => setScreen({ kind: 'undo', isJoining: false })}>
              Vrátiť beh
            </button>
            <button type="button" onClick={() => setScreen({ kind: 'settings', firstRun: false })}>
              Nastavenia
            </button>
            <button type="button" onClick={requestQuit}>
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
    </div>
  )

  function renderTab(tab: Tab) {
    switch (tab) {
      case 'inbox':
        return (
          <InboxTab
            state={workspace.inbox}
            run={workspace.applyRuns.inbox}
            onPlan={workspace.planInbox}
            onApply={(excludedSources) => workspace.startApply('inbox', excludedSources)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'inboxApply' })}
            onRunClosed={() => workspace.closeApply('inbox')}
            onRunFailed={(error) => {
              workspace.closeApply('inbox')
              void workspace.runFailed(error)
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
            run={workspace.applyRuns[tab]}
            lastOutputs={workspace.lastOutputs}
            onPlan={(request) => workspace.planLibrary(tab, request)}
            onCancelPlan={() => void workspace.cancelLibraryPlan()}
            onRetryPlan={workspace.retryLibraryPlan}
            onRescan={workspace.rescan[tab]}
            onApply={(excludedSources) => workspace.startApply(tab, excludedSources)}
            onRunFinished={() => workspace.refreshAfter({ kind: 'libraryApply', tab })}
            onRunClosed={() => workspace.closeApply(tab)}
            onRunFailed={(error) => {
              workspace.closeApply(tab)
              void workspace.runFailed(error)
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
              exitToTabs()
              workspace.start(null)
            }}
            onBack={exitToTabs}
            onError={showError}
          />
        )
      case 'undo':
        return (
          <UndoPicker
            key={screen.isJoining ? 'join' : 'pick'}
            isJoining={screen.isJoining}
            onFinished={() => workspace.refreshAfter({ kind: 'undo' })}
            onExit={exitToTabs}
            onRunFailed={(error) => {
              exitToTabs()
              void workspace.runFailed(error)
            }}
            onError={showError}
          />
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
