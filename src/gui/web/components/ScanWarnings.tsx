export function ScanWarnings({ warnings }: { warnings: ReadonlyArray<{ path: string; reason: string }> }) {
  if (warnings.length === 0) return null
  return (
    <details className="scan-warnings">
      <summary>Upozornenia ({warnings.length})</summary>
      <ul>
        {warnings.map((warning) => (
          <li key={`${warning.path}|${warning.reason}`}>
            <span className="path">{warning.path}</span>
            <div className="muted small">{warning.reason}</div>
          </li>
        ))}
      </ul>
    </details>
  )
}
