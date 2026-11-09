import type { RunMode } from './types.ts'

/** The name a mode has on its menu button; every screen and log label of that mode uses the same word. */
export const MODE_LABELS: Record<RunMode, string> = {
  Preview: 'Náhľad',
  Apply: 'Usporiadať',
  Tag: 'Doplniť metadáta',
}
