import { useEffect, useState } from 'react'
import { errorMessage } from '../../core/errors.ts'
import type { RunMode } from '../../core/types.ts'
import type { PlanItem } from '../../core/planItems.ts'
import { getConfig, getStatus, quit, startPlan, streamError } from './api.ts'
import { ErrorBanner } from './components/ErrorBanner.tsx'
import { MainMenu, type MainMenuChoice } from './screens/MainMenu.tsx'
import { PlanReview } from './screens/PlanReview.tsx'
import { RunProgress } from './screens/RunProgress.tsx'
import { SettingsForm } from './screens/SettingsForm.tsx'
import { UndoPicker } from './screens/UndoPicker.tsx'
import { MODE_LABELS } from './labels.ts'
import { planningProgress, unfinishedRunText } from './runText.ts'

type Screen =
  | { kind: 'menu' }
  | { kind: 'settings'; then?: RunMode }
  | { kind: 'planning'; mode: RunMode }
  | { kind: 'review'; mode: RunMode; items: PlanItem[] }
  | { kind: 'applying'; mode: RunMode; excludedSources: string[] }
  | { kind: 'undo' }
  | { kind: 'quitting' }
  | { kind: 'closed' }

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'menu' })
  const [bannerMessage, setBannerMessage] = useState<string | null>(null)
  const [checkingConfig, setCheckingConfig] = useState(false)
  const [startupNotice, setStartupNotice] = useState<string | null>(null)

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
    return () => {
      cancelled = true
    }
  }, [])

  function showError(error: unknown) {
    setBannerMessage(errorMessage(error))
  }

  function backToMenuWithError(error: unknown) {
    showError(error)
    setScreen({ kind: 'menu' })
  }

  async function select(choice: MainMenuChoice) {
    switch (choice) {
      case 'Preview':
      case 'Apply':
      case 'Tag':
        setCheckingConfig(true)
        try {
          const { exists } = await getConfig()
          setScreen(exists ? { kind: 'planning', mode: choice } : { kind: 'settings', then: choice })
        } catch (error) {
          showError(error)
        } finally {
          setCheckingConfig(false)
        }
        return
      case 'undo':
        setScreen({ kind: 'undo' })
        return
      case 'config':
        setScreen({ kind: 'settings' })
        return
    }
  }

  async function requestQuit() {
    setScreen({ kind: 'quitting' })
    try {
      await quit()
      setScreen({ kind: 'closed' })
    } catch (error) {
      backToMenuWithError(error)
    }
  }

  const exitToMenu = () => setScreen({ kind: 'menu' })
  const canQuit = screen.kind !== 'quitting' && screen.kind !== 'closed'

  return (
    <div className="app">
      <header className="app-header">
        <h1>Plex Media Organizer</h1>
        {canQuit && (
          <button type="button" onClick={() => void requestQuit()}>
            Ukončiť
          </button>
        )}
      </header>
      {bannerMessage !== null && <ErrorBanner message={bannerMessage} onDismiss={() => setBannerMessage(null)} />}
      <main>{renderScreen()}</main>
    </div>
  )

  function renderScreen() {
    switch (screen.kind) {
      case 'menu':
        return (
          <MainMenu
            disabled={checkingConfig}
            notice={startupNotice}
            onDismissNotice={() => setStartupNotice(null)}
            onSelect={(choice) => void select(choice)}
          />
        )
      case 'settings': {
        const next = screen.then
        return (
          <SettingsForm
            firstRun={next !== undefined}
            onSaved={() => setScreen(next === undefined ? { kind: 'menu' } : { kind: 'planning', mode: next })}
            onBack={exitToMenu}
            onError={showError}
          />
        )
      }
      case 'planning':
        return (
          <Planning
            mode={screen.mode}
            onPlan={(items) => setScreen({ kind: 'review', mode: screen.mode, items })}
            onError={backToMenuWithError}
          />
        )
      case 'review':
        return (
          <PlanReview
            mode={screen.mode}
            items={screen.items}
            onApply={(excludedSources) => setScreen({ kind: 'applying', mode: screen.mode, excludedSources })}
            onExit={exitToMenu}
            onOpenSettings={() => setScreen({ kind: 'settings' })}
            onError={showError}
          />
        )
      case 'applying':
        return (
          <RunProgress
            run={{ kind: 'apply', mode: screen.mode, excludedSources: screen.excludedSources }}
            onExit={exitToMenu}
            onError={backToMenuWithError}
          />
        )
      case 'undo':
        return <UndoPicker onExit={exitToMenu} onError={backToMenuWithError} />
      case 'quitting':
        return <p className="muted">Ukončujem program…</p>
      case 'closed':
        return <p className="notice">Program je ukončený. Okno môžeš zavrieť.</p>
    }
  }
}

function Planning({
  mode,
  onPlan,
  onError,
}: {
  mode: RunMode
  onPlan: (items: PlanItem[]) => void
  onError: (error: unknown) => void
}) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)

  useEffect(() => {
    let cancelled = false
    startPlan(mode, (event) => {
      if (cancelled) return
      switch (event.type) {
        case 'progress':
          setProgress({ done: event.done, total: event.total })
          break
        case 'plan':
          onPlan(event.items)
          break
        case 'error':
          throw streamError(event)
      }
    }).catch((error: unknown) => {
      if (!cancelled) onError(error)
    })
    return () => {
      cancelled = true
    }
  }, [])

  const { label, value, max } = planningProgress(progress)
  return (
    <section className="card">
      <h2>{MODE_LABELS[mode]}: príprava plánu</h2>
      {value === null || max === null ? (
        <progress aria-label={label} />
      ) : (
        <progress value={value} max={Math.max(max, 1)} aria-label={label} />
      )}
      <p role="status" className="muted">
        {label}
      </p>
    </section>
  )
}
