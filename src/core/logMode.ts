import type { RunMode } from './types.ts'

// Node-free on purpose: the browser reads the mode of an unfinished run with it too.

/** Read from the mode word a run log name ends with. */
export function logMode(logPath: string): RunMode {
  const path = logPath.toLowerCase()
  if (path.endsWith('-tag.csv')) return 'Tag'
  if (path.endsWith('-audio.csv')) return 'Audio'
  return path.endsWith('-assign.csv') ? 'Assign' : 'Apply'
}
