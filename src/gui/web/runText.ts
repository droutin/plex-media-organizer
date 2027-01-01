import type { ConfigDraft } from '../../core/configFields.ts'
import { logMode } from '../../core/logMode.ts'
import type { UnfinishedRun } from '../../core/unfinishedRun.ts'
import type { ControlState } from '../../core/runControl.ts'
import type { PlanItem } from '../../core/planItems.ts'
import type { PlanAction, PlanStatus } from '../../core/types.ts'
import { canExclude, countVideos, isVideoItem } from '../../core/planSummary.ts'
import type { ActiveRun, PlanPlace, PlanRowView, PreparedSlot, WaitingRun } from '../protocol.ts'
import { RUNNING_STEP_LABELS, STATUS_LABELS } from './labels.ts'
import type { PlanProgress } from './planState.ts'
import type { PlanColumn } from './planView.ts'
import type { RunOutcome, RunState } from './runState.ts'

type Steps = PlanItem['steps']

/** What a run works on: the plan of a page, or `audio` for a change of audio tracks, which has no plan. */
export type RunSlot = PlanPlace['slot']

export const AUDIO_UNDO_REASON = 'Zmena zvukových stôp sa nedá vrátiť.'

/** What a confirm dialog adds while another operation goes on or waits. */
export const QUEUE_NOTE = 'Beží iná operácia, táto počká v poradí.'

/** Why a button that makes or drops a plan is disabled. */
export const PLAN_LOCKED_REASON = 'Najprv musia skončiť operácie, ktoré bežia alebo čakajú v poradí.'

/** What the page of a run in the queue says about it. */
export function waitingText(state: WaitingRun['state']): string {
  switch (state.kind) {
    case 'waiting':
      return 'Čaká v poradí.'
    case 'starting':
      return 'Overuje sa pred spustením.'
    case 'failed':
      return state.reason
  }
}

export function isItemExcluded(item: PlanItem, excludedKeys: ReadonlySet<string>): boolean {
  return excludedKeys.has(item.key)
}

/** What leaving an item out of a run over the plan in `slot` means. */
export function leftOutSentence(kind: PlanItem['kind'], slot: PreparedSlot): string {
  if (kind !== 'video') return 'Vynechané z behu. Kroky tejto položky sa nespravia.'
  switch (slot) {
    case 'inbox':
      return 'Vynechané z behu. Video ostane v zdrojovom priečinku a nič sa doň nezapíše.'
    case 'library':
      return 'Vynechané z behu. Do videa sa nič nezapíše.'
  }
}

/** Planned steps of the items still in the run, summed per step, in first-seen order. */
export function countPlannedSteps(items: readonly PlanItem[], excludedKeys: ReadonlySet<string>): Steps {
  const totals = new Map<Steps[number]['action'], number>()
  for (const item of items) {
    if (isItemExcluded(item, excludedKeys)) continue
    for (const step of item.steps) totals.set(step.action, (totals.get(step.action) ?? 0) + step.count)
  }
  return [...totals].map(([action, count]) => ({ action, count }))
}

export function planningProgress(
  progress: PlanProgress,
  control: ControlState,
): {
  label: string
  /** How far the lookup is. */
  detail: string
  /** Unchanged by progress, so a screen reader does not repeat it with every title. */
  announcement: string
  bar: { value: number; max: number } | null
} {
  const paused = control === 'paused' ? 'Príprava je pozastavená' : null
  if (progress === null) {
    const label = paused ?? 'Prechádzam zdrojový priečinok…'
    return { label, detail: 'Súbory sa zatiaľ nemenia.', announcement: label, bar: null }
  }
  return {
    label: paused ?? 'Hľadám názvy na TMDb',
    detail: `${outOfLabel(progress.done, progress.total, 'video')}. Súbory sa zatiaľ nemenia.`,
    announcement: paused ?? 'Hľadám názvy na TMDb…',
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
    case 'checking':
      return plain(name, 'Kontrolujem nové video…')
    case 'replacing':
      return plain(name, 'Nahrádzam pôvodné video…')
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

/** The result of an apply run in one line. */
export function runResult(outcome: Extract<RunOutcome, { kind: 'apply' }>, slot: RunSlot): { text: string; hasProblem: boolean } {
  const hasProblem = outcome.summary.some(([status]) => status === 'Failed')
  if (!outcome.cancelled) return { text: outcomeSentence(outcome.summary), hasProblem }
  const parts = [`Zrušené. Hotové videá: ${outcome.finishedVideos}, nezačaté: ${outcome.remainingVideos}.`]
  if (slot === 'inbox' && outcome.remainingVideos > 0) parts.push('Nezačaté videá ostali v zdrojovom priečinku.')
  if (hasProblem) parts.push('Niektoré kroky zlyhali.')
  return { text: parts.join(' '), hasProblem }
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

function rowFileName(row: PlanRowView): string {
  return fileName(row.destination || row.source)
}

export function itemCountLabel(count: number): string {
  return plural(count, 'položka', 'položky', 'položiek')
}

export function videoCountLabel(count: number): string {
  return plural(count, 'video', 'videá', 'videí')
}

/** "6 z 12 videí", "2 zo 4 titulov". */
export function outOfLabel(done: number, total: number, noun: 'video' | 'title'): string {
  const [one, many] = noun === 'video' ? ['videa', 'videí'] : ['titulu', 'titulov']
  return `${ofText(done, total)} ${total === 1 ? one : many}`
}

// Slovak says "zo" when the spoken number starts with s or š: štyri, šesť, sedem, štrnásť, sto, štyridsať.
function startsWithSibilant(count: number): boolean {
  if (count >= 1000) return count >= 2000 && startsWithSibilant(Math.floor(count / 1000))
  if (count >= 100 && count < 200) return true
  if (count >= 10 && count < 20) return [14, 16, 17].includes(count)
  return [4, 6, 7].includes(Number(String(count)[0]))
}

export function organizeLabel(videos: number): string {
  return videos === 0 ? 'Usporiadať' : `Usporiadať ${videoCountLabel(videos)}`
}

export function writeLabel(videos: number): string {
  return videos === 0 ? 'Zapísať' : `Zapísať ${videoCountLabel(videos)}`
}

/** The line under the page title before a run; `sourcePath` is null until the settings arrive. */
export function planSubtitle(plan: { videos: number; sourcePath: string | null; leftOut: number; review: number }): string {
  const parts = [`${videoCountLabel(plan.videos)} v ${plan.sourcePath ?? 'zdrojovom priečinku'}`]
  if (plan.leftOut > 0) parts.push(`${plan.leftOut} ${leftOutWord(plan.leftOut)}`)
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

const LIBRARY_RUN_SUBTITLES: Record<RunStatus, string> = {
  running: 'Zápis prebieha',
  paused: 'Zápis je pozastavený',
  stopping: 'Zápis sa zastavuje',
  done: 'Zápis je hotový',
  stopped: 'Zápis je zastavený',
  failed: 'Zápis skončil s chybou',
}

/** The line under the page title during and after a run. */
export function runSubtitle(status: RunStatus, slot: PreparedSlot): string {
  switch (slot) {
    case 'inbox':
      return RUN_STATUS_TEXTS[status].subtitle
    case 'library':
      return LIBRARY_RUN_SUBTITLES[status]
  }
}

export const RUN_TITLES: Record<RunSlot, string> = {
  inbox: 'Usporiadať videá',
  library: 'Zapísať metadáta',
  unmatched: 'Priradiť video',
  audio: 'Zmeniť zvukové stopy',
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

/** The keys of the items a run over the ticked ones leaves out. */
export function unselectedKeys(items: readonly PlanItem[], selected: ReadonlySet<string>): Set<string> {
  return new Set(items.filter((item) => canExclude(item) && !selected.has(item.key)).map((item) => item.key))
}

/** What the confirm dialog of a run over the ticked items says; a regenerate run adds {@link overwriteSentence}. */
export function confirmText(
  items: readonly PlanItem[],
  selected: ReadonlySet<string>,
  removesEmptyFolders: boolean,
): { text: string; note: string } {
  const steps = countPlannedSteps(items, unselectedKeys(items, selected))
  const count = (...actions: PlanAction[]) => steps.filter((step) => actions.includes(step.action)).reduce((sum, step) => sum + step.count, 0)
  const { leftOut, review } = countVideos(items, selected)
  return {
    text: [
      movedSentence(count('Move', 'MoveUnmatched'), count('MoveSidecar')),
      writtenSentence(count('WriteTags'), count('WriteNfo'), count('SaveArtwork')),
      removesEmptyFolders ? 'Odstránia sa aj prázdne priečinky.' : '',
    ]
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
  const verb = isFew(first[0]) ? 'Presunú' : 'Presunie'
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
  const verb = tags > 0 || isFew(first) ? 'Zapíšu' : 'Zapíše'
  return `${verb} sa ${joined(texts)}.`
}

function waitingSentence(leftOut: number, review: number): string {
  const videos = (count: number) => (count === 1 ? 'Jedno video' : videoCountLabel(count))
  const parts: string[] = []
  if (leftOut > 0) {
    const what = leftOut === 1 ? 'je vynechané' : isFew(leftOut) ? 'sú vynechané' : 'je vynechaných'
    parts.push(`${videos(leftOut)} ${what}`)
  }
  if (review > 0) parts.push(`${leftOut > 0 ? counted(review) : videos(review)} ${isFew(review) ? 'čakajú' : 'čaká'} na kontrolu`)
  return parts.length === 0 ? '' : `${parts.join(', ')}.`
}

function counted(count: number): string {
  return count === 1 ? 'jedno' : String(count)
}

function leftOutWord(count: number): string {
  return count >= 5 ? 'vynechaných' : 'vynechané'
}

function joined(texts: readonly string[]): string {
  return texts.length < 2 ? texts.join('') : `${texts.slice(0, -1).join(', ')} a ${texts.at(-1)}`
}

function plural(count: number, one: string, few: string, many: string): string {
  if (count === 1) return `1 ${one}`
  return `${count} ${isFew(count) ? few : many}`
}

export function isFew(count: number): boolean {
  return count >= 2 && count <= 4
}

export function isSameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString()
}

function dateText(at: Date): string {
  return `${at.getDate()}. ${at.getMonth() + 1}. ${at.getFullYear()}`
}

export function timeText(at: Date): string {
  return `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`
}

export function fileCountLabel(count: number): string {
  return plural(count, 'súbor', 'súbory', 'súborov')
}

/** What a regenerate run warns about: the NFO and image files it writes replace existing ones, after a backup. */
export function overwriteSentence(steps: Steps): string {
  const files = steps.filter((step) => step.action === 'WriteNfo' || step.action === 'SaveArtwork').reduce((sum, step) => sum + step.count, 0)
  if (files === 0) return ''
  const verb = isFew(files) ? 'Zapíšu' : 'Zapíše'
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
  const undoText = logMode(run.logPath) === 'Audio' ? `. ${AUDIO_UNDO_REASON}` : ' a dajú sa vrátiť v Procesoch.'
  const what =
    run.kind === 'undo'
      ? `Vrátenie behu z logu ${run.logPath} začaté ${time} nedobehlo. Časť súborov už môže byť vrátená, pred ďalším pokusom skontroluj knižnicu.`
      : `Beh ${run.label} z ${time} nedobehol. Kroky, ktoré stihol, sú v logu ${run.logPath}${undoText}`
  return `${what} Podrobnosti sú v ${errorsLogPath}.`
}

export interface QuitDialog {
  title: string
  text: string
  confirmLabel: string
}

/** The question asked before quitting cuts a run short or drops the `waiting` ones; null when it does neither. */
export function quitDialogText(activeRun: ActiveRun | null, waiting: number): QuitDialog | null {
  const dropped = waiting === 0 ? '' : `Čakajúce operácie sa nezačnú: ${waiting}.`
  const cut = cutShortText(activeRun)
  if (cut !== null) return { title: 'Ukončiť program počas behu?', text: [cut, dropped].filter(Boolean).join(' '), confirmLabel: 'Dokončiť a ukončiť' }
  return dropped === '' ? null : { title: 'Ukončiť program?', text: dropped, confirmLabel: 'Ukončiť' }
}

/** Says where the plan of the source folder looked; `folders` is null until the settings arrive. */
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

/** The title of a video, an episode as "The Mentalist S01E11". */
export function videoName({ title, episode }: PlanItem): string {
  if (episode === null) return title
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${showName(episode.show)} S${pad(episode.season)}E${pad(episode.episode)}`
}

/** Why a video waits for a look; one with no planned step stays where it is. */
export function reviewSentence(item: PlanItem): string {
  const name = videoName(item)
  return canExclude(item) ? `${name}: ${item.reason}` : `${name} sa nepresunie. ${item.reason}`
}

/** A count of one plan column: a video is moved, tagged and gets other audio tracks, the other columns write files. */
export function columnCountLabel(column: PlanColumn, count: number): string {
  return column === 'move' || column === 'tags' || column === 'audio' ? videoCountLabel(count) : fileCountLabel(count)
}

export function stoppingText(video: string, slot: RunSlot): string {
  switch (slot) {
    case 'inbox':
      return `Dokončí sa ešte ${video}. Ostatné videá ostanú v zdrojovom priečinku.`
    case 'library':
      return `Dokončí sa ešte ${video}. Ostatné videá ostanú bez zmeny a zapísané metadáta ostanú.`
    case 'unmatched':
      return `Dokončí sa ešte ${video}.`
    case 'audio':
      return `Dokončí sa ešte ${video}. Ostatné videá ostanú bez zmeny.`
  }
}

export function stoppedText(finished: number, remaining: number, slot: RunSlot): string {
  const verb = finished === 1 ? 'Hotové je' : isFew(finished) ? 'Hotové sú' : 'Hotových je'
  const done = `${verb} ${videoCountLabel(finished)}.`
  if (remaining === 0) return done
  const [stayed, later] = {
    inbox: ['v zdrojovom priečinku', 'usporiadať'],
    library: ['bez zmeny', 'zapísať'],
    unmatched: ['v priečinku nerozpoznaných', 'priradiť'],
    audio: ['bez zmeny', 'zmeniť'],
  }[slot]
  const rest =
    remaining === 1
      ? `Zvyšné 1 video ostalo ${stayed} a dá sa ${later} neskôr.`
      : `${isFew(remaining) ? `Zvyšné ${remaining} videá ostali` : `Zvyšných ${remaining} ostalo`} ${stayed} a dajú sa ${later} neskôr.`
  return `${done} ${rest}`
}

/** What a finished run left as it was; empty when it left nothing. */
export function leftBehindText(leftOut: number, review: number, slot: RunSlot): string {
  const total = leftOut + review
  if (total === 0) return ''
  const parts = [
    ...(leftOut > 0 ? [`${counted(leftOut)} ${leftOutWord(leftOut)}`] : []),
    ...(review > 0 ? [`${counted(review)} na kontrolu`] : []),
  ]
  const where = { inbox: 'V zdrojovom priečinku', library: 'Bez zmeny', unmatched: 'V priečinku nerozpoznaných', audio: 'Bez zmeny' }[slot]
  return `${where} ${isFew(total) ? 'ostali' : 'ostalo'} ${videoCountLabel(total)}: ${parts.join(', ')}.`
}

/** "2 z 2", "1 zo 4". */
export function ofText(done: number, total: number): string {
  return `${done} ${fromText(total)}`
}

/** "z 2", "zo 4". */
export function fromText(count: number): string {
  return `${startsWithSibilant(count) ? 'zo' : 'z'} ${count}`
}

export function seasonCountLabel(count: number): string {
  return plural(count, 'séria', 'série', 'sérií')
}

/** The line under the title of a library page; `selected` counts videos. */
export function librarySubtitle(tab: 'movies' | 'shows', titles: number, selected: number): string {
  const count =
    tab === 'movies' ? plural(titles, 'film', 'filmy', 'filmov') : plural(titles, 'seriál', 'seriály', 'seriálov')
  if (selected === 0) return count
  const verb = selected === 1 || isFew(selected) ? 'vybrané' : 'vybraných'
  return `${count}, ${verb} ${videoCountLabel(selected)}`
}

/** What filling in the missing files does, over their list in the panel. */
export function missingSentence(writesTags: boolean): string {
  return `Doplniť chýbajúce vytvorí tieto súbory${writesTags ? ' a zapíše tagy' : ''}.`
}

/** The warning over the images of a title; empty when none is missing. */
export function missingImagesSentence(images: ReadonlyArray<{ noun: string; image: { fileName: string; present: boolean } }>): string {
  const missing = images.filter(({ image }) => !image.present)
  const [first] = missing
  if (first === undefined) return ''
  if (missing.length === 1) return `Chýba ${first.noun} ${first.image.fileName}. Stiahne ho Doplniť chýbajúce.`
  return `Chýbajú obrázky ${joined(missing.map(({ image }) => image.fileName))}. Stiahne ich Doplniť chýbajúce.`
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}

/** What a quit does to the run that goes on; null when it stops no work on disk. */
function cutShortText(activeRun: ActiveRun | null): string | null {
  if (activeRun === null) return null
  switch (activeRun.kind) {
    case 'planning':
      return null
    case 'applying':
      switch (activeRun.slot) {
        case 'inbox':
          return 'Rozpracované video sa dokončí. Ostatné videá ostanú na pôvodnom mieste a hotové sa nevrátia.'
        case 'library':
          return 'Rozpracované video sa dokončí. Ostatné videá ostanú bez zmeny a zapísané metadata ostanú.'
        case 'unmatched':
          return 'Priraďované video sa dokončí a ostane v knižnici.'
        case 'audio':
          return 'Rozpracované video sa dokončí. Ostatné videá ostanú bez zmeny.'
      }
    case 'undoing':
      return 'Rozpracovaný krok sa dokončí. Ostatné kroky sa nevrátia a hotové ostanú vrátené.'
  }
}
