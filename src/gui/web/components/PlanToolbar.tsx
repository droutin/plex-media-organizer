import { Check, Search, X } from 'lucide-react'
import { useRef } from 'react'
import { useSlashFocus } from '../useSlashFocus.ts'

export interface PlanToolbarProps<Filter extends string> {
  query: string
  onQueryChange: (query: string) => void
  filters: ReadonlyArray<{ id: Filter; label: string; count: number }>
  filter: Filter
  onFilterChange: (filter: Filter) => void
  /** How many videos the search and filter left, shown at the right. */
  resultText?: string
}

/** The search field and filters over a table; `/` moves to the field. */
export function PlanToolbar<Filter extends string>(props: PlanToolbarProps<Filter>) {
  const { query, onQueryChange, filters, filter, onFilterChange, resultText } = props
  const field = useRef<HTMLInputElement>(null)

  useSlashFocus(field)

  return (
    <div className="plan-toolbar">
      <div className="plan-search">
        <Search size={16} />
        <input
          ref={field}
          type="text"
          value={query}
          placeholder="Hľadať názov alebo súbor"
          aria-label="Hľadať názov alebo súbor"
          aria-keyshortcuts="/"
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || query === '') return
            event.preventDefault()
            event.stopPropagation()
            onQueryChange('')
          }}
        />
        {query === '' ? (
          <kbd aria-hidden="true">/</kbd>
        ) : (
          <button
            type="button"
            aria-label="Vymazať hľadanie"
            title="Vymazať hľadanie"
            onClick={() => {
              onQueryChange('')
              field.current?.focus()
            }}
          >
            <X size={16} />
          </button>
        )}
      </div>
      <div className="plan-filters" role="group" aria-label="Filter">
        {filters.map(({ id, label, count }) => (
          <button key={id} type="button" className="plan-chip" aria-pressed={id === filter} onClick={() => onFilterChange(id)}>
            {id === filter && <Check size={16} />}
            {label} {count}
          </button>
        ))}
      </div>
      <span className="plan-result" role="status">
        {resultText}
      </span>
    </div>
  )
}
