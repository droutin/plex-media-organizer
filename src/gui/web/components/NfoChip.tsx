import type { NfoState } from '../../../core/library/libraryTypes.ts'
import { nfoChip } from '../libraryRows.ts'

export function NfoChip({ nfo }: { nfo: NfoState }) {
  const { text, tone, reason } = nfoChip(nfo)
  return (
    <span className={`badge nfo-chip badge-${tone}`} title={reason ?? undefined} aria-label={reason === null ? text : `${text}: ${reason}`}>
      {text}
    </span>
  )
}
