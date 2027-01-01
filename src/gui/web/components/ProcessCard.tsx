import { Hourglass, Pause, Play, Square, TriangleAlert, Undo2, X, type LucideIcon } from 'lucide-react'
import { useId } from 'react'
import type { FinishedCard, ProcessIcon, RunningCard, WaitingCard } from '../processView.ts'
import { STATUS_ICONS } from '../screens/RunPanel.tsx'
import { Button } from './Button.tsx'

export const PROCESS_ICONS: Record<ProcessIcon, LucideIcon> = { ...STATUS_ICONS, waiting: Hourglass, interrupted: TriangleAlert, undone: Undo2 }

/** What the buttons of the running card do. */
export interface ProcessControls {
  /** A cancel is on its way, or the operation takes no more control. */
  isEnding: boolean
  pause: () => void
  resume: () => void
  cancel: () => void
}

export type ProcessCardProps = { isSelected: boolean; onSelect: () => void } & (
  | { card: RunningCard; controls: ProcessControls }
  | { card: FinishedCard; /** An undo was asked for just now. */ isUndoLocked: boolean; onUndo: () => void }
)

export function ProcessCard(props: ProcessCardProps) {
  const { card, isSelected, onSelect } = props
  const titleId = useId()
  const metaId = useId()
  const reasonId = useId()
  const Icon = PROCESS_ICONS[card.icon]
  return (
    <div className={`process-card${isSelected ? ' process-card-selected' : ''}`}>
      <Icon size={20} className={`process-tone-${card.tone}${card.icon === 'running' ? ' spin' : ''}`} />
      <div>
        <span className="process-title" id={titleId}>
          {card.title}
        </span>
        <span className="process-meta" id={metaId}>
          <span className={`process-status process-tone-${card.tone}`}>{card.statusText}</span>
          <span>{card.detail}</span>
        </span>
      </div>
      <button type="button" className="process-select" aria-pressed={isSelected} aria-labelledby={`${titleId} ${metaId}`} onClick={onSelect} />
      {actions()}
      {(card.bar !== null || card.kind === 'running') && (
        <div className="process-progress">
          {card.bar === null ? (
            <progress aria-label={card.title} />
          ) : (
            <progress className={`process-bar-${card.tone}`} value={card.bar.value} max={card.bar.max} aria-label={card.title} />
          )}
          <span>{card.countText}</span>
          <span className="process-percent">{card.percentText}</span>
        </div>
      )}
    </div>
  )

  function actions() {
    if ('controls' in props) {
      const { isEnding, pause, resume, cancel } = props.controls
      const isPaused = props.card.control === 'paused'
      const isPlanning = props.card.operation === 'planning'
      return (
        <div className="process-actions">
          <Button key="pause" icon={isPaused ? Play : Pause} disabled={isEnding} onClick={isPaused ? resume : pause}>
            {isPaused ? 'Pokračovať' : 'Pozastaviť'}
          </Button>
          <Button key="stop" icon={isPlanning ? X : Square} disabled={isEnding} onClick={cancel}>
            {isPlanning ? 'Zrušiť' : 'Zastaviť'}
          </Button>
        </div>
      )
    }
    const { undoButton } = props.card
    if (undoButton === null) return <div />
    const reason = undoButton.kind === 'disabled' ? undoButton.reason : undefined
    return (
      // the wrapper carries the tooltip of a disabled button
      <div className="process-actions" title={reason}>
        <Button icon={Undo2} disabled={reason !== undefined || props.isUndoLocked} aria-describedby={reason === undefined ? undefined : reasonId} onClick={props.onUndo}>
          Vrátiť
        </Button>
        {reason !== undefined && (
          <span id={reasonId} className="visually-hidden">
            {reason}
          </span>
        )}
      </div>
    )
  }
}

/** A run of the queue; it has nothing more to show, so it cannot be selected. */
export function WaitingProcessCard({ card, onRemove }: { card: WaitingCard; onRemove: () => void }) {
  const titleId = useId()
  const buttonId = useId()
  const Icon = PROCESS_ICONS[card.icon]
  return (
    <div className="process-card">
      <Icon size={20} className={`process-tone-${card.tone}`} />
      <div>
        <span className="process-title" id={titleId}>
          {card.title}
        </span>
        <span className="process-meta">
          <span className={`process-status process-tone-${card.tone}`}>{card.statusText}</span>
          <span>{card.detail}</span>
        </span>
      </div>
      <div className="process-actions">
        <Button id={buttonId} icon={X} aria-labelledby={`${buttonId} ${titleId}`} onClick={onRemove}>
          {card.removeLabel}
        </Button>
      </div>
    </div>
  )
}
