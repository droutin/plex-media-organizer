import { Button } from './Button.tsx'
import { Notice } from './Notice.tsx'

export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <Notice
      tone="danger"
      role="alert"
      action={
        <Button kind="quiet" onClick={onDismiss}>
          Zavrieť
        </Button>
      }
    >
      {message}
    </Notice>
  )
}
