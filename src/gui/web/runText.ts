import type { ConfigDraft } from '../../core/configFields.ts'
import type { UnfinishedRun } from '../../core/unfinishedRun.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus } from '../../core/types.ts'
import { VIDEO_EXTENSIONS } from '../../core/videoFiles.ts'
import type { ActiveRun, PlanRowView, PlanSlot } from '../protocol.ts'
import { RUNNING_STEP_LABELS, STATUS_LABELS, STEP_LABELS } from './labels.ts'
import type { PlanProgress } from './planState.ts'
import type { PlanColumn } from './planView.ts'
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

/** Whether the item counts as a video; folders and shared files do not. */
export function isVideoItem(item: PlanItem): boolean {
  if (item.kind === 'video' || item.steps.some((step) => step.action === 'MoveUnmatched')) return true
  const extension = item.from.slice(item.from.lastIndexOf('.')).toLowerCase()
  return item.kind === 'other' && item.status === 'NeedsReview' && VIDEO_EXTENSIONS.has(extension)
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

/** The steps of one item, with a count only where a step repeats (its artwork). */
export function stepsSentence(steps: Steps): string {
  return steps
    .map((step) => (step.count === 1 ? STEP_LABELS[step.action] : `${STEP_LABELS[step.action]} ${step.count}`))
    .join(' · ')
}

export function planningProgress(progress: PlanProgress): {
  label: string
  /** How far the lookup is. */
  detail: string
  /** Unchanged by progress, so a screen reader does not repeat it with every title. */
  announcement: string
  bar: { value: number; max: number } | null
} {
  if (progress === null) {
    const label = 'Prechádzam zdrojový priečinok…'
    return { label, detail: 'Súbory sa zatiaľ nemenia.', announcement: label, bar: null }
  }
  return {
    label: 'Hľadám názvy na TMDb',
    detail: `${outOfLabel(progress.done, progress.total, 'video')}. Súbory sa zatiaľ nemenia.`,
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

export function videoCountLabel(count: number): string {
  if (count === 1) return '1 video'
  if (count >= 2 && count <= 4) return `${count} videá`
  return `${count} videí`
}

/** "6 z 12 videí", "2 zo 4 titulov". */
export function outOfLabel(done: number, total: number, noun: 'video' | 'title'): string {
  const [one, many] = noun === 'video' ? ['videa', 'videí'] : ['titulu', 'titulov']
  return `${done} ${startsWithSibilant(total) ? 'zo' : 'z'} ${total} ${total === 1 ? one : many}`
}

// Slovak says "zo" when the spoken number starts with s or š: štyri, šesť, sedem, štrnásť, sto, štyridsať.
function startsWithSibilant(count: number): boolean {
  if (count >= 1000) return count >= 2000 && startsWithSibilant(Math.floor(count / 1000))
  if (count >= 100 && count < 200) return true
  if (count >= 10 && count < 20) return [14, 16, 17].includes(count)
  return [4, 6, 7].includes(Number(String(count)[0]))
}

export function organizeLabel(videos: number): string {
  return `Usporiadať ${videoCountLabel(videos)}`
}

/** The line under the page title before a run; `sourcePath` is null until the settings arrive. */
export function planSubtitle(plan: { videos: number; sourcePath: string | null; leftOut: number; review: number }): string {
  const parts = [`${videoCountLabel(plan.videos)} v ${plan.sourcePath ?? 'zdrojovom priečinku'}`]
  if (plan.leftOut > 0) parts.push(`${plan.leftOut} ${plan.leftOut >= 5 ? 'vynechaných' : 'vynechané'}`)
  if (plan.review > 0) parts.push(`${plan.review} na kontrolu`)
  return parts.join(', ')
}

export type RunStatus = 'running' | 'paused' | 'stopping' | 'done' | 'stopped' | 'failed'

export const RUN_STATUS_TEXTS: Record<RunStatus, { label: string; subtitle: string }> = {
  running: { label: 'Prebieha', subtitle: 'Usporiadanie prebieha' },
  paused: { label: 'Pozastavené', subtitle: 'Usporiadanie je pozastavené' },
  stopping: { label: 'Zastavuje sa', subtitle: 'Usporiadanie sa zastavuje' },
  done: { label: 'Hotové', subtitle: 'Usporiadanie je hotové' },
  stopped: { label: 'Zastavené', subtitle: 'Usporiadanie je zastavené' },
  failed: { label: 'Hotové s chybou', subtitle: 'Usporiadanie skončilo s chybou' },
}

export function runStatus(state: RunState): RunStatus {
  switch (runPhase(state)) {
    case 'cancelled':
      return 'stopped'
    case 'done':
      return state.failed.length > 0 ? 'failed' : 'done'
    case 'paused':
      return 'paused'
    case 'running':
      return state.control === 'cancelling' && !state.isFinishing ? 'stopping' : 'running'
  }
}

/** When a run that goes on began, in local time; a day other than `now` shows its date. */
export function startedText(startedAt: string, now: Date): string {
  const start = new Date(startedAt)
  return `Začalo sa ${isSameDay(start, now) ? 'dnes' : dateText(start)} o ${timeText(start)}`
}

/** From when to when a finished run went, in local time. */
export function ranText(startedAt: string, endedAt: string, now: Date): string {
  const start = new Date(startedAt)
  const end = new Date(endedAt)
  if (!isSameDay(start, end)) return `Od ${dateText(start)} ${timeText(start)} do ${dateText(end)} ${timeText(end)}`
  return `${isSameDay(start, now) ? 'Dnes' : dateText(start)} od ${timeText(start)} do ${timeText(end)}`
}

/** The sources a run over the ticked items leaves out. */
export function unselectedSources(items: readonly PlanItem[], selected: ReadonlySet<string>): Set<string> {
  return new Set(items.filter((item) => canExclude(item) && !selected.has(item.key)).flatMap((item) => item.sources))
}

/** The videos of a plan: all, those a run takes, those unticked and those that wait for a look. */
export function countVideos(
  items: readonly PlanItem[],
  selected: ReadonlySet<string>,
): { videos: number; taken: number; leftOut: number; review: number } {
  const videos = items.filter(isVideoItem)
  const movable = videos.filter(canExclude)
  const taken = movable.filter((item) => selected.has(item.key)).length
  const review = videos.filter((item) => !canExclude(item) && (item.status === 'NeedsReview' || item.status === 'Conflict')).length
  return { videos: videos.length, taken, leftOut: movable.length - taken, review }
}

/** What the confirm dialog of a run over the ticked items says; a regenerate run adds {@link overwriteSentence}. */
export function confirmText(items: readonly PlanItem[], selected: ReadonlySet<string>): { text: string; note: string } {
  const steps = countPlannedSteps(items, unselectedSources(items, selected))
  const count = (...actions: PlanAction[]) => steps.filter((step) => actions.includes(step.action)).reduce((sum, step) => sum + step.count, 0)
  const { leftOut, review } = countVideos(items, selected)
  return {
    text: [movedSentence(count('Move', 'MoveUnmatched'), count('MoveSidecar')), writtenSentence(count('WriteTags'), count('WriteNfo'), count('SaveArtwork'))]
      .filter(Boolean)
      .join(' '),
    note: [waitingSentence(leftOut, review), undoHint(steps)].filter(Boolean).join(' '),
  }
}

function movedSentence(videos: number, subtitles: number): string {
  const parts: Array<[number, string]> = [
    [videos, videoCountLabel(videos)],
    [subtitles, plural(subtitles, 'titulok', 'titulky', 'titulkov')],
  ]
  const present = parts.filter(([count]) => count > 0)
  const [first] = present
  if (first === undefined) return ''
  const verb = first[0] >= 2 && first[0] <= 4 ? 'Presunú' : 'Presunie'
  return `${verb} sa ${joined(present.map(([, text]) => text))}.`
}

function writtenSentence(tags: number, nfo: number, images: number): string {
  const parts: Array<[number, string]> = [
    [nfo, `${fileCountLabel(nfo)} NFO`],
    [images, plural(images, 'obrázok', 'obrázky', 'obrázkov')],
  ]
  const present = parts.filter(([count]) => count > 0)
  const texts = [...(tags > 0 ? ['tagy'] : []), ...present.map(([, text]) => text)]
  if (texts.length === 0) return ''
  const first = present[0]?.[0] ?? 0
  const verb = tags > 0 || (first >= 2 && first <= 4) ? 'Zapíšu' : 'Zapíše'
  return `${verb} sa ${joined(texts)}.`
}

function waitingSentence(leftOut: number, review: number): string {
  const counted = (count: number) => (count === 1 ? 'jedno' : String(count))
  const videos = (count: number) => (count === 1 ? 'Jedno video' : videoCountLabel(count))
  const isFew = (count: number) => count >= 2 && count <= 4
  const parts: string[] = []
  if (leftOut > 0) {
    const what = leftOut === 1 ? 'je vynechané' : isFew(leftOut) ? 'sú vynechané' : 'je vynechaných'
    parts.push(`${videos(leftOut)} ${what}`)
  }
  if (review > 0) parts.push(`${leftOut > 0 ? counted(review) : videos(review)} ${isFew(review) ? 'čakajú' : 'čaká'} na kontrolu`)
  return parts.length === 0 ? '' : `${parts.join(', ')}.`
}

function joined(texts: readonly string[]): string {
  return texts.length < 2 ? texts.join('') : `${texts.slice(0, -1).join(', ')} a ${texts.at(-1)}`
}

function plural(count: number, one: string, few: string, many: string): string {
  if (count === 1) return `1 ${one}`
  return `${count} ${isFew(count) ? few : many}`
}

function isFew(count: number): boolean {
  return count >= 2 && count <= 4
}

function isSameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString()
}

function dateText(at: Date): string {
  return `${at.getDate()}. ${at.getMonth() + 1}. ${at.getFullYear()}`
}

function timeText(at: Date): string {
  return `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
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

/** What an undo in Procesy can take back from the steps this run will do; tags written into files stay. */
export function undoHint(steps: Steps): string {
  const canUndo = steps.some((step) => MOVE_STEPS.has(step.action) || CREATE_STEPS.has(step.action))
  const tags = steps.some((step) => step.action === 'WriteTags')
  if (!canUndo) return tags ? 'Tagy zapísané do súborov sa vrátiť nedajú.' : ''
  return `Beh sa dá vrátiť v Procesoch${tags ? ', tagy zapísané do súborov ostanú' : ''}.`
}

/** The startup notice for a run the last session left unfinished, in local time. */
export function unfinishedRunText(run: UnfinishedRun, errorsLogPath: string): string {
  const at = new Date(run.startedAt)
  const time = `${dateText(at)} ${timeText(at)}`
  // An undo has no log of its own: the log it names is the run being undone, so undoing it again is no remedy.
  const what =
    run.kind === 'undo'
      ? `Vrátenie behu z logu ${run.logPath} začaté ${time} nedobehlo. Časť súborov už môže byť vrátená, pred ďalším pokusom skontroluj knižnicu.`
      : `Beh ${run.label} z ${time} nedobehol. Kroky, ktoré stihol, sú v logu ${run.logPath} a dajú sa vrátiť v Procesoch.`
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

/** The show folder's name without its year. */
export function showName(show: string): string {
  return show.replace(/ \(\d{4}\)$/, '')
}

/** The line under a video's title: the episode's place in its show, or the folder of anything else. */
export function episodeSubtitle({ episode, folder }: Pick<PlanItem, 'episode' | 'folder'>): string {
  if (episode === null) return folder
  const last = episode.episodeEnd === null ? '' : ` až ${episode.episodeEnd}`
  return `${showName(episode.show)}, séria ${episode.season}, epizóda ${episode.episode}${last}`
}

/** Why a video waits for a look; one with no planned step stays where it is. */
export function reviewSentence(item: PlanItem): string {
  const { episode } = item
  const pad = (value: number) => String(value).padStart(2, '0')
  const name = episode === null ? item.title : `${showName(episode.show)} S${pad(episode.season)}E${pad(episode.episode)}`
  return canExclude(item) ? `${name}: ${item.reason}` : `${name} sa nepresunie. ${item.reason}`
}

/** A count of one plan column: a video is moved and tagged, the other columns write files. */
export function columnCountLabel(column: PlanColumn, count: number): string {
  return column === 'move' || column === 'tags' ? videoCountLabel(count) : fileCountLabel(count)
}

export function stoppingText(video: string): string {
  return `Dokončí sa ešte ${video}. Ostatné videá ostanú v Not Sorted.`
}

export function stoppedText(finished: number, remaining: number): string {
  const verb = finished === 1 ? 'Hotové je' : isFew(finished) ? 'Hotové sú' : 'Hotových je'
  const done = `${verb} ${videoCountLabel(finished)}.`
  if (remaining === 0) return done
  const rest =
    remaining === 1
      ? 'Zvyšné 1 video ostalo v Not Sorted a dá sa usporiadať neskôr.'
      : `${isFew(remaining) ? `Zvyšné ${remaining} videá ostali` : `Zvyšných ${remaining} ostalo`} v Not Sorted a dajú sa usporiadať neskôr.`
  return `${done} ${rest}`
}

/** What a finished run left in Not Sorted; empty when it left nothing. */
export function leftBehindText(leftOut: number, review: number): string {
  const total = leftOut + review
  if (total === 0) return ''
  const counted = (count: number) => (count === 1 ? 'jedno' : String(count))
  const parts = [
    ...(leftOut > 0 ? [`${counted(leftOut)} ${leftOut >= 5 ? 'vynechaných' : 'vynechané'}`] : []),
    ...(review > 0 ? [`${counted(review)} na kontrolu`] : []),
  ]
  return `V Not Sorted ${isFew(total) ? 'ostali' : 'ostalo'} ${videoCountLabel(total)}: ${parts.join(', ')}.`
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}
