import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'

const ICONS = { info: Info, warning: TriangleAlert, danger: CircleAlert, success: CircleCheck }

export interface NoticeProps {
  tone: keyof typeof ICONS
  /** Set when the message appears on its own and has to be announced. */
  role?: 'status' | 'alert'
  action?: ReactNode
  children: ReactNode
}

export function Notice({ tone, role, action, children }: NoticeProps) {
  const Icon = ICONS[tone]
  return (
    <div className={`notice notice-${tone}`} role={role}>
      <Icon size={20} />
      <span className="notice-text">{children}</span>
      {action}
    </div>
  )
}
