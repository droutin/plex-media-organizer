import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

export interface EmptyStateProps {
  icon: LucideIcon
  title: string
  text?: ReactNode
  progress?: ReactNode
  action?: ReactNode
}

/** The middle of a page with nothing else to show: why, and what to do next. */
export function EmptyState({ icon: Icon, title, text, progress, action }: EmptyStateProps) {
  return (
    <div className="page-empty">
      <div className="empty">
        <Icon size={32} strokeWidth={1.5} />
        <h2>{title}</h2>
        {text !== undefined && <p className="muted">{text}</p>}
        {progress}
        {action}
      </div>
    </div>
  )
}
