import type { Assignment, TmdbTitle } from '../../core/assignPlan.ts'
import type { ConfigDraft } from '../../core/configFields.ts'
import type { UnmatchedNode } from '../../core/library/libraryTypes.ts'
import { isVideoItem } from '../../core/planSummary.ts'
import type { AssignPreview } from '../protocol.ts'
import type { NoticeProps } from './components/Notice.tsx'
import { STEP_LABELS } from './labels.ts'
import { fileCountLabel, fileName, isFew, videoName } from './runText.ts'
import type { RunControls } from './useRun.ts'

export type AssignKind = Assignment['media']['kind']

/** Why there is no answer; `off` is mended in the settings, `failed` is TMDb not answering, `other` is any other failure. */
export interface AssignFailure {
  kind: 'off' | 'failed' | 'other'
  message: string
}

/** What the user has chosen for one unrecognized video and what TMDb and the server answered so far. */
export interface AssignState {
  kind: AssignKind
  query: string
  search: { kind: 'idle' } | { kind: 'searching' } | { kind: 'found'; titles: TmdbTitle[] } | AssignFailure
  /** Number of the newest search; an answer to an older one is dropped. */
  searchRound: number
  chosen: TmdbTitle | null
  season: string
  episode: string
  preview: { kind: 'none' } | { kind: 'loading' } | { kind: 'answered'; answer: AssignPreview } | AssignFailure
  /** Number of the newest preview; an answer to an older one is dropped. */
  previewRound: number
}

export type AssignAction =
  | { type: 'kindChanged'; kind: AssignKind }
  | { type: 'queryChanged'; query: string }
  | { type: 'titlesFound'; round: number; titles: TmdbTitle[] }
  | { type: 'searchFailed'; round: number; failure: AssignFailure }
  | { type: 'titleChosen'; title: TmdbTitle }
  | { type: 'seasonChanged'; text: string }
  | { type: 'episodeChanged'; text: string }
  | { type: 'previewed'; round: number; preview: AssignPreview }
  | { type: 'previewFailed'; round: number; failure: AssignFailure }
  /** The server may have dropped the preview or got new settings, or the user tries again. */
  | { type: 'refreshed' }

export const MOVE_LABELS: Record<AssignKind, string> = { movie: 'Presunúť do Filmov', episode: 'Presunúť do Seriálov' }

export const STAYED_TITLE = 'Video sa nepresunulo'
export const UNSEEN_TITLE = 'Beh medzitým skončil'
export const PROBLEMS_TEXT = 'Niektoré kroky sa nepodarili.'

const LIBRARY_PLACES = { movies: 'vo Filmoch', shows: 'v Seriáloch' }

export function initialAssign(titleGuess: string): AssignState {
  return searchedAgain({
    kind: 'movie',
    query: titleGuess,
    search: { kind: 'idle' },
    searchRound: 0,
    chosen: null,
    season: '1',
    episode: '',
    preview: { kind: 'none' },
    previewRound: 0,
  })
}

export function assignReducer(state: AssignState, action: AssignAction): AssignState {
  switch (action.type) {
    case 'kindChanged':
      return action.kind === state.kind ? state : searchedAgain({ ...state, kind: action.kind })
    case 'queryChanged':
      return searchedAgain({ ...state, query: action.query })
    case 'titlesFound':
      return action.round === state.searchRound ? { ...state, search: { kind: 'found', titles: action.titles } } : state
    case 'searchFailed':
      return action.round === state.searchRound ? { ...state, search: action.failure } : state
    case 'titleChosen':
      return isUsable(state.kind, action.title) ? previewedAgain({ ...state, chosen: action.title }) : state
    case 'seasonChanged':
      return previewedAgain({ ...state, season: action.text })
    case 'episodeChanged':
      return previewedAgain({ ...state, episode: action.text })
    case 'previewed':
      return action.round === state.previewRound ? { ...state, preview: { kind: 'answered', answer: action.preview } } : state
    case 'previewFailed':
      return action.round === state.previewRound ? { ...state, preview: action.failure } : state
    case 'refreshed':
      return 'message' in state.search ? searchedAgain(state) : previewedAgain(state)
  }
}

/** What the preview is asked for; null until the choice is complete. */
export function mediaOf({ kind, query, chosen, season, episode }: AssignState): Assignment['media'] | null {
  if (chosen === null) return null
  switch (kind) {
    case 'movie':
      return { kind, tmdbId: chosen.id }
    case 'episode': {
      const numbers = { season: seasonNumber(season), episode: episodeNumber(episode) }
      if (numbers.season === null || numbers.episode === null) return null
      return { kind, tmdbId: chosen.id, season: numbers.season, episode: numbers.episode, query: query.trim() }
    }
  }
}

/** Whether the video can be moved now; the reason is null when {@link nextStepHint} or an error in the panel says it. */
export function moveDecision({ preview }: AssignState): { kind: 'allowed'; previewId: string } | { kind: 'blocked'; reason: string | null } {
  if (preview.kind !== 'answered' || preview.answer.kind !== 'ready') return { kind: 'blocked', reason: null }
  const { previewId, destination, conflicts } = preview.answer
  if (conflicts.includes(destination)) {
    return { kind: 'blocked', reason: 'Cieľový súbor už existuje. Nič sa neprepíše, preto sa video nedá presunúť.' }
  }
  return { kind: 'allowed', previewId }
}

/** What is missing before the preview; null when it is there or a notice says what went wrong. */
export function nextStepHint(state: AssignState): string | null {
  const isMovie = state.kind === 'movie'
  switch (state.search.kind) {
    case 'idle':
      return isMovie ? 'Napíš názov filmu.' : 'Napíš názov seriálu.'
    case 'searching':
      return 'Hľadám na TMDb…'
    case 'off':
    case 'failed':
    case 'other':
      return null
    case 'found':
      break
  }
  if (state.search.titles.length === 0) return null
  if (state.chosen === null) return `Vyber správny ${isMovie ? 'film' : 'seriál'}. Potom uvidíš, kam sa súbor presunie.`
  if (mediaOf(state) === null) return 'Zadaj sériu a epizódu. Potom uvidíš, kam sa súbor presunie.'
  return state.preview.kind === 'loading' ? 'Pripravujem náhľad…' : null
}

export interface TitleRow {
  title: TmdbTitle
  text: string
  isChosen: boolean
  isDisabled: boolean
}

/** The titles TMDb found; same-named shows differ by their original title. */
export function titleRows({ kind, search, chosen }: AssignState): TitleRow[] {
  if (search.kind !== 'found') return []
  return search.titles.map((title) => {
    const isDisabled = !isUsable(kind, title)
    const { originalTitle, year } = title
    const parts = [kind === 'movie' ? 'Film' : 'Seriál']
    if (year !== null) parts.push(String(year))
    if (isDisabled) parts.push('TMDb nemá rok')
    if (originalTitle !== null && originalTitle !== title.title) parts.push(`pôvodný názov ${originalTitle}`)
    return { title, text: parts.join(', '), isChosen: title.id === chosen?.id, isDisabled }
  })
}

export interface NumberFieldNote {
  text: string
  isError: boolean
}

/** The lines under the season and the episode field. */
export function numberFields({ season, episode, preview }: AssignState): Record<'season' | 'episode', NumberFieldNote | null> {
  const answer = preview.kind === 'answered' ? preview.answer : null
  const error = (text: string): NumberFieldNote => ({ text, isError: true })
  const known = (text: string | null): NumberFieldNote | null => (text === null ? null : { text, isError: false })
  const isWrong = (text: string, read: (text: string) => number | null) => text.trim() !== '' && read(text) === null
  const notes = {
    season: isWrong(season, seasonNumber) ? error('Zadaj celé číslo od 0.') : null,
    episode: isWrong(episode, episodeNumber) ? error('Zadaj celé číslo od 1.') : null,
  }
  switch (answer?.kind) {
    case 'ready':
      return { season: known(answer.episodeCount === null ? null : episodeCountLabel(answer.episodeCount)), episode: known(answer.episodeName) }
    case 'noSeason':
      return { ...notes, season: error('Túto sériu TMDb nemá.') }
    case 'noEpisode':
      return { ...notes, episode: error(`Táto epizóda v sérii nie je. Počet epizód podľa TMDb: ${answer.episodeCount}.`) }
    case 'notFound':
    case 'noYear':
    case undefined:
      return notes
  }
}

/** Why the chosen title cannot be used; null when it can, or when a number field says why not. */
export function refusalText(answer: AssignPreview): string | null {
  switch (answer.kind) {
    case 'notFound':
      return 'Tento titul už na TMDb nie je. Vyber iný.'
    case 'noYear':
      return 'TMDb nemá rok tohto filmu, preto sa nedá zaradiť. Vyber iný.'
    case 'ready':
    case 'noSeason':
    case 'noEpisode':
      return null
  }
}

/** Files beside the video that stay because their target is taken; null when all of them move. */
export function keptFilesText({ conflicts, destination }: Extract<AssignPreview, { kind: 'ready' }>): string | null {
  const names = conflicts.filter((path) => path !== destination).map(fileName)
  if (names.length === 0) return null
  if (names.length === 1) return `V cieli už je ${names[0]}. Súbor pri videu preto ostane na mieste.`
  return `V cieli už sú ${listed(names)}. Tieto súbory pri videu preto ostanú na mieste.`
}

/** What moves and is written with the video; `config` is null until the settings arrive. */
export function previewNote(config: Pick<ConfigDraft, 'writeFileTags' | 'writeNfo' | 'downloadArtwork'> | null, companions: number): string {
  const sentences: string[] = []
  if (companions > 0) sentences.push(`S videom sa ${isFew(companions) ? 'presunú' : 'presunie'} aj ${fileCountLabel(companions)}.`)
  const written = [...(config?.writeFileTags ? ['tagy'] : []), ...(config?.writeNfo ? ['NFO'] : []), ...(config?.downloadArtwork ? ['obrázky'] : [])]
  if (written.length > 0) {
    const names = listed(written)
    const isOnlyNfo = written.length === 1 && config?.writeNfo
    sentences.push(`${names.charAt(0).toUpperCase()}${names.slice(1)} sa ${isOnlyNfo ? 'doplní' : 'doplnia'} hneď.`)
  }
  sentences.push('Presun sa dá vrátiť v Procesoch.')
  return sentences.join(' ')
}

/** Why the video is among the unrecognized ones; `config` is null until the settings arrive. */
export function unmatchedReasonText(reason: UnmatchedNode['reason'], config: Pick<ConfigDraft, 'sourcePath' | 'contentType'> | null): string {
  switch (reason) {
    case 'noPattern':
      return 'V názve nie je rok ani číslo epizódy, preto sa video nedá bezpečne zaradiť.'
    case 'recognized':
      return `Názov už rok alebo číslo epizódy má. Presuň súbor späť do ${sourceFolderText(config)} a zaradí sa sám.`
    case 'otherType':
      break
  }
  switch (config?.contentType) {
    case 'Movies':
      return 'Názov vyzerá ako epizóda, ale v nastaveniach je Typ obsahu Iba filmy.'
    case 'TV':
      return 'Názov vyzerá ako film, ale v nastaveniach je Typ obsahu Iba seriály.'
    // the settings have changed since the scan, or are not here yet
    case 'Auto':
    case undefined:
      return 'Typ obsahu v nastaveniach takéto videá vynecháva.'
  }
}

export function sourceFolderText(config: Pick<ConfigDraft, 'sourcePath'> | null): string {
  return config?.sourcePath || 'zdrojového priečinka'
}

/** How the assignment of a video ended. */
export type AssignResult =
  | { kind: 'moved'; name: string; source: string; destination: string; /** Steps after the move that failed or were refused. */ problems: string[] }
  | { kind: 'stayed'; name: string; source: string; reason: string }
  /** The run ended before the page could join it. */
  | { kind: 'unseen' }

/** Null while the run goes on. */
export function assignResult({ state, hasEndedUnseen }: Pick<RunControls, 'state' | 'hasEndedUnseen'>): AssignResult | null {
  if (hasEndedUnseen) return { kind: 'unseen' }
  if (state.outcome === null) return null
  const video = state.items.find(isVideoItem)
  if (video === undefined) return { kind: 'unseen' }
  const rows = state.itemRows.filter((entry) => !entry.isLeftOut).map((entry) => entry.row)
  const move = rows.find((row) => row.action === 'Move')
  const name = videoName(video)
  if (move?.status !== 'Moved') {
    return { kind: 'stayed', name, source: video.key, reason: move?.reason || 'Beh sa zastavil skôr, ako sa video presunulo.' }
  }
  const failed = rows.filter((row) => row.status === 'Failed' || row.status === 'Conflict')
  const problems = [...new Set(failed.map((row) => `${STEP_LABELS[row.action]}: ${row.reason}`))]
  return { kind: 'moved', name, source: move.source, destination: move.destination, problems }
}

/**
 * Where the page shows the run of the video `source` (null while unknown) when the panel belongs to the video `openedId`:
 * the run does not take the panel from another video, so its result waits in a notice until it is opened.
 */
export function assignRunView(source: string | null, openedId: string | null, result: AssignResult | null): 'panel' | 'notice' | 'hidden' {
  if (openedId === null || openedId === source) return 'panel'
  return result === null ? 'hidden' : 'notice'
}

/** The result of a run that has no panel, in one line; `source` names the video when the result does not. */
export function assignNotice(result: AssignResult, tab: keyof typeof LIBRARY_PLACES, source: string | null): { tone: NoticeProps['tone']; text: string } {
  switch (result.kind) {
    case 'moved':
      return result.problems.length === 0
        ? { tone: 'success', text: filedText(result.name, tab) }
        : { tone: 'warning', text: `${filedText(result.name, tab)} ${PROBLEMS_TEXT}` }
    case 'stayed':
      return { tone: 'danger', text: `${STAYED_TITLE}: ${result.name}.` }
    case 'unseen':
      return { tone: 'info', text: source === null ? `${UNSEEN_TITLE}.` : `${UNSEEN_TITLE}: ${fileName(source)}.` }
  }
}

export function filedText(name: string, tab: keyof typeof LIBRARY_PLACES): string {
  return `${name} je ${LIBRARY_PLACES[tab]}.`
}

/** The folder a file lies in. */
export function parentFolder(path: string): string {
  return path.slice(0, -fileName(path).length - 1)
}

function searchedAgain(state: AssignState): AssignState {
  return previewedAgain({
    ...state,
    chosen: null,
    search: { kind: state.query.trim() === '' ? 'idle' : 'searching' },
    searchRound: state.searchRound + 1,
  })
}

function previewedAgain(state: AssignState): AssignState {
  return { ...state, preview: { kind: mediaOf(state) === null ? 'none' : 'loading' }, previewRound: state.previewRound + 1 }
}

// a movie's folder is named by its year
function isUsable(kind: AssignKind, title: TmdbTitle): boolean {
  return kind === 'episode' || title.year !== null
}

// season 0 holds the specials
function seasonNumber(text: string): number | null {
  return wholeNumber(text, 0)
}

function episodeNumber(text: string): number | null {
  return wholeNumber(text, 1)
}

function wholeNumber(text: string, min: number): number | null {
  const value = /^\d+$/.test(text.trim()) ? Number(text) : NaN
  return value >= min && Number.isSafeInteger(value) ? value : null
}

function episodeCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'epizóda' : isFew(count) ? 'epizódy' : 'epizód'}`
}

function listed(texts: readonly string[]): string {
  return new Intl.ListFormat('sk', { type: 'conjunction' }).format(texts)
}
