import type { RunMode } from './types.ts'

/** The name a mode has on its button; every screen and log label of that mode uses the same word. */
export const MODE_LABELS: Record<RunMode, string> = {
  Apply: 'Usporiadať',
  Tag: 'Doplniť metadáta',
  Assign: 'Priradiť video',
  Audio: 'Zmeniť zvukové stopy',
}
