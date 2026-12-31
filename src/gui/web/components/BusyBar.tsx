/** A wait of unknown length: a moving bar and the text that says what is going on. */
export function BusyBar({ label }: { label: string }) {
  return (
    <div className="busy">
      <progress aria-label={label} />
      <p role="status" className="muted">
        {label}
      </p>
    </div>
  )
}
