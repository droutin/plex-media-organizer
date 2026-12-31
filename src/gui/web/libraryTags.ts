import type { VideoTags } from '../../core/library/videoTags.ts'
import type { ExplorerFieldEntry } from '../../core/metadata/explorerFields.ts'
import { outOfLabel, videoCountLabel } from './runText.ts'
import type { TagReading } from './tagQueue.ts'

type ReadTags = Extract<VideoTags, { kind: 'ok' }>

export interface TagNotice {
  tone: 'info' | 'warning' | 'danger'
  text: string
}

/** The Tags tab of one video: its tags, or the one sentence that says why there are none to show. */
export type VideoTagsView =
  | { kind: 'tags'; note: string; fields: ReadTags['fields']; other: ReadTags['other'] }
  | ({ kind: 'notice' } & TagNotice)

/** The Tags tab of several videos: what all the read ones agree on, and what is still in the way. */
export interface GroupTagsView {
  note: string
  /** Empty until a video was read. */
  fields: ExplorerFieldEntry[]
  other: ReadTags['other']
  status: TagNotice | null
}

const GROUP_NOTES = {
  show: 'Tagy sú v súboroch epizód. Tu sú tie, ktoré majú všetky rovnaké. Ostatné uvidíš pri epizóde.',
  movie: 'Tagy sú v súboroch videí. Tu sú tie, ktoré majú všetky rovnaké. Ostatné uvidíš pri videu.',
}
const BUSY_NOTICE: TagNotice = { tone: 'info', text: 'Tagy sa prečítajú po skončení behu.' }
const TOOL_NOTICE: TagNotice = {
  tone: 'warning',
  text: 'Na čítanie tagov treba MKVToolNix. Nastav jeho priečinok v Nastaveniach.',
}

const UNSUPPORTED_NOTICE: TagNotice = { tone: 'info', text: 'Tagy sa dajú čítať a zapisovať iba v MKV a MP4.' }

/** `hasNfo` picks the advice: a video that has an nfo gets tags only by Pregenerovať. */
export function videoTagsView(reading: TagReading, hasNfo: boolean): VideoTagsView {
  switch (reading.kind) {
    case 'reading':
      return { kind: 'notice', tone: 'info', text: 'Číta sa zo súboru…' }
    case 'busy':
      return { kind: 'notice', ...BUSY_NOTICE }
    case 'toolMissing':
      return { kind: 'notice', ...TOOL_NOTICE }
    case 'unsupported':
      return { kind: 'notice', ...UNSUPPORTED_NOTICE }
    case 'failed':
      return { kind: 'notice', tone: 'danger', text: `Tagy sa nedajú prečítať. ${reading.reason}` }
    case 'ok': {
      if (!hasTags(reading)) {
        const action = hasNfo ? 'Pregenerovať' : 'Doplniť chýbajúce'
        return { kind: 'notice', tone: 'warning', text: `V súbore nie sú žiadne tagy. Zapíše ich ${action}.` }
      }
      const limit = reading.container === 'MP4' ? ' Vidno v ňom iba známe polia.' : ''
      return { kind: 'tags', note: `Prečítané zo súboru ${reading.container}.${limit}`, fields: reading.fields, other: reading.other }
    }
  }
}

/** The "Tagy" value of the overview of one video. */
export function videoTagsSummary(reading: TagReading): string {
  switch (reading.kind) {
    case 'reading':
      return 'Číta sa…'
    case 'busy':
      return 'Čaká na koniec behu'
    case 'toolMissing':
      return 'Treba MKVToolNix'
    case 'unsupported':
      return 'Iba v MKV a MP4'
    case 'failed':
      return 'Nedajú sa prečítať'
    case 'ok':
      return hasTags(reading) ? 'Zapísané' : 'Nezapísané'
  }
}

/** The "Tagy" value of the overview of a show or a movie with more videos. */
export function groupTagsSummary(readings: readonly TagReading[]): string {
  if (readings.some((reading) => reading.kind === 'busy')) return 'Čaká na koniec behu'
  if (readings.some((reading) => reading.kind === 'reading')) return `Číta sa, ${readProgress(readings)}`
  const supported = readings.filter(isSupported)
  if (supported.length === 0) return 'Iba v MKV a MP4'
  if (supported.every((reading) => reading.kind === 'toolMissing')) return 'Treba MKVToolNix'
  return taggedCount(readings)
}

export function groupTagsView(readings: readonly TagReading[], group: keyof typeof GROUP_NOTES): GroupTagsView {
  const read = readings.filter((reading) => reading.kind === 'ok')
  const tagged: ExplorerFieldEntry = { label: 'S tagmi', value: taggedCount(readings) }
  return {
    note: GROUP_NOTES[group],
    fields: read.length === 0 ? [] : [tagged, ...common(read.map((tags) => tags.fields), (field) => [field.label, field.value])],
    other: common(read.map((tags) => tags.other), (tag) => [tag.name, tag.value]),
    status: groupStatus(readings),
  }
}

function hasTags({ fields, other }: ReadTags): boolean {
  return fields.length > 0 || other.length > 0
}

function isSupported(reading: TagReading): boolean {
  return reading.kind !== 'unsupported'
}

function readProgress(readings: readonly TagReading[]): string {
  const pending = readings.filter((reading) => reading.kind === 'reading').length
  return outOfLabel(readings.length - pending, readings.length, 'video')
}

function taggedCount(readings: readonly TagReading[]): string {
  const tagged = readings.filter((reading) => reading.kind === 'ok' && hasTags(reading)).length
  return outOfLabel(tagged, readings.filter(isSupported).length, 'video')
}

function common<Entry>(lists: ReadonlyArray<readonly Entry[]>, parts: (entry: Entry) => [string, string]): Entry[] {
  const [first = [], ...rest] = lists
  const keys = rest.map((list) => new Set(list.map((entry) => JSON.stringify(parts(entry)))))
  return first.filter((entry) => keys.every((set) => set.has(JSON.stringify(parts(entry)))))
}

function groupStatus(readings: readonly TagReading[]): TagNotice | null {
  if (readings.some((reading) => reading.kind === 'busy')) return BUSY_NOTICE
  if (readings.some((reading) => reading.kind === 'reading')) return { tone: 'info', text: `Číta sa, ${readProgress(readings)}.` }
  if (readings.some((reading) => reading.kind === 'toolMissing')) return TOOL_NOTICE
  const failed = readings.filter((reading) => reading.kind === 'failed').length
  if (failed > 0) return { tone: 'danger', text: `Nedajú sa prečítať: ${videoCountLabel(failed)}.` }
  return readings.every(isSupported) ? null : UNSUPPORTED_NOTICE
}
