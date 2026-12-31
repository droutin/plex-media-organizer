import type { KeyboardEvent } from 'react'

export interface TabsProps<Id extends string> {
  /** Accessible name of the list. */
  label: string
  /** Prefix of the element ids: a panel is `${idBase}-panel-${id}` and is labelled by `${idBase}-tab-${id}`. */
  idBase: string
  tabs: ReadonlyArray<{ id: Id; label: string }>
  active: Id
  onChange: (id: Id) => void
}

/** A tablist with one tab stop; arrows, Home and End move and select. The caller renders the panels. */
export function Tabs<Id extends string>({ label, idBase, tabs, active, onChange }: TabsProps<Id>) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = tabs.findIndex((tab) => tab.id === active)
    const targets: Record<string, number> = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: tabs.length - 1 }
    const target = targets[event.key]
    if (target === undefined) return
    const index = (target + tabs.length) % tabs.length
    const next = tabs[index]
    if (next === undefined) return
    event.preventDefault()
    onChange(next.id)
    event.currentTarget.querySelectorAll('button')[index]?.focus()
  }

  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          className="tab"
          id={`${idBase}-tab-${tab.id}`}
          aria-controls={`${idBase}-panel-${tab.id}`}
          aria-selected={tab.id === active}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  )
}
