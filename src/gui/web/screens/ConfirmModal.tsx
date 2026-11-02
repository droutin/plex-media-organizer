import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'

export interface ConfirmModalProps {
  title: string
  children: ReactNode
  onConfirm: () => void
  onCancel: () => void
}

/** Focus starts on Zrušiť so a stray Enter never confirms. */
export function ConfirmModal({ title, children, onConfirm, onCancel }: ConfirmModalProps) {
  const confirmRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onCancel])

  function keepFocusInside(event: KeyboardEvent) {
    if (event.key !== 'Tab') return
    const wrapFrom = event.shiftKey ? confirmRef.current : cancelRef.current
    const wrapTo = event.shiftKey ? cancelRef.current : confirmRef.current
    if (document.activeElement !== wrapFrom) return
    event.preventDefault()
    wrapTo?.focus()
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        onKeyDown={keepFocusInside}
      >
        <h2 id="confirm-title">{title}</h2>
        <div className="modal-body">{children}</div>
        <div className="actions">
          <button type="button" className="primary" ref={confirmRef} onClick={onConfirm}>
            Potvrdiť
          </button>
          <button type="button" ref={cancelRef} autoFocus onClick={onCancel}>
            Zrušiť
          </button>
        </div>
      </div>
    </div>
  )
}
