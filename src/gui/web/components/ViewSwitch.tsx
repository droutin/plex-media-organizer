import { LayoutGrid, Rows3, type LucideIcon } from 'lucide-react'

export type LibraryViewMode = 'table' | 'grid'

const VIEWS: ReadonlyArray<{ id: LibraryViewMode; label: string; icon: LucideIcon }> = [
  { id: 'table', label: 'Tabuľka', icon: Rows3 },
  { id: 'grid', label: 'Mriežka', icon: LayoutGrid },
]

export function ViewSwitch({ view, onViewChange }: { view: LibraryViewMode; onViewChange: (view: LibraryViewMode) => void }) {
  return (
    <div className="view-switch" role="group" aria-label="Zobrazenie">
      {VIEWS.map(({ id, label, icon: Icon }) => (
        <button key={id} type="button" aria-label={label} title={label} aria-pressed={id === view} onClick={() => onViewChange(id)}>
          <Icon size={16} />
        </button>
      ))}
    </div>
  )
}
