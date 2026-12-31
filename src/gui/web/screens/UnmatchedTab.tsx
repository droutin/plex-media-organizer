import { CircleAlert, RefreshCw } from 'lucide-react'
import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { BusyBar } from '../components/BusyBar.tsx'
import { Button } from '../components/Button.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { ScanWarnings } from '../components/ScanWarnings.tsx'
import { TAB_LABELS } from '../labels.ts'
import { fileName } from '../runText.ts'
import type { ScanState } from '../useWorkspace.ts'

const MEGABYTE = 1024 * 1024

export function UnmatchedTab({ scan, onRescan }: { scan: ScanState<UnmatchedNode[]>; onRescan: () => void }) {
  switch (scan.kind) {
    case 'scanning':
      return (
        <>
          <PageHeader title={TAB_LABELS.unmatched} />
          <div className="page-body">
            <BusyBar label="Prechádzam priečinok…" />
          </div>
        </>
      )
    case 'error':
      return (
        <>
          <PageHeader title={TAB_LABELS.unmatched} />
          <EmptyState
            icon={CircleAlert}
            title="Priečinok sa nedá prejsť"
            text={scan.reason}
            action={
              <Button icon={RefreshCw} onClick={onRescan}>
                Skúsiť znova
              </Button>
            }
          />
        </>
      )
    case 'ready':
      return (
        <>
          <PageHeader title={TAB_LABELS.unmatched} />
          <div className="page-body">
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
          </div>
        </>
      )
  }
}
