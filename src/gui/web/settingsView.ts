import type { ConfigProblem } from '../../core/configCheck.ts'
import { CONFIG_FIELDS, type ConfigDraft, type ConfigField } from '../../core/configFields.ts'
import { isFew } from './runText.ts'

/** How many settings of the form differ from the saved ones. */
export function changeCount(saved: ConfigDraft, draft: ConfigDraft): number {
  return CONFIG_FIELDS.filter(({ key }) => draft[key] !== saved[key]).length
}

export function settingsSubtitle({ firstRun, isRunning, changes }: { firstRun: boolean; isRunning: boolean; changes: number }): string {
  if (firstRun) return 'Prvé spustenie'
  if (isRunning) return 'Beží usporiadanie'
  if (changes === 0) return 'Všetko je uložené'
  if (changes === 1) return '1 neuložená zmena'
  return `${changes} ${isFew(changes) ? 'neuložené zmeny' : 'neuložených zmien'}`
}

/** The topmost field with a problem, whatever order the server reported them in. */
export function firstProblemField(problems: readonly ConfigProblem[]): ConfigField | undefined {
  return CONFIG_FIELDS.find((field) => problems.some((problem) => problem.key === field.key))
}

/** The problems of settings the form does not show, which would otherwise block the save without a word. */
export function unshownProblemText(problems: readonly ConfigProblem[]): string | null {
  const unshown = problems.filter((problem) => !CONFIG_FIELDS.some((field) => field.key === problem.key))
  if (unshown.length === 0) return null
  return unshown.map(({ key, message }) => `Nastavenie ${key} v organizer.config.json: ${message}`).join(' ')
}
