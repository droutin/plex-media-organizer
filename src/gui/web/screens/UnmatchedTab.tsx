import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { TAB_LABELS } from '../labels.ts'
import { fileName } from '../runText.ts'
import type { ScanState } from '../useWorkspace.ts'

const MEGABYTE = 1024 * 1024

export function UnmatchedTab({ scan, onRescan }: { scan: ScanState<UnmatchedNode[]>; onRescan: () => void }) {
  switch (scan.kind) {
    case 'scanning':
      return (
        <section className="card">
          <h2>{TAB_LABELS.unmatched}</h2>
          <progress aria-label="Prechádzam priečinok" />
          <p role="status" className="muted">
            Prechádzam priečinok…
          </p>
        </section>
      )
    case 'error':
      return (
        <section className="card">
          <h2>{TAB_LABELS.unmatched}</h2>
          <p className="error-text">{scan.reason}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={onRescan}>
              Skúsiť znova
            </button>
          </div>
        </section>
      )
    case 'ready':
      return (
        <section className="card">
          <h2>{TAB_LABELS.unmatched}</h2>
          <ScanWarnings warnings={scan.warnings} />
          {scan.view.length === 0 ? (
            <p className="muted">V priečinku Unmatched nie sú žiadne videá.</p>
          ) : (
            <div className="table-wrap">
              <table className="plan-table">
                <thead>
                  <tr>
                    <th scope="col">Súbor</th>
                    <th scope="col">Priečinok</th>
                    <th scope="col">Veľkosť</th>
                  </tr>
                </thead>
                <tbody>
                  {scan.view.map((node) => (
                    <tr key={node.id}>
                      <td>{fileName(node.path)}</td>
                      <td className="path">{node.path.slice(0, node.path.length - fileName(node.path).length)}</td>
                      <td className="count">{(node.sizeBytes / MEGABYTE).toFixed(1)} MB</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )
  }
}
