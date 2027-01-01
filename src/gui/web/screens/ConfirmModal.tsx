import { Check, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button } from '../components/Button.tsx'

export interface ConfirmModalProps {
  title: string
  confirmLabel: string
  confirmIcon?: LucideIcon
  confirmDisabled?: boolean
  /** Marks an action that cannot be undone; its button has no icon. */
  isDanger?: boolean
  children: ReactNode
  /** Null while there is nothing to confirm; only Zrušiť shows then. */
  onConfirm: (() => void) | null
  onCancel: () => void
}

/** Zrušiť leads and the named action trails, as in a macOS alert; focus starts on Zrušiť so a stray Enter never confirms. */
export function ConfirmModal({ title, confirmLabel, confirmIcon = Check, confirmDisabled = false, isDanger = false, children, onConfirm, onCancel }: ConfirmModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  // read while rendering, before Zrušiť takes the focus
  const [opener] = useState(() => document.activeElement)

  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    },
    [opener],
  )

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  function keepFocusInside(event: KeyboardEvent) {
    if (event.key !== 'Tab') return
    const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled), [tabindex="0"]') ?? []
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
        <div>{children}</div>
        <div className="actions">
          <Button autoFocus onClick={onCancel}>
            Zrušiť
          </Button>
          {onConfirm !== null && (
            <Button kind={isDanger ? 'danger' : 'primary'} icon={isDanger ? undefined : confirmIcon} disabled={confirmDisabled} onClick={onConfirm}>
              {confirmLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
