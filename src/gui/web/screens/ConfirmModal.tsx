import { Check } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from '../components/Button.tsx'

export interface ConfirmModalProps {
  title: string
  confirmLabel: string
  confirmDisabled?: boolean
  children: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/** Zrušiť leads and the named action trails, as in a macOS alert; focus starts on Zrušiť so a stray Enter never confirms. */
export function ConfirmModal({ title, confirmLabel, confirmDisabled = false, children, onConfirm, onCancel }: ConfirmModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  function keepFocusInside(event: KeyboardEvent) {
    if (event.key !== 'Tab') return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? []
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const wrapFrom = event.shiftKey ? first : last
    if (document.activeElement !== wrapFrom) return
    event.preventDefault()
    ;(event.shiftKey ? last : first)?.focus()
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal"
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onKeyDown={keepFocusInside}
      >
        <h2 id="confirm-title">{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="actions">
          <Button autoFocus onClick={onCancel}>
            Zrušiť
          </Button>
          <Button kind="primary" icon={Check} disabled={confirmDisabled} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
