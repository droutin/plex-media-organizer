import type { LucideIcon } from 'lucide-react'
import type { ComponentProps } from 'react'

export type ButtonProps = Omit<ComponentProps<'button'>, 'className'> & {
  kind?: 'primary' | 'normal' | 'quiet' | 'danger'
  icon?: LucideIcon
}

export function Button({ kind = 'normal', icon: Icon, type = 'button', children, ...rest }: ButtonProps) {
  return (
    <button type={type} className={`button button-${kind}`} {...rest}>
      {Icon !== undefined && <Icon size={16} />}
      {children}
    </button>
  )
}
