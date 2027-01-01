import { Activity, Search, Undo2 } from 'lucide-react'
import type { ConfigDraft } from '../../../core/configFields.ts'
import type { UnmatchedNode } from '../../../core/library/libraryTypes.ts'
import { filedText, parentFolder, PROBLEMS_TEXT, sourceFolderText, STAYED_TITLE, unmatchedReasonText, UNSEEN_TITLE, type AssignResult } from '../assignView.ts'
import { Button } from '../components/Button.tsx'
import { Notice } from '../components/Notice.tsx'
import { Line, Lines, PanelFrame, usePanelClose } from '../components/PlanDetailParts.tsx'
import { QueueNotices, type PlaceQueue } from '../components/QueueNotices.tsx'
import { isPlaceLocked } from '../flow.ts'
import { fileName } from '../runText.ts'
import type { ShownAssign } from '../useWorkspace.ts'

const MEGABYTE = 1024 * 1024

export function sizeLabel({ sizeBytes }: UnmatchedNode): string {
  return `${(sizeBytes / MEGABYTE).toFixed(1)} MB`
}

export interface UnmatchedDetailProps {
  node: UnmatchedNode
  /** Null until the settings arrive. */
  config: ConfigDraft | null
  /** The runs of the queue that assign this video. */
  queue: PlaceQueue
  onAssign: () => void
  onClose: () => void
}

/** Why a video was not recognized and what to do with it. */
export function UnmatchedDetail({ node, config, queue, onAssign, onClose }: UnmatchedDetailProps) {
  const closeRef = usePanelClose(onClose)
  const name = fileName(node.path)
  const extension = name.slice(name.lastIndexOf('.'))
  return (
    <PanelFrame
      title={name}
      subtitle={sizeLabel(node)}
      onClose={onClose}
      closeRef={closeRef}
      footer={
        <Button kind="primary" icon={Search} disabled={isPlaceLocked(queue)} onClick={onAssign}>
          Priradiť film alebo epizódu
        </Button>
      }
    >
      <QueueNotices {...queue} />
      <section>
        <h3>Prečo je tu</h3>
        <p className="muted">{unmatchedReasonText(node.reason, config)}</p>
      </section>
      <Lines label="Súbor">
        <Line kind="same" text={name} />
      </Lines>
      <Lines label="Priečinok">
        <Line kind="same" text={parentFolder(node.path)} />
      </Lines>
      {/* a new name helps only where the name is what is wrong */}
      {node.reason === 'noPattern' && (
        <section className="unmatched-patterns">
          <h3>Druhá možnosť</h3>
          <p className="muted">Premenuj súbor podľa vzoru a presuň ho späť do {sourceFolderText(config)}.</p>
          <Lines label="Vzor pre film">
            <Line kind="added" text={`Názov (2023)${extension}`} />
          </Lines>
          <Lines label="Vzor pre epizódu">
            <Line kind="added" text={`Názov S01E02${extension}`} />
          </Lines>
        </section>
      )}
    </PanelFrame>
  )
}

export interface AssignResultPanelProps {
  result: AssignResult
  tab: ShownAssign['tab']
  /** Null while the list does not have the video that stayed. */
  onAssignAgain: (() => void) | null
  onOpenProcesses: () => void
  onClose: () => void
}

/** How the assignment of a video ended; the video itself may have left the list. */
export function AssignResultPanel({ result, tab, onAssignAgain, onOpenProcesses, onClose }: AssignResultPanelProps) {
  const closeRef = usePanelClose(onClose)
  const openProcesses = (
    <Button icon={Activity} onClick={onOpenProcesses}>
      Otvoriť Procesy
    </Button>
  )
  switch (result.kind) {
    case 'moved':
      return (
        <PanelFrame title="Zaradené" subtitle={result.name} onClose={onClose} closeRef={closeRef} footer={openProcesses}>
          <Notice tone="success" role="status">
            {filedText(result.name, tab)}
          </Notice>
          {result.problems.length > 0 && (
            <Notice tone="warning">
              {PROBLEMS_TEXT}
              {result.problems.map((problem) => (
                <span key={problem} className="assign-problem">
                  {problem}
                </span>
              ))}
            </Notice>
          )}
          <Lines label="Súbor">
            <Line kind="removed" text={fileName(result.source)} />
            <Line kind="added" text={fileName(result.destination)} />
          </Lines>
          <p className="muted small">Presun vrátiš v Procesoch.</p>
        </PanelFrame>
      )
    case 'stayed':
      return (
        <PanelFrame
          title={STAYED_TITLE}
          subtitle={result.name}
          onClose={onClose}
          closeRef={closeRef}
          footer={
            <>
              <Button kind="primary" icon={Undo2} disabled={onAssignAgain === null} onClick={() => onAssignAgain?.()}>
                Späť na priradenie
              </Button>
              {openProcesses}
            </>
          }
        >
          <Notice tone="danger" role="alert">
            {result.reason}
          </Notice>
          <Lines label="Súbor">
            <Line kind="same" text={fileName(result.source)} />
          </Lines>
          <Lines label="Priečinok">
            <Line kind="same" text={parentFolder(result.source)} />
          </Lines>
        </PanelFrame>
      )
    case 'unseen':
      return (
        <PanelFrame title={UNSEEN_TITLE} onClose={onClose} closeRef={closeRef} footer={openProcesses}>
          <p className="muted" role="status">
            Výsledok nájdeš v Procesoch.
          </p>
        </PanelFrame>
      )
  }
}
