import { ChevronDown, ChevronRight, Film } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { LibraryTableRow } from '../libraryView.ts'
import { nodeState, toggleNode } from '../tree.ts'
import { isOpenAt, useGridKeys } from '../useGridKeys.ts'
import { Button } from './Button.tsx'
import { Checkbox } from './Checkbox.tsx'
import { treeNode } from './PlanTable.tsx'
import { PosterThumb } from './PosterThumb.tsx'
import { StatusBadge } from './StatusBadge.tsx'

/** What the table and the grid of a library share. */
export interface LibraryRowsProps {
  rows: readonly LibraryTableRow[]
  /** Paths of the selected videos. */
  selected: ReadonlySet<string>
  onSelectedChange: (next: Set<string>) => void
  /** A run is on: the boxes show the selection and cannot change it. */
  selectionLocked: boolean
  /** Id of the row the side panel shows. */
  activeId: string | null
  onOpen: (id: string) => void
  label: string
  /** Clears the search and the filter, offered when no row is left. */
  onReset: () => void
  /** Loads a poster; a new function loads them all again. */
  loadImage: (path: string) => Promise<string>
}

export interface LibraryTableProps extends LibraryRowsProps {
  onToggleExpanded: (id: string) => void
}

export interface LibraryRowHandlers {
  focus: (id: string) => void
  open: (id: string) => void
  toggleExpanded: (id: string) => void
  toggleSelected: (id: string) => void
  key: (id: string, event: KeyboardEvent<HTMLElement>) => void
}

export function LibraryTable(props: LibraryTableProps) {
  const { rows, selected, onSelectedChange, selectionLocked, activeId, label, onReset, loadImage } = props
  const { keys, handlers } = useLibraryRows(props, rows, 1)
  // the title rows hold every shown video, those of closed rows too
  const shown = treeNode('', label, rows.filter((row) => row.depth === 0).flatMap((row) => row.leafKeys))
  // rows without an arrow keep its place only in a table that has nested rows or arrows
  const hasArrows = rows.some((row) => row.isExpandable || row.depth > 0)

  return (
    <div ref={keys.ref} className="plan-grid library-table" role="treegrid" aria-label={label} onBlur={keys.onBlur}>
      <div className="plan-row plan-head" role="row">
        <span role="columnheader">
          <Checkbox
            state={nodeState(shown, selected)}
            label="Vybrať všetko"
            disabled={selectionLocked || rows.length === 0}
            onToggle={() => onSelectedChange(toggleNode(shown, selected))}
          />
        </span>
        <span role="columnheader">Názov</span>
        <span role="columnheader">Videá</span>
        <span role="columnheader">NFO</span>
        <span role="columnheader">Obrázky</span>
      </div>
      {rows.map((row, index) => (
        <Row
          key={row.id}
          row={row}
          isOpen={isOpenAt(rows, index)}
          hasArrows={hasArrows}
          check={nodeState(treeNode(row.id, row.label, row.leafKeys), selected)}
          isLocked={selectionLocked}
          isActive={row.id === activeId}
          isTabbable={row.id === keys.tabbableId}
          handlers={handlers}
          loadImage={loadImage}
        />
      ))}
      {rows.length === 0 && <LibraryNothing onReset={onReset} />}
    </div>
  )
}

/** Opening, ticking and keyboard of the library rows drawn in `columns` columns. */
export function useLibraryRows(
  props: LibraryRowsProps & Partial<Pick<LibraryTableProps, 'onToggleExpanded'>>,
  items: readonly LibraryTableRow[],
  columns: number,
) {
  const latest = useRef(props)
  const rowOf = (id: string) => latest.current.rows.find((row) => row.id === id)!
  const toggleSelected = (id: string) => {
    const row = rowOf(id)
    latest.current.onSelectedChange(toggleNode(treeNode(row.id, row.label, row.leafKeys), latest.current.selected))
  }
  const toggleExpanded = (id: string) => latest.current.onToggleExpanded?.(id)
  const open = (id: string) => {
    const row = rowOf(id)
    if (row.opensPanel) latest.current.onOpen(id)
    else if (row.isExpandable) toggleExpanded(id)
  }
  const keys = useGridKeys({
    items,
    columns,
    onToggleExpanded: toggleExpanded,
    onToggleSelected: (id) => {
      if (!latest.current.selectionLocked) toggleSelected(id)
    },
    onOpen: open,
  })

  // one object for the life of the view, so a row redraws only when what it shows changes
  const [handlers] = useState<LibraryRowHandlers>(() => ({
    focus: keys.onFocus,
    key: keys.onKeyDown,
    open,
    toggleExpanded,
    toggleSelected,
  }))

  useLayoutEffect(() => {
    latest.current = props
  })

  return { keys, handlers }
}

export function LibraryNothing({ onReset }: { onReset: () => void }) {
  return (
    <div role="row" className="plan-nothing">
      <span role="gridcell" className="muted">
        Nič sa nenašlo.
      </span>
      <span role="gridcell">
        <Button onClick={onReset}>Zrušiť hľadanie a filter</Button>
      </span>
    </div>
  )
}

/** For `memo`: the rows are made anew on every search, so props are compared by value, function props by identity. */
export function isSameByValue(previous: object, next: object): boolean {
  const after = new Map(Object.entries(next))
  return Object.entries(previous).every(([name, value]) =>
    typeof value === 'function' ? value === after.get(name) : JSON.stringify(value) === JSON.stringify(after.get(name)),
  )
}

interface RowProps {
  row: LibraryTableRow
  isOpen: boolean
  hasArrows: boolean
  check: ReturnType<typeof nodeState>
  isLocked: boolean
  isActive: boolean
  isTabbable: boolean
  handlers: LibraryRowHandlers
  loadImage: (path: string) => Promise<string>
}

const Row = memo(function Row({ row, isOpen, hasArrows, check, isLocked, isActive, isTabbable, handlers, loadImage }: RowProps) {
  const isTitle = row.depth === 0
  const look = isTitle ? ' plan-row-title' : row.kind === 'season' ? ' plan-row-season' : ''
  return (
    <div
      className={`plan-row library-row${look}${row.opensPanel || row.isExpandable ? ' plan-row-clickable' : ''}`}
      role="row"
      data-row
      tabIndex={isTabbable ? 0 : -1}
      aria-level={row.depth + 1}
      aria-expanded={row.isExpandable ? isOpen : undefined}
      aria-current={isActive || undefined}
      onFocus={() => handlers.focus(row.id)}
      onKeyDown={(event) => handlers.key(row.id, event)}
      onClick={() => handlers.open(row.id)}
    >
      <span role="gridcell">
        <Checkbox
          state={check}
          label={`Vybrať ${row.label}`}
          disabled={isLocked}
          tabIndex={-1}
          onToggle={() => handlers.toggleSelected(row.id)}
        />
      </span>
      <span role="gridcell" className="plan-name">
        {row.isExpandable ? (
          <button
            type="button"
            className="plan-chevron"
            tabIndex={-1}
            aria-label={`${isOpen ? 'Zbaliť' : 'Rozbaliť'} ${row.label}`}
            onClick={(event) => {
              event.stopPropagation()
              handlers.toggleExpanded(row.id)
            }}
          >
            {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
        ) : (
          hasArrows && <span className="plan-chevron" />
        )}
        {isTitle && (
          <PosterThumb path={row.posterPath} alt="" load={loadImage} className="plan-poster" placeholder={<Film size={16} />} />
        )}
        <span className="plan-label" title={row.label}>
          {row.label}
        </span>
      </span>
      <span role="gridcell" className="library-count">
        {row.videosText}
      </span>
      <span role="gridcell">
        {row.nfo !== null && <StatusBadge status={row.nfo.status} reason={row.nfo.note ?? undefined} />}
      </span>
      <span role="gridcell" className="library-count">
        {row.imagesText}
      </span>
    </div>
  )
}, isSameByValue)
