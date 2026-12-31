import type { ConfigDraft } from '../../core/configFields.ts'
import type { UnfinishedRun } from '../../core/unfinishedRun.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus } from '../../core/types.ts'
import type { ActiveRun, PlanRowView, PlanSlot } from '../protocol.ts'
import { RUNNING_STEP_LABELS, STATUS_LABELS, STEP_LABELS } from './labels.ts'
import type { PlanProgress } from './planState.ts'
import type { RunOutcome, RunState } from './runState.ts'

type Steps = PlanItem['steps']

/** An item leaves the run only when every source it owns is excluded. */
export function isItemExcluded(item: PlanItem, excludedSources: ReadonlySet<string>): boolean {
  return item.sources.every((source) => excludedSources.has(source))
}

/** An item with no planned step runs nothing, so there is nothing to leave out. */
export function canExclude(item: PlanItem): boolean {
  return item.steps.length > 0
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

export function planningProgress(progress: PlanProgress): {
  label: string
  /** The label without numbers, so a screen reader does not repeat it with every title. */
  announcement: string
  bar: { value: number; max: number } | null
} {
  if (progress === null) {
    const label = 'Prechádzam zdrojový priečinok…'
    return { label, announcement: label, bar: null }
  }
  return {
    label: `Hľadám názvy na TMDb: ${progress.done} z ${progress.total}`,
    announcement: 'Hľadám názvy na TMDb…',
    bar: { value: progress.done, max: progress.total },
  }
}

/** The step a run is in: whose file, what happens to it and how far it is; null while nothing is being done. */
export function currentStepView(
  state: RunState,
): { fileName: string | null; label: string; announcement: string; percent: number | null } | null {
  if (state.outcome !== null) return null
  const plain = (name: string | null, label: string) => ({ fileName: name, label, announcement: name === null ? label : `${name}: ${label}`, percent: null })
  if (state.isFinishing) return plain(null, 'Upratujem prázdne priečinky a ukladám log…')
  const { currentRow, activity } = state
  if (!state.isStepRunning && state.control === 'paused') return null
  if (state.kind === 'undo') return plain(null, 'Vraciam súbory…')
  // between two steps; not announced, the next step follows at once
  if (currentRow === null) return { fileName: null, label: 'Pripravujem ďalší krok…', announcement: '', percent: null }
  const name = rowFileName(currentRow)
  if (activity === null) return plain(name, RUNNING_STEP_LABELS[currentRow.action])
  switch (activity.kind) {
    case 'rewriting':
      return {
        fileName: name,
        label: `Prepisujem súbor: ${activity.percent} %`,
        announcement: `${name}: Prepisujem súbor…`,
        percent: activity.percent,
      }
    case 'waitingForFile':
      return plain(name, 'Čakám, kým iný program uvoľní súbor…')
  }
}

export type RunPhase = 'running' | 'paused' | 'done' | 'cancelled'

/** A run is paused only once the step it was in has ended. */
export function runPhase(state: RunState): RunPhase {
  if (state.outcome !== null) return state.outcome.cancelled ? 'cancelled' : 'done'
  return state.control === 'paused' && !state.isStepRunning && !state.isFinishing ? 'paused' : 'running'
}

/** What a pause or cancel is waiting for; empty while the run goes on or only saves its log. */
export function controlText(state: RunState): string {
  if (state.outcome !== null || state.isFinishing) return ''
  switch (state.control) {
    case 'running':
      return ''
    case 'paused':
      return runPhase(state) === 'paused' ? 'Pozastavené' : 'Pozastavím po dokončení aktuálneho kroku…'
    case 'cancelling':
      return state.kind === 'undo' ? 'Dokončujem aktuálny krok, potom skončím…' : 'Dokončujem rozpracované video, potom skončím…'
  }
}

/** The result of a run in one line; `slot` is the plan it applied, null for an undo. */
export function runResult(outcome: RunOutcome, slot: PlanSlot | null): { text: string; hasProblem: boolean } {
  switch (outcome.kind) {
    case 'apply': {
      const hasProblem = outcome.summary.some(([status]) => status === 'Failed')
      if (!outcome.cancelled) return { text: outcomeSentence(outcome.summary), hasProblem }
      const parts = [`Zrušené. Hotové videá: ${outcome.finishedVideos}, nezačaté: ${outcome.remainingVideos}.`]
      if (slot === 'inbox' && outcome.remainingVideos > 0) parts.push('Nezačaté videá ostali v Not Sorted.')
      if (hasProblem) parts.push('Niektoré kroky zlyhali.')
      return { text: parts.join(' '), hasProblem }
    }
    case 'undo': {
      const { moved, deleted, restored, skipped, conflicts } = outcome.summary
      return {
        text: `${outcome.cancelled ? 'Zrušené' : 'Hotovo'}. Vrátené presuny: ${moved}, zmazané súbory: ${deleted}, obnovené zo zálohy: ${restored}, preskočené: ${skipped}, konflikty: ${conflicts}.`,
        hasProblem: conflicts > 0,
      }
    }
  }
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
  return `${STEP_LABELS[row.action]}: ${rowFileName(row)}`
}

function rowFileName(row: PlanRowView): string {
  return fileName(row.destination || row.source)
}

export function itemCountLabel(count: number): string {
  if (count === 1) return '1 položka'
  if (count >= 2 && count <= 4) return `${count} položky`
  return `${count} položiek`
}

export function fileCountLabel(count: number): string {
  if (count === 1) return '1 súbor'
  if (count >= 2 && count <= 4) return `${count} súbory`
  return `${count} súborov`
}

/** What a regenerate run warns about: the NFO and image files it writes replace existing ones, after a backup. */
export function overwriteSentence(steps: Steps): string {
  const files = steps.filter((step) => step.action === 'WriteNfo' || step.action === 'SaveArtwork').reduce((sum, step) => sum + step.count, 0)
  if (files === 0) return ''
  const verb = files >= 2 && files <= 4 ? 'Zapíšu' : 'Zapíše'
  return `${verb} sa ${fileCountLabel(files)} (NFO a obrázky). Už existujúce súbory sa prepíšu, pôvodné sa najprv uložia do zálohy.`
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

/** The startup notice for a run the last session left unfinished, in local time. */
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

/** The question asked before quitting cuts a run short; null when quitting stops no work on disk. */
export function quitDialogText(activeRun: ActiveRun | null): { title: string; text: string; confirmLabel: string } | null {
  if (activeRun === null) return null
  const dialog = (text: string) => ({ title: 'Ukončiť program počas behu?', text, confirmLabel: 'Dokončiť a ukončiť' })
  switch (activeRun.kind) {
    case 'planning':
      return null
    case 'applying':
      switch (activeRun.slot) {
        case 'inbox':
          return dialog('Rozpracované video sa dokončí. Ostatné videá ostanú na pôvodnom mieste a hotové sa nevrátia.')
        case 'library':
          return dialog('Rozpracované video sa dokončí. Ostatné videá ostanú bez zmeny a zapísané metadata ostanú.')
      }
    case 'undoing':
      return dialog('Rozpracovaný krok sa dokončí. Ostatné kroky sa nevrátia a hotové ostanú vrátené.')
  }
}

/** Says where the Not Sorted plan looked; `folders` is null until the settings arrive. */
export function emptyPlanText(folders: Pick<ConfigDraft, 'sourcePath'> | null): string {
  const where = folders === null ? 'V zdrojovom priečinku' : `V priečinku ${folders.sourcePath}`
  return `${where} sa nenašlo žiadne video. Skontroluj zdrojový priečinok v nastaveniach.`
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
