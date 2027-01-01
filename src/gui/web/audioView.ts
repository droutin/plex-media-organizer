import {
  audioEditProblem,
  languageName,
  mainTrackAfter,
  mainTrackOf,
  trackDescription,
  trackKey,
  trackLabel,
  type AudioEdit,
  type AudioTrack,
} from '../../core/audioTracks.ts'
import type { TagNotice } from './libraryTags.ts'
import { fileName, fromText, isFew, outOfLabel, videoCountLabel } from './runText.ts'
import type { TagReading } from './tagQueue.ts'

/** The audio tracks of the videos of the panel; `isEditable` is false for MP4, whose tracks can only be looked at. */
export type VideoAudio = Array<{ video: string; isEditable: boolean; tracks: AudioTrack[] }>

/** What the Zvuk tab knows about its videos; nothing can be changed before `ready`. */
export type AudioReadings =
  | { kind: 'reading'; done: number; total: number }
  | { kind: 'busy' }
  | { kind: 'toolMissing' }
  | ReadyAudio

export interface ReadyAudio {
  kind: 'ready'
  videos: VideoAudio
  /** Videos of the panel whose tracks could not be read; they are not among `videos`. */
  unreadable: number
}

/** Changes not saved yet, by {@link AudioCard.key}. */
export interface AudioDraft {
  main: string | null
  removed: ReadonlySet<string>
}

/** One track as the panel shows it, shared by all the videos that have it. */
export interface AudioCard {
  key: string
  name: string
  detail: string
  /** Where the track is the main one once the draft is saved. */
  role: 'main' | 'partly' | 'none'
  pending: 'willBeMain' | 'willBeRemoved' | null
  /** The pending change, else the role; empty when there is neither. */
  statusText: string
  canBeMain: boolean
  canBeRemoved: boolean
  /** Why a track of an editable video cannot be changed here. */
  blockedReason: string | null
}

export interface RemovalConfirm {
  title: string
  text: string
  note: string
  confirmLabel: string
}

type PanelVideo = VideoAudio[number]

interface TrackGroup<Video> {
  key: string
  label: string
  /** The label without the language. */
  description: string
  places: Array<{ video: Video; track: AudioTrack }>
}

interface SettledDraft {
  main: TrackGroup<PanelVideo> | null
  removed: Array<TrackGroup<PanelVideo>>
}

export const EMPTY_DRAFT: AudioDraft = { main: null, removed: new Set() }

const BLOCKED_REASON = 'Vo videu sú dve rovnaké stopy, uprav ich pri jednom videu.'

const AUDIO_BUSY_NOTICE: TagNotice = { tone: 'info', text: 'S týmto videom práve pracuje iná operácia. Stopy sa načítajú po nej.' }

/** `readings` belong to `videos` by their order. */
export function audioReadings(videos: readonly string[], readings: readonly TagReading[]): AudioReadings {
  if (readings.some((reading) => reading.kind === 'busy')) return { kind: 'busy' }
  const pending = readings.filter((reading) => reading.kind === 'reading').length
  if (pending > 0) return { kind: 'reading', done: readings.length - pending, total: readings.length }
  if (readings.some((reading) => reading.kind === 'toolMissing' || (reading.kind === 'ok' && reading.audio === 'toolMissing'))) return { kind: 'toolMissing' }
  const read = videos.flatMap((video, index) => {
    const reading = readings[index]
    if (reading?.kind !== 'ok' || reading.audio === null || reading.audio === 'toolMissing') return []
    return [{ video, isEditable: reading.container === 'MKV', tracks: reading.audio }]
  })
  return { kind: 'ready', videos: read, unreadable: videos.length - read.length }
}

/** What the tab says until the tracks are known; null once they are. */
export function readingsNotice(readings: AudioReadings): TagNotice | null {
  switch (readings.kind) {
    case 'reading':
      return { tone: 'info', text: `Čítam stopy, ${outOfLabel(readings.done, readings.total, 'video')}.` }
    case 'busy':
      return AUDIO_BUSY_NOTICE
    case 'toolMissing':
      return { tone: 'warning', text: 'Na čítanie stôp treba MKVToolNix. Nastav jeho priečinok v Nastaveniach.' }
    case 'ready':
      return null
  }
}

export function audioCards(videos: VideoAudio, draft: AudioDraft): AudioCard[] {
  const groups = trackGroups(videos)
  const { main, removed } = settle(groups, draft)
  return groups.map((group) => {
    const pending = group === main ? 'willBeMain' : removed.includes(group) ? 'willBeRemoved' : null
    const mainPlaces = group.places.filter((place) => isMainIn(place, main))
    const role = mainPlaces.length === 0 ? 'none' : mainPlaces.length === videosOf(group.places) ? 'main' : 'partly'
    const isFree = pending === null && isChangeable(group)
    return {
      key: group.key,
      name: languageOf(group),
      detail: cardDetail(group, videos.length, pending === 'willBeRemoved'),
      role,
      pending,
      statusText: statusText(role, pending, outOfLabel(mainPlaces.length, videos.length, 'video')),
      canBeMain: isFree && editablePlaces(group).some((place) => !isMainIn(place, main)),
      canBeRemoved: isFree && isRemovable(group, main),
      blockedReason: hasTwins(group) ? BLOCKED_REASON : null,
    }
  })
}

/** Choosing the track that is the main one already only takes the earlier choice back. */
export function chooseMain(videos: VideoAudio, draft: AudioDraft, key: string): AudioDraft {
  return settledDraft(videos, { ...draft, main: key })
}

export function undoMain(videos: VideoAudio, draft: AudioDraft): AudioDraft {
  return settledDraft(videos, { ...draft, main: null })
}

export function toggleRemoved(videos: VideoAudio, draft: AudioDraft, key: string): AudioDraft {
  const removed = new Set(draft.removed)
  if (!removed.delete(key)) removed.add(key)
  return settledDraft(videos, { ...draft, removed })
}

/** Only the videos that change. */
export function audioEdits(videos: VideoAudio, draft: AudioDraft): AudioEdit[] {
  const { main, removed } = settle(trackGroups(videos), draft)
  return videos
    .filter((video) => video.isEditable)
    .map((video) => ({
      video: video.video,
      tracks: video.tracks,
      mainId: newMainId(video, main),
      removedIds: removed.flatMap(({ places }) => places.filter((place) => place.video === video).map((place) => place.track.id)),
    }))
    .filter((edit) => audioEditProblem(edit) === null)
}

/** What the tab says above the cards; null when there is nothing to say. */
export function audioNotice({ videos, unreadable }: ReadyAudio, draft: AudioDraft): TagNotice | null {
  if (videos.length === 0) return { tone: 'warning', text: 'Zvukové stopy sa nedajú prečítať.' }
  if (videos.every((video) => video.tracks.length === 0)) {
    return { tone: 'info', text: videos.length === 1 ? 'Video nemá zvukovú stopu.' : 'Videá nemajú zvukovú stopu.' }
  }
  if (!videos.some((video) => video.isEditable)) return { tone: 'info', text: 'Stopy v MP4 sa dajú iba pozrieť. Meniť sa dajú v MKV.' }
  const edits = audioEdits(videos, draft)
  const removed = settledDraft(videos, draft).removed.size
  const rewritten = edits.filter((edit) => edit.removedIds.length > 0).length
  const fixed = fixedSentence(videos, unreadable)
  if (rewritten > 0) {
    const lost = removed === 1 ? 'Zmazaná stopa sa nedá vrátiť.' : 'Zmazané stopy sa nedajú vrátiť.'
    const cost = videos.length === 1 ? 'Video sa prepíše celé.' : `${isFew(rewritten) ? 'Prepíšu' : 'Prepíše'} sa ${videoCountLabel(rewritten)}.`
    return { tone: 'warning', text: sentences(lost, cost, fixed) }
  }
  if (edits.length > 0) {
    const kept = edits.length === 1 ? 'Video sa neprepisuje.' : 'Videá sa neprepisujú.'
    return { tone: 'info', text: sentences('Zmena je rýchla.', kept, fixed) }
  }
  return fixed === '' ? null : { tone: 'info', text: fixed }
}

/** The question asked before tracks are deleted, null when none are; `title` is the name of the panel. */
export function removalConfirm({ videos, unreadable }: ReadyAudio, draft: AudioDraft, title: string): RemovalConfirm | null {
  const { main, removed } = settle(trackGroups(videos), draft)
  const [first] = removed
  if (first === undefined) return null
  const isOne = removed.length === 1
  const labels = removed.map((group) => group.label).join('; ')
  const what = isOne ? 'stopu' : trackCountLabel(removed.length)
  const newMain = main === null ? '' : `Hlavná bude ${lowerFirst(main.label)}${mainInVideos(main, videos.length)}.`
  const [only] = videos
  if (only !== undefined && videos.length === 1) {
    const deleted = isOne ? `zmaže stopa ${labels}` : `zmažú stopy: ${labels}`
    return {
      title: isOne ? `Zmazať stopu ${languageOf(first)}?` : `Zmazať ${what}?`,
      text: sentences(
        `Zo súboru ${fileName(only.video)} sa ${deleted}.`,
        newMain,
        'Ostatné stopy, titulky a tagy ostanú.',
        fixedSentence(videos, unreadable),
      ),
      note: 'Zmazanie sa nedá vrátiť.',
      confirmLabel: `Zmazať ${what}`,
    }
  }
  const rewritten = videosOf(removed.flatMap(editablePlaces))
  const without = isOne ? `bez stopy ${labels}` : `bez stôp: ${labels}`
  const untouched = videos.filter((video) => video.isEditable).length - rewritten
  return {
    title: isOne ? `Zmazať stopu ${languageOf(first)} ${fromVideos(rewritten)}?` : `Zmazať ${what}?`,
    text: sentences(
      `${title}: ${isFew(rewritten) ? 'prepíšu' : 'prepíše'} sa ${videoCountLabel(rewritten)} ${without}.`,
      newMain,
      untouchedSentence(untouched, isOne),
      fixedSentence(videos, unreadable),
    ),
    note: `Zmazanie sa nedá vrátiť. Beh sa dá zastaviť v Procesoch, hotové videá ostanú bez ${isOne ? 'stopy' : 'týchto stôp'}.`,
    confirmLabel: `Zmazať ${fromVideos(rewritten)}`,
  }
}

/** What was done, for the edits that were written. */
export function audioSuccess(edits: readonly AudioEdit[]): string {
  const changed = edits.filter((edit) => edit.mainId !== null)
  const main = changed[0] === undefined ? null : mainTrackAfter(changed[0])
  const removed = trackGroups(edits)
    .map((group) => ({ ...group, places: group.places.filter(({ video, track }) => video.removedIds.includes(track.id)) }))
    .filter((group) => group.places.length > 0)
  const isSingle = edits.length === 1
  const inVideos = isSingle ? '' : ` v ${videosLocative(changed.length)}`
  const outOfVideos = isSingle ? '' : ` ${fromVideos(videosOf(removed.flatMap((group) => group.places)))}`
  return sentences(
    main === null ? '' : `Hlavná stopa je ${lowerFirst(languageName(main.language))}${inVideos}.`,
    removed.length === 0 ? '' : `${removedText(removed)}${outOfVideos}.`,
  )
}

/**
 * Tracks with the same key are one group. Only in a single video are equal tracks told apart, by their position:
 * across videos nothing says which of them belongs to which.
 */
function trackGroups<Video extends Pick<PanelVideo, 'tracks'>>(videos: readonly Video[]): Array<TrackGroup<Video>> {
  const groups = new Map<string, TrackGroup<Video>>()
  for (const video of videos) {
    const keys = video.tracks.map(trackKey)
    for (const [index, track] of video.tracks.entries()) {
      const shared = trackKey(track)
      const isTwin = videos.length === 1 && keys.filter((key) => key === shared).length > 1
      const key = isTwin ? `${shared}#${index + 1}` : shared
      const position = isTwin ? `, stopa ${index + 1}` : ''
      const group = groups.get(key) ?? { key, label: trackLabel(track) + position, description: trackDescription(track) + position, places: [] }
      group.places.push({ video, track })
      groups.set(key, group)
    }
  }
  return [...groups.values()]
}

/** The part of the draft that may be saved; tracks read again can make an older choice impossible. */
function settle(groups: ReadonlyArray<TrackGroup<PanelVideo>>, draft: AudioDraft): SettledDraft {
  const chosen = groups.find((group) => group.key === draft.main)
  const isChange = chosen !== undefined && isChangeable(chosen) && chosen.places.some((place) => newMainId(place.video, chosen) !== null)
  const main = isChange ? chosen : null
  return { main, removed: groups.filter((group) => draft.removed.has(group.key) && isRemovable(group, main)) }
}

function settledDraft(videos: VideoAudio, draft: AudioDraft): AudioDraft {
  const { main, removed } = settle(trackGroups(videos), draft)
  return { main: main?.key ?? null, removed: new Set(removed.map((group) => group.key)) }
}

/** Null when the video keeps its main track. */
function newMainId(video: PanelVideo, main: TrackGroup<PanelVideo> | null): number | null {
  if (!video.isEditable) return null
  const id = main?.places.find((place) => place.video === video)?.track.id ?? null
  return id === mainTrackOf(video.tracks)?.id ? null : id
}

function isMainIn({ video, track }: TrackGroup<PanelVideo>['places'][number], main: TrackGroup<PanelVideo> | null): boolean {
  return mainTrackAfter({ tracks: video.tracks, mainId: newMainId(video, main) })?.id === track.id
}

function isRemovable(group: TrackGroup<PanelVideo>, main: TrackGroup<PanelVideo> | null): boolean {
  return isChangeable(group) && !editablePlaces(group).some((place) => isMainIn(place, main))
}

function isChangeable(group: TrackGroup<PanelVideo>): boolean {
  return editablePlaces(group).length > 0 && !hasTwins(group)
}

function hasTwins(group: TrackGroup<PanelVideo>): boolean {
  const places = editablePlaces(group)
  return places.length > videosOf(places)
}

function editablePlaces(group: TrackGroup<PanelVideo>): TrackGroup<PanelVideo>['places'] {
  return group.places.filter((place) => place.video.isEditable)
}

function videosOf<Video>(places: TrackGroup<Video>['places']): number {
  return new Set(places.map((place) => place.video)).size
}

function cardDetail(group: TrackGroup<PanelVideo>, total: number, isRemoved: boolean): string {
  if (total === 1) return group.description
  const where = isRemoved ? fromVideos(videosOf(editablePlaces(group))) : `v ${outOfLabel(videosOf(group.places), total, 'video')}`
  return `${group.description}, ${where}`
}

function languageOf(group: TrackGroup<PanelVideo>): string {
  return languageName(group.places[0]?.track.language ?? '')
}

function statusText(role: AudioCard['role'], pending: AudioCard['pending'], mainIn: string): string {
  if (pending === 'willBeMain') return 'Bude hlavná'
  if (pending === 'willBeRemoved') return 'Zmaže sa'
  switch (role) {
    case 'main':
      return 'Hlavná'
    case 'partly':
      return `Hlavná v ${mainIn}`
    case 'none':
      return ''
  }
}

function fixedSentence(videos: VideoAudio, unreadable: number): string {
  const count = videos.filter((video) => !video.isEditable).length + unreadable
  return count === 0 ? '' : `${videoCountLabel(count)} sa ${isFew(count) ? 'nedajú' : 'nedá'} meniť.`
}

function untouchedSentence(count: number, isOneTrack: boolean): string {
  if (count === 0) return ''
  const missing = isOneTrack ? 'táto stopa nie je' : 'tieto stopy nie sú'
  return `V ${videosLocative(count)} ${missing}, ${count === 1 ? 'to sa neprepíše' : 'tie sa neprepíšu'}.`
}

function removedText(removed: ReadonlyArray<TrackGroup<AudioEdit>>): string {
  const [first] = removed
  if (first !== undefined && removed.length === 1) return `Stopa ${first.label} je zmazaná`
  return `${trackCountLabel(removed.length)} ${isFew(removed.length) ? 'sú zmazané' : 'je zmazaných'}`
}

/** For two tracks and more. */
export function trackCountLabel(count: number): string {
  return `${count} ${isFew(count) ? 'stopy' : 'stôp'}`
}

/** Empty when every video gets the main track. */
function mainInVideos(main: TrackGroup<PanelVideo>, total: number): string {
  const count = videosOf(editablePlaces(main))
  return count === total ? '' : `, v ${videosLocative(count)}`
}

function videosLocative(count: number): string {
  return `${count} ${count === 1 ? 'videu' : 'videách'}`
}

/** "z 10 videí", "zo 4 videí". */
function fromVideos(count: number): string {
  return `${fromText(count)} ${count === 1 ? 'videa' : 'videí'}`
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

function sentences(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ')
}
