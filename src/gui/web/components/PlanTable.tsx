import { Check, ChevronDown, ChevronRight, Film, LoaderCircle, Minus, Plus, Tv, X, type LucideIcon } from 'lucide-react'
import { memo, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { CellState, PlanTableRow } from '../planView.ts'
import { COLUMN_LABELS, PLAN_COLUMNS } from '../runView.ts'
import { nodeState, toggleNode, type TreeNode } from '../tree.ts'
import { Button } from './Button.tsx'
import { Checkbox } from './Checkbox.tsx'
import { StatusBadge } from './StatusBadge.tsx'

export interface PlanTableProps {
  rows: readonly PlanTableRow[]
  onToggleExpanded: (id: string) => void
  /** Keys of the selected leaves. */
  selected: ReadonlySet<string>
  onSelectedChange: (next: Set<string>) => void
  /** A run is on: the boxes show the selection and cannot change it. */
  selectionLocked: boolean
  /** Id of the row the side panel shows. */
  activeId: string | null
  /** A video's row opens its detail; otherwise it does not look clickable. */
  opensDetails: boolean
  onOpen: (row: PlanTableRow) => void
  label: string
  /** Clears the search and the filter, offered when no row is left. */
  onReset: () => void
}

const CELL_LOOKS: Record<CellState, { icon: LucideIcon; text: string }> = {
  none: { icon: Minus, text: 'Nič' },
  planned: { icon: Plus, text: 'Zapíše' },
  running: { icon: LoaderCircle, text: 'Prebieha' },
  done: { icon: Check, text: 'Hotové' },
  failed: { icon: X, text: 'Zlyhalo' },
}

interface RowHandlers {
  focus: (id: string) => void
  open: (id: string) => void
  toggleExpanded: (id: string) => void
  toggleSelected: (id: string) => void
  key: (id: string, event: KeyboardEvent<HTMLDivElement>) => void
}

export function PlanTable(props: PlanTableProps) {
  const { rows, selected, onSelectedChange, selectionLocked, activeId, opensDetails, label, onReset } = props
  const grid = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  const focused = useRef<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const tabbableId = rows.some((row) => row.id === focusedId) ? focusedId : (rows[0]?.id ?? null)
  const canSelect = rows.some((row) => row.isSelectable)
  // the title rows hold every shown leaf, those of closed rows too
  const shown = treeNode('', label, rows.filter((row) => row.depth === 0).flatMap((row) => row.leafKeys))

  // one object for the life of the table, so a row redraws only when what it shows changes
  const [handlers] = useState<RowHandlers>(() => {
    const rowOf = (id: string) => latest.current.rows.find((row) => row.id === id)!
    const toggleSelected = (id: string) => {
      const row = rowOf(id)
      latest.current.onSelectedChange(toggleNode(treeNode(row.id, row.label, row.leafKeys), latest.current.selected))
    }
    const focusAt = (index: number) => grid.current?.querySelectorAll<HTMLElement>('[data-row]')[index]?.focus()
    return {
      focus: (id) => {
        focused.current = id
        setFocusedId(id)
      },
      open: (id) => latest.current.onOpen(rowOf(id)),
      toggleExpanded: (id) => latest.current.onToggleExpanded(id),
      toggleSelected,
      key: (id, event) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return
        // a button or box inside the row answers Space and Enter itself
        if (event.target !== event.currentTarget && (event.key === ' ' || event.key === 'Enter')) return
        const { rows, selectionLocked } = latest.current
        const index = rows.findIndex((row) => row.id === id)
        const row = rows[index]!
        const isOpen = isOpenAt(rows, index)
        switch (event.key) {
          case 'ArrowUp':
            focusAt(Math.max(index - 1, 0))
            break
          case 'ArrowDown':
            focusAt(index + 1)
            break
          case 'Home':
            focusAt(0)
            break
          case 'End':
            focusAt(rows.length - 1)
            break
          case 'ArrowRight':
            if (row.isExpandable && !isOpen) latest.current.onToggleExpanded(id)
            break
          case 'ArrowLeft':
            // a row a search or filter holds open cannot close; then the key goes to the parent
            if (row.isExpandable && isOpen) latest.current.onToggleExpanded(id)
            else focusAt(rows.slice(0, index).findLastIndex((above) => above.depth < row.depth))
            break
          case ' ':
            if (row.isSelectable && !selectionLocked) toggleSelected(id)
            break
          case 'Enter':
            latest.current.onOpen(row)
            break
          default:
            return
        }
        event.preventDefault()
      },
    }
  })

  useLayoutEffect(() => {
    latest.current = props
  })

  // the focused row left the table, and the browser dropped the focus with it
  useLayoutEffect(() => {
    if (focused.current === null || rows.some((row) => row.id === focused.current)) return
    if (document.activeElement !== document.body) return
    grid.current?.querySelector<HTMLElement>('[data-row]')?.focus()
  }, [rows])

  return (
    <div
      ref={grid}
      className="plan-grid"
      role="treegrid"
      aria-label={label}
      onBlur={(event) => {
        const element = event.target
        // a removed row blurs too; only a row that stays means the user left
        if (!event.currentTarget.contains(event.relatedTarget)) {
          queueMicrotask(() => {
            if (element.isConnected) focused.current = null
          })
        }
      }}
    >
      <div className="plan-row plan-head" role="row">
        <span role="columnheader">
          <Checkbox
            state={canSelect || selectionLocked ? nodeState(shown, selected) : 'none'}
            label="Vybrať všetko"
            disabled={selectionLocked || !canSelect}
            onToggle={() => onSelectedChange(toggleNode(shown, selected))}
          />
        </span>
        <span role="columnheader">Názov</span>
        <span role="columnheader">Zdroj</span>
        {PLAN_COLUMNS.map((column) => (
          <span key={column} role="columnheader" className="plan-cell">
            {COLUMN_LABELS[column]}
          </span>
        ))}
        <span role="columnheader" className="plan-state">
          Stav
        </span>
      </div>
      {rows.map((row, index) => (
        <Row
          key={row.id}
          row={row}
          isOpen={isOpenAt(rows, index)}
          // a row the run writes nothing for stays unticked, though its key may be among the selected
          check={
            !row.isSelectable && PLAN_COLUMNS.every((column) => row.cells[column] === 'none')
              ? 'none'
              : nodeState(treeNode(row.id, row.label, row.leafKeys), selected)
          }
          isLocked={selectionLocked}
          isClickable={row.isExpandable || (opensDetails && !row.isShow && row.kind !== 'season')}
          isActive={row.id === activeId}
          isTabbable={row.id === tabbableId}
          handlers={handlers}
        />
      ))}
      {rows.length === 0 && (
        <div role="row" className="plan-nothing">
          <span role="gridcell" className="muted">
            Nič sa nenašlo.
          </span>
          <span role="gridcell">
            <Button onClick={onReset}>Zrušiť hľadanie a filter</Button>
          </span>
        </div>
      )}
    </div>
  )
}

export function Poster({ url, isShow }: { url: string | null; isShow: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const Placeholder = isShow ? Tv : Film
  return (
    <span className="plan-poster">
      {url === null || url === failedUrl ? (
        <Placeholder size={16} />
      ) : (
        <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailedUrl(url)} />
      )}
    </span>
  )
}

interface RowProps {
  row: PlanTableRow
  isOpen: boolean
  check: ReturnType<typeof nodeState>
  isLocked: boolean
  isClickable: boolean
  isActive: boolean
  isTabbable: boolean
  handlers: RowHandlers
}

const Row = memo(function Row({ row, isOpen, check, isLocked, isClickable, isActive, isTabbable, handlers }: RowProps) {
  const chevron = row.isExpandable && (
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
  )
  return (
    <div
      className={`plan-row plan-row-${row.kind}${isClickable ? ' plan-row-clickable' : ''}`}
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
          disabled={isLocked || !row.isSelectable}
          tabIndex={-1}
          onToggle={() => handlers.toggleSelected(row.id)}
        />
      </span>
      <span role="gridcell" className="plan-name">
        {row.kind === 'title' && <Poster url={row.posterUrl} isShow={row.isShow} />}
        {row.kind === 'season' && chevron}
        <span className="plan-label" title={row.label}>
          {row.label}
        </span>
        {row.kind === 'title' && chevron}
      </span>
      <span role="gridcell" className="plan-source" title={row.source}>
        {row.source}
      </span>
      {PLAN_COLUMNS.map((column) => {
        const state = row.cells[column]
        const { icon: Icon, text } = CELL_LOOKS[state]
        return (
          <span key={column} role="gridcell" className={`plan-cell plan-cell-${state}`}>
            <Icon size={16} className={state === 'running' ? 'spin' : undefined} />
            <span className="visually-hidden">{text}</span>
          </span>
        )
      })}
      <span role="gridcell" className="plan-state">
        {row.state !== null && <StatusBadge status={row.state} reason={row.reason} />}
      </span>
    </div>
  )
}, isSameRow)

// the rows are made anew for every event of a run, so they are compared by value
function isSameRow(previous: RowProps, next: RowProps): boolean {
  return (
    previous.isOpen === next.isOpen &&
    previous.check === next.check &&
    previous.isLocked === next.isLocked &&
    previous.isClickable === next.isClickable &&
    previous.isActive === next.isActive &&
    previous.isTabbable === next.isTabbable &&
    JSON.stringify(previous.row) === JSON.stringify(next.row)
  )
}

function isOpenAt(rows: readonly PlanTableRow[], index: number): boolean {
  return (rows[index + 1]?.depth ?? 0) > rows[index]!.depth
}

// the selection helpers of the tree read only the leaf keys
function treeNode(id: string, label: string, leafKeys: string[]): TreeNode {
  return { id, label, detail: null, children: [], leafKeys }
}
