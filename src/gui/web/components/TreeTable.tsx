import { useEffect, useRef, useState, type ReactNode } from 'react'
import { expandedDefault, nodeState, toggleNode, visibleRows, type TreeNode } from '../tree.ts'

export interface TreeColumn {
  header: string
  cell: (node: TreeNode) => ReactNode
}

export interface TreeTableProps {
  nodes: readonly TreeNode[]
  /** Keys of the selected leaves. */
  selected: ReadonlySet<string>
  onSelectedChange: (next: Set<string>) => void
  labelHeader: string
  columns: readonly TreeColumn[]
  /** Id of the row the side panel shows. */
  activeId: string | null
  /** Dims the rows whose leaves are all unselected; for a selection that means "left out of the run". */
  dimUnselected: boolean
  onRowClick: (node: TreeNode) => void
}

export function TreeTable({ nodes, selected, onSelectedChange, labelHeader, columns, activeId, dimUnselected, onRowClick }: TreeTableProps) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => expandedDefault(nodes))
  const everything: TreeNode = { id: '', label: '', detail: null, children: nodes.slice(), leafKeys: nodes.flatMap((node) => node.leafKeys) }

  function toggleExpanded(id: string) {
    setExpanded((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  return (
    <div className="table-wrap">
      <table className="plan-table tree-table" role="treegrid">
        <thead>
          <tr>
            <th scope="col">
              <span className="tree-cell">
                <span className="tree-expander-spacer" />
                <TriStateBox node={everything} selected={selected} label="Vybrať všetko" onChange={onSelectedChange} />
                {labelHeader}
              </span>
            </th>
            {columns.map((column) => (
              <th key={column.header} scope="col">
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleRows(nodes, expanded).map(({ node, depth }) => {
            const isParent = node.children.length > 0
            const open = expanded.has(node.id)
            const classes = [
              node.id === activeId ? 'active' : '',
              dimUnselected && nodeState(node, selected) === 'none' ? 'excluded' : '',
            ]
              .filter((name) => name !== '')
              .join(' ')
            return (
              <tr
                key={node.id}
                role="row"
                className={classes === '' ? undefined : classes}
                aria-level={depth + 1}
                aria-expanded={isParent ? open : undefined}
                onClick={() => {
                  if (isParent) toggleExpanded(node.id)
                  onRowClick(node)
                }}
              >
                <td>
                  <span className="tree-cell" style={{ paddingLeft: depth * 20 }}>
                    {isParent ? (
                      <button
                        type="button"
                        className="tree-expander"
                        aria-expanded={open}
                        aria-label={`${open ? 'Zbaliť' : 'Rozbaliť'} ${node.label}`}
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleExpanded(node.id)
                        }}
                      >
                        {open ? '▾' : '▸'}
                      </button>
                    ) : (
                      <span className="tree-expander-spacer" />
                    )}
                    <TriStateBox node={node} selected={selected} label={`Vybrať ${node.label}`} onChange={onSelectedChange} />
                    <span className="tree-label">
                      {isParent ? (
                        <span className="item-name">{node.label}</span>
                      ) : (
                        <button type="button" className="item-name" title={node.id}>
                          {node.label}
                        </button>
                      )}
                      {node.detail !== null && node.detail !== '' && <span className="muted small tree-detail">{node.detail}</span>}
                    </span>
                  </span>
                </td>
                {columns.map((column) => (
                  <td key={column.header}>{column.cell(node)}</td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TriStateBox({
  node,
  selected,
  label,
  onChange,
}: {
  node: TreeNode
  selected: ReadonlySet<string>
  label: string
  onChange: (next: Set<string>) => void
}) {
  const box = useRef<HTMLInputElement>(null)
  const state = nodeState(node, selected)
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === 'some'
  }, [state])
  return (
    <input
      type="checkbox"
      ref={box}
      checked={state === 'all'}
      aria-label={label}
      aria-checked={state === 'some' ? 'mixed' : state === 'all'}
      disabled={node.leafKeys.length === 0}
      onClick={(event) => event.stopPropagation()}
      onChange={() => onChange(toggleNode(node, selected))}
    />
  )
}
