import type { PlanItem } from '../../core/planItems.ts'
import type { PlanStatus, RunMode } from '../../core/types.ts'
import type { PlanRowView } from '../protocol.ts'
import { STATUS_LABELS, STEP_LABELS } from './labels.ts'

type Steps = PlanItem['steps']

/** An item leaves the run only when every source it owns is excluded. */
export function isItemExcluded(item: PlanItem, excludedSources: ReadonlySet<string>): boolean {
  return item.sources.every((source) => excludedSources.has(source))
}

/** Planned steps of the items still in the run, summed per step, in first-seen order. */
export function countPlannedSteps(items: readonly PlanItem[], excludedSources: ReadonlySet<string>): Steps {
  const totals = new Map<Steps[number]['action'], number>()
  for (const item of items) {
    if (isItemExcluded(item, excludedSources)) continue
    for (const step of item.steps) totals.set(step.action, (totals.get(step.action) ?? 0) + step.count)
  }
  return [...totals].map(([action, count]) => ({ action, count }))
}

export function stepsSentence(steps: Steps): string {
  return steps.map((step) => `${STEP_LABELS[step.action]} ${step.count}`).join(' · ')
}

/** The steps of one item; a count shows only when a step repeats, as for artwork. */
export function itemStepsText(steps: Steps): string {
  return steps.map((step) => (step.count === 1 ? STEP_LABELS[step.action] : `${STEP_LABELS[step.action]} ${step.count}`)).join(' · ')
}

export function planningProgress(progress: { done: number; total: number } | null): {
  label: string
  value: number | null
  max: number | null
} {
  if (progress === null) return { label: 'Prechádzam zdrojový priečinok…', value: null, max: null }
  return { label: `Hľadám názvy na TMDb: ${progress.done} z ${progress.total}`, value: progress.done, max: progress.total }
}

export function outcomeSentence(summary: ReadonlyArray<readonly [PlanStatus, number]>): string {
  const failed = summary.some(([status]) => status === 'Failed')
  const ordered = [...summary].sort(([a], [b]) => Number(b === 'Failed') - Number(a === 'Failed'))
  const counts = ordered.map(([status, count]) => `${STATUS_LABELS[status].toLowerCase()}: ${count}`).join(', ')
  const sentence = counts.charAt(0).toUpperCase() + counts.slice(1)
  return `${failed ? 'Niektoré kroky zlyhali.' : 'Hotovo.'} ${sentence}.`
}

export function failedRows(rows: readonly PlanRowView[]): PlanRowView[] {
  return rows.filter((row) => row.status === 'Failed')
}

export function stepText(row: PlanRowView): string {
  return `${STEP_LABELS[row.action]}: ${fileName(row.destination || row.source)}`
}

export function itemCountLabel(count: number): string {
  if (count === 1) return '1 položka'
  if (count >= 2 && count <= 4) return `${count} položky`
  return `${count} položiek`
}

/** What Vrátiť beh can take back from this run; tags written into files stay. */
export function undoHint(mode: RunMode, steps: Steps): string {
  const writesTags = steps.some((step) => step.action === 'WriteTags')
  const undo = mode === 'Apply' ? 'Vrátiť beh vráti presuny a zmaže NFO a obrázky.' : 'Vrátiť beh zmaže NFO a obrázky.'
  return writesTags ? `${undo} Tagy zapísané do súborov ostanú.` : undo
}

export function emptyPlanText(mode: RunMode): string {
  return mode === 'Tag'
    ? 'V knižnici sa nenašlo žiadne video. Skontroluj priečinky filmov a seriálov v nastaveniach.'
    : 'V zdrojovom priečinku sa nenašlo žiadne video. Skontroluj zdrojový priečinok v nastaveniach.'
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
