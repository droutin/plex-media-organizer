import { useEffect, useRef } from 'react'
import type { nodeState } from '../tree.ts'

export interface CheckboxProps {
  /** `some` draws the partial box. */
  state: ReturnType<typeof nodeState>
  label: string
  disabled: boolean
  tabIndex?: number
  onToggle: () => void
}

/** A tri-state box for a table row; a click on it never reaches the row. */
export function Checkbox({ state, label, disabled, tabIndex, onToggle }: CheckboxProps) {
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (box.current) box.current.indeterminate = state === 'some'
  }, [state])
  return (
    <label className="check" onClick={(event) => event.stopPropagation()}>
      <input
        type="checkbox"
        ref={box}
        checked={state === 'all'}
        aria-label={label}
        aria-checked={state === 'some' ? 'mixed' : state === 'all'}
        disabled={disabled}
        tabIndex={tabIndex}
        onChange={onToggle}
      />
    </label>
  )
}
