import { useEffect, type RefObject } from 'react'

const TYPING_TARGETS = 'input:not([type=checkbox], [type=radio]), textarea, select, [contenteditable]'

/** Moves the focus to a search field on `/`, unless the user is typing somewhere or a dialog is open. */
export function useSlashFocus(field: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    function focusField(event: KeyboardEvent) {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
      if (event.target instanceof Element && event.target.matches(TYPING_TARGETS)) return
      // the field stays mounted while another page is shown
      if (!field.current?.checkVisibility() || document.querySelector('[aria-modal="true"]') !== null) return
      event.preventDefault()
      field.current.focus()
    }
    document.addEventListener('keydown', focusField)
    return () => document.removeEventListener('keydown', focusField)
  }, [field])
}
