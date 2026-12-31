import { Activity, CircleAlert, CircleQuestionMark, Film, Inbox, LibraryBig, LoaderCircle, Power, Settings, Tv, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Tab, TabStatus } from '../flow.ts'
import { TAB_LABELS } from '../labels.ts'

export type Page = Tab | 'processes' | 'settings'

const TAB_ICONS: Record<Tab, LucideIcon> = { inbox: Inbox, movies: Film, shows: Tv, unmatched: CircleQuestionMark }
const TABS: readonly Tab[] = ['inbox', 'movies', 'shows', 'unmatched']

export interface NavigationProps {
  current: Page
  statuses: Record<Tab, TabStatus>
  /** The number shown at Procesy, or null for none. */
  processCount: number | null
  /** Set until the first settings are saved; only Ukončiť stays usable. */
  locked: boolean
  onOpen: (page: Page) => void
  onQuit: () => void
}

export interface AppShellProps {
  /** Null once the program is ending. */
  navigation: NavigationProps | null
  children: ReactNode
}

export function AppShell({ navigation, children }: AppShellProps) {
  return (
    <div className="shell">
      {navigation !== null && <Navigation {...navigation} />}
      <main className="shell-main">{children}</main>
    </div>
  )
}

function Navigation({ current, statuses, processCount, locked, onOpen, onQuit }: NavigationProps) {
  const item = (page: Page, label: string, icon: LucideIcon, status: TabStatus) => (
    <NavItem label={label} icon={icon} status={status} current={page === current} disabled={locked} onClick={() => onOpen(page)} />
  )
  return (
    <nav className="nav" aria-label="Hlavná navigácia">
      <div className="nav-brand">
        <LibraryBig size={20} />
        <span>Plexmo</span>
      </div>
      <ul>
        {TABS.map((tab) => (
          <li key={tab}>{item(tab, TAB_LABELS[tab], TAB_ICONS[tab], statuses[tab])}</li>
        ))}
      </ul>
      <ul className="nav-bottom">
        <li>{item('processes', 'Procesy', Activity, processCount === null ? { kind: 'none' } : { kind: 'ready', count: processCount })}</li>
        <li>{item('settings', 'Nastavenia', Settings, { kind: 'none' })}</li>
        <li>
          <NavItem label="Ukončiť" icon={Power} status={{ kind: 'none' }} current={false} disabled={false} onClick={onQuit} />
        </li>
      </ul>
    </nav>
  )
}

function NavItem({
  label,
  icon: Icon,
  status,
  current,
  disabled,
  onClick,
}: {
  label: string
  icon: LucideIcon
  status: TabStatus
  current: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="nav-item"
      aria-current={current ? 'page' : undefined}
      title={status.kind === 'error' ? `${label}: ${status.reason}` : label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon size={20} />
      <span className="nav-label">{label}</span>
      <NavState status={status} />
    </button>
  )
}

function NavState({ status }: { status: TabStatus }) {
  switch (status.kind) {
    case 'none':
      return null
    case 'busy':
      return (
        <span className="nav-state">
          <LoaderCircle size={16} className="spin" />
          <span className="visually-hidden">pracuje</span>
        </span>
      )
    case 'ready':
      return <span className="nav-state">{status.count}</span>
    case 'error':
      return (
        <span className="nav-state nav-error">
          <CircleAlert size={16} />
          <span className="visually-hidden">chyba: {status.reason}</span>
        </span>
      )
  }
}
