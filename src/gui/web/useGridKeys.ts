import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject } from 'react'

export interface GridKeyItem {
  id: string
  depth: number
  isExpandable: boolean
}

export interface GridKeysOptions {
  /** The shown items in their order; each is drawn as an element with `data-row`. */
  items: readonly GridKeyItem[]
  /** 1 is a tree table, where left and right open, close or go to the parent; more is a grid. */
  columns: number
  onToggleExpanded: (id: string) => void
  onToggleSelected: (id: string) => void
  onOpen: (id: string) => void
}

export interface GridKeys {
  /** Goes on the element around the items. */
  ref: RefObject<HTMLDivElement | null>
  /** The one item Tab stops at. */
  tabbableId: string | null
  /** The handlers keep their identity, so memoized items do not redraw for them. */
  onFocus: (id: string) => void
  onKeyDown: (id: string, event: KeyboardEvent<HTMLElement>) => void
  onBlur: (event: FocusEvent<HTMLElement>) => void
}

/** The keyboard and the focus of a table or grid of items. */
export function useGridKeys(options: GridKeysOptions): GridKeys {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(options)
  const focused = useRef<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const { items } = options
  const tabbableId = items.some((item) => item.id === focusedId) ? focusedId : (items[0]?.id ?? null)

  const [handlers] = useState(() => {
    const focusAt = (index: number) => ref.current?.querySelectorAll<HTMLElement>('[data-row]')[index]?.focus()
    return {
      onFocus: (id: string) => {
        focused.current = id
        setFocusedId(id)
      },
      onKeyDown: (id: string, event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey) return
        // a button or box inside the item answers Space and Enter itself
        if (event.target !== event.currentTarget && (event.key === ' ' || event.key === 'Enter')) return
        const { items, columns, onToggleExpanded, onToggleSelected, onOpen } = latest.current
        const index = items.findIndex((item) => item.id === id)
        const item = items[index]!
        const isOpen = isOpenAt(items, index)
        switch (event.key) {
          case 'ArrowUp':
            focusAt(index >= columns ? index - columns : index)
            break
          case 'ArrowDown':
            focusAt(index + columns)
            break
          case 'Home':
            focusAt(0)
            break
          case 'End':
            focusAt(items.length - 1)
            break
          case 'ArrowRight':
            if (columns > 1) focusAt(index + 1)
            else if (item.isExpandable && !isOpen) onToggleExpanded(id)
            break
          case 'ArrowLeft':
            if (columns > 1) focusAt(Math.max(index - 1, 0))
            // a row a search or filter holds open cannot close; then the key goes to the parent
            else if (item.isExpandable && isOpen) onToggleExpanded(id)
            else focusAt(items.slice(0, index).findLastIndex((above) => above.depth < item.depth))
            break
          case ' ':
            onToggleSelected(id)
            break
          case 'Enter':
            onOpen(id)
            break
          default:
            return
        }
        event.preventDefault()
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        const element = event.target
        // a removed item blurs too; only an item that stays means the user left
        if (!event.currentTarget.contains(event.relatedTarget)) {
          queueMicrotask(() => {
            if (element.isConnected) focused.current = null
          })
        }
      },
    }
  })

  useLayoutEffect(() => {
    latest.current = options
  })

  // the focused item left, and the browser dropped the focus with it
  useLayoutEffect(() => {
    if (focused.current === null || items.some((item) => item.id === focused.current)) return
    if (document.activeElement !== document.body) return
    ref.current?.querySelector<HTMLElement>('[data-row]')?.focus()
  }, [items])

  return { ref, tabbableId, ...handlers }
}

/** Whether the row at `index` shows its children, which follow it one level deeper. */
export function isOpenAt(items: readonly GridKeyItem[], index: number): boolean {
  return (items[index + 1]?.depth ?? 0) > items[index]!.depth
}
