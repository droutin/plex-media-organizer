import type { UndoRow } from './undoPlan.ts'

/** The file an undo row acts on: what it moves, deletes or restores. */
export function undoRowPath(row: UndoRow): string {
  switch (row.kind) {
    case 'move':
      return row.source
    case 'delete':
      return row.path
    case 'restore':
      return row.target
  }
}

/** One line for an undo row; `arrow` joins the two paths of a move. */
export function undoRowText(row: UndoRow, arrow: string): string {
  switch (row.kind) {
    case 'move':
      return `${row.source} ${arrow} ${row.destination}`
    case 'delete':
      return `zmazať ${row.path}`
    case 'restore':
      return `obnoviť ${row.target} zo zálohy`
  }
}
