import type { ConfigDraft } from '../../core/configFields.ts'
import type { UnfinishedRun } from '../../core/unfinishedRun.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus, RunMode } from '../../core/types.ts'
import type { PlanRowView } from '../protocol.ts'
import { STATUS_LABELS, STEP_LABELS } from './labels.ts'

type Steps = PlanItem['steps']

/** An item leaves the run only when every source it owns is excluded. */
export function isItemExcluded(item: PlanItem, excludedSources: ReadonlySet<string>): boolean {
  return item.sources.every((source) => excludedSources.has(source))
}

/** An item with no planned step runs nothing, so there is nothing to leave out. */
export function canExclude(item: PlanItem): boolean {
  return item.steps.length > 0
}

/** Whether the items that can run are all included, all left out, or some of each; items with nothing to run do not count. */
export function selectionState(items: readonly PlanItem[], excludedSources: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const runnable = items.filter(canExclude)
  const excluded = runnable.filter((item) => isItemExcluded(item, excludedSources)).length
  if (excluded === 0) return 'all'
  return excluded === runnable.length ? 'none' : 'some'
}

/** A copy of `excludedSources` with every source of `items` left out (`exclude`) or included again. */
export function withItemsExcluded(
  excludedSources: ReadonlySet<string>,
  items: readonly PlanItem[],
  exclude: boolean,
): Set<string> {
  const next = new Set(excludedSources)
  for (const item of items) {
    for (const source of item.sources) {
      if (exclude) next.add(source)
      else next.delete(source)
    }
  }
  return next
}

/**
 * The header checkbox click over the shown items: from a partial selection it includes everything, as
 * in Finder and Mail; only a full selection clears. Items with nothing to run are left alone.
 */
export function toggleAllShown(items: readonly PlanItem[], excludedSources: ReadonlySet<string>): Set<string> {
  return withItemsExcluded(excludedSources, items.filter(canExclude), selectionState(items, excludedSources) === 'all')
}

export function countExcludedItems(items: readonly PlanItem[], excludedSources: ReadonlySet<string>): number {
  return items.filter((item) => canExclude(item) && isItemExcluded(item, excludedSources)).length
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

/** `repeated` shows a count only when a step repeats (one item's artwork); `all` shows every count (run totals). */
export function stepsSentence(steps: Steps, counts: 'all' | 'repeated'): string {
  return steps
    .map((step) => (counts === 'repeated' && step.count === 1 ? STEP_LABELS[step.action] : `${STEP_LABELS[step.action]} ${step.count}`))
    .join(' · ')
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
  if (summary.length === 0) return 'Hotovo.'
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

const MOVE_STEPS: ReadonlySet<PlanAction> = new Set<PlanAction>(['Move', 'MoveSidecar', 'MoveUnmatched'])
const CREATE_STEPS: ReadonlySet<PlanAction> = new Set<PlanAction>(['WriteNfo', 'SaveArtwork'])

/** What Vrátiť beh can take back from the steps this run will do; tags written into files stay. */
export function undoHint(steps: Steps): string {
  const has = (actions: ReadonlySet<PlanAction>) => steps.some((step) => actions.has(step.action))
  const undo = [has(MOVE_STEPS) && 'vráti presuny', has(CREATE_STEPS) && 'zmaže vytvorené NFO a obrázky (prepísané vráti zo zálohy)'].filter(Boolean)
  const tags = steps.some((step) => step.action === 'WriteTags')
  if (undo.length === 0) return tags ? 'Tagy zapísané do súborov Vrátiť beh nevráti.' : ''
  return `Vrátiť beh ${undo.join(' a ')}.${tags ? ' Tagy zapísané do súborov ostanú.' : ''}`
}

/** The menu notice for a run the last session left unfinished, in local time. */
export function unfinishedRunText(run: UnfinishedRun, errorsLogPath: string): string {
  const at = new Date(run.startedAt)
  const time = `${at.getDate()}. ${at.getMonth() + 1}. ${at.getFullYear()} ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
  // An undo has no log of its own: the log it names is the run being undone, so undoing it again is no remedy.
  const what =
    run.kind === 'undo'
      ? `Vrátenie behu z logu ${run.logPath} začaté ${time} nedobehlo. Časť súborov už môže byť vrátená, pred ďalším pokusom skontroluj knižnicu.`
      : `Beh ${run.label} z ${time} nedobehol. Kroky, ktoré stihol, sú v logu ${run.logPath} a dajú sa vrátiť cez Vrátiť beh.`
  return `${what} Podrobnosti sú v ${errorsLogPath}.`
}

/** Says where the plan looked; `folders` is null until the settings arrive. */
export function emptyPlanText(
  mode: RunMode,
  folders: Pick<ConfigDraft, 'sourcePath' | 'moviesPath' | 'tvShowsPath'> | null,
): string {
  if (mode === 'Tag') {
    const where = folders === null ? 'V knižnici' : `V priečinkoch ${folders.moviesPath} a ${folders.tvShowsPath}`
    return `${where} sa nenašlo žiadne video. Skontroluj priečinky filmov a seriálov v nastaveniach.`
  }
  const where = folders === null ? 'V zdrojovom priečinku' : `V priečinku ${folders.sourcePath}`
  return `${where} sa nenašlo žiadne video. Skontroluj zdrojový priečinok v nastaveniach.`
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
