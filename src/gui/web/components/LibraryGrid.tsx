import { Film } from 'lucide-react'
import { memo, useLayoutEffect, useState } from 'react'
import type { LibraryTableRow } from '../libraryView.ts'
import { nodeState } from '../tree.ts'
import { Checkbox } from './Checkbox.tsx'
import { isSameByValue, LibraryNothing, useLibraryRows, type LibraryRowHandlers, type LibraryRowsProps } from './LibraryTable.tsx'
import { treeNode } from './PlanTable.tsx'
import { PosterThumb } from './PosterThumb.tsx'

export type LibraryGridProps = LibraryRowsProps

/** The titles as posters; rows under a title are not drawn. */
export function LibraryGrid(props: LibraryGridProps) {
  const { rows, selected, activeId, label, onReset, loadImage } = props
  const titles = rows.filter((row) => row.depth === 0)
  const [columns, setColumns] = useState(1)
  const { keys, handlers } = useLibraryRows(props, titles, columns)

  useLayoutEffect(() => {
    const grid = keys.ref.current
    if (grid === null) return
    const observer = new ResizeObserver(() => {
      // a hidden grid has no tracks to count
      if (grid.clientWidth > 0) setColumns(getComputedStyle(grid).gridTemplateColumns.split(' ').length)
    })
    observer.observe(grid)
    return () => observer.disconnect()
  }, [keys.ref])

  return (
    <div
      ref={keys.ref}
      className={`library-grid${selected.size > 0 ? ' library-grid-selecting' : ''}`}
      role="list"
      aria-label={label}
      onBlur={keys.onBlur}
    >
      {titles.map((row) => (
        <Card
          key={row.id}
          row={row}
          check={nodeState(treeNode(row.id, row.label, row.leafKeys), selected)}
          isActive={row.id === activeId}
          isTabbable={row.id === keys.tabbableId}
          handlers={handlers}
          loadImage={loadImage}
        />
      ))}
      {titles.length === 0 && <LibraryNothing onReset={onReset} />}
    </div>
  )
}

interface CardProps {
  row: LibraryTableRow
  check: ReturnType<typeof nodeState>
  isActive: boolean
  isTabbable: boolean
  handlers: LibraryRowHandlers
  loadImage: (path: string) => Promise<string>
}

const Card = memo(function Card({ row, check, isActive, isTabbable, handlers, loadImage }: CardProps) {
  return (
    <div
      className="library-card"
      role="listitem"
      data-row
      tabIndex={isTabbable ? 0 : -1}
      aria-current={isActive || undefined}
      onFocus={() => handlers.focus(row.id)}
      onKeyDown={(event) => handlers.key(row.id, event)}
      onClick={() => handlers.open(row.id)}
    >
      <div className="library-art">
        <PosterThumb path={row.posterPath} alt="" load={loadImage} className="library-poster" placeholder={<Film size={24} />} />
        <Checkbox
          state={check}
          label={`Vybrať ${row.label}`}
          disabled={row.leafKeys.length === 0}
          tabIndex={-1}
          onToggle={() => handlers.toggleSelected(row.id)}
        />
      </div>
      <span className="library-title" title={row.title}>
        {row.title}
      </span>
      <span className="library-year">{row.year}</span>
      {row.selectsPart && <span className="library-year">{row.videosText}</span>}
    </div>
  )
}, isSameByValue)
