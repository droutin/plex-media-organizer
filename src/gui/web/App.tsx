import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import { getConfig, getStatus, quit } from './api.ts'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { tabStatusText, type Tab } from './flow.ts'
import { TAB_LABELS } from './labels.ts'
import { unfinishedRunText } from './runText.ts'
import { InboxTab } from './screens/InboxTab.tsx'
import { LibraryTab } from './screens/LibraryTab.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UndoPicker } from './screens/UndoPicker.tsx'
import { UnmatchedTab } from './screens/UnmatchedTab.tsx'
import { tabStatusOf, useWorkspace } from './useWorkspace.ts'

type Screen =
  | { kind: 'tabs' }
  | { kind: 'settings'; firstRun: boolean }
  | { kind: 'undo' }
  | { kind: 'quitting' }
  | { kind: 'closed' }

const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'tabs' })
  const [activeTab, setActiveTab] = useState<Tab>('inbox')
  const [bannerMessage, setBannerMessage] = useState<string | null>(null)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)
  const showError = useCallback((error: unknown) => setBannerMessage(errorMessage(error)), [])
  const workspace = useWorkspace(showError)
  const { start } = workspace

  useEffect(() => {
    let cancelled = false
    getStatus().then(
      ({ unfinishedRun, errorsLogPath }) => {
        if (!cancelled && unfinishedRun !== null) setStartupNotice(unfinishedRunText(unfinishedRun, errorsLogPath))
      },
      (error: unknown) => {
        if (!cancelled) showError(error)
      },
    )
    getConfig().then(
      ({ exists }) => {
        if (cancelled) return
        if (exists) start()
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

  async function requestQuit() {
    setScreen({ kind: 'quitting' })
    try {
      await quit()
      setScreen({ kind: 'closed' })
    } catch (error) {
      showError(error)
      setScreen({ kind: 'tabs' })
    }
  }

  const exitToTabs = () => setScreen({ kind: 'tabs' })
  const canQuit = screen.kind !== 'quitting' && screen.kind !== 'closed'

  return (
    <div className="app">
      <header className="app-header">
        <h1>Plex Media Organizer</h1>
        {canQuit && (
          <div className="header-actions">
            <button type="button" onClick={() => setScreen({ kind: 'undo' })}>
              Vrátiť beh
            </button>
            <button type="button" onClick={() => setScreen({ kind: 'settings', firstRun: false })}>
              Nastavenia
            </button>
            <button type="button" onClick={() => void requestQuit()}>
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
            onPlan={workspace.planInbox}
            onRunFinished={() => workspace.refreshAfter({ kind: 'inboxApply' })}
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
            lastOutputs={workspace.lastOutputs}
            onPlan={(request) => workspace.planLibrary(tab, request)}
            onCancelPlan={() => void workspace.cancelLibraryPlan()}
            onRescan={workspace.rescan[tab]}
            onRunFinished={() => workspace.refreshAfter({ kind: 'libraryApply', tab })}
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
              workspace.start()
              exitToTabs()
            }}
            onBack={exitToTabs}
            onError={showError}
          />
        )
      case 'undo':
        return <UndoPicker onFinished={() => workspace.refreshAfter({ kind: 'undo' })} onExit={exitToTabs} onError={showError} />
      case 'quitting':
        return <p className="muted">Ukončujem program…</p>
      case 'closed':
        return <p className="notice">Program je ukončený. Okno môžeš zavrieť.</p>
    }
  }
}
