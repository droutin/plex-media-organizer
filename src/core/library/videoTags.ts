import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import type { AudioTrack } from '../audioTracks.ts'
import { errorMessage } from '../errors.ts'
import { labelledFields, ratingText, type ExplorerFieldEntry, type ExplorerFields } from '../metadata/explorerFields.ts'
import { MATROSKA_EXTENSIONS, MP4_EXTENSIONS } from '../metadata/containers.ts'
import { audioTracksOf, extractAttachment, extractTagsXml, identify, listAttachments, type MediaInfo, type MkvToolNixPaths } from '../metadata/mkvToolNix.ts'
import {
  MP4_PROPERTY_BY_FIELD,
  openWindowsPropertySession,
  WINDOWS_RATING_BY_STARS,
  type Mp4Field,
  type WindowsPropertyName,
  type WindowsPropertySession,
} from '../metadata/windowsPropertyStore.ts'
import { parseXml, type XmlElement } from '../metadata/xml.ts'

/** The tags stored inside a video: `fields` are the ones plexmo knows, `other` everything else. */
export type VideoTags =
  | {
      kind: 'ok'
      container: 'MKV' | 'MP4'
      fields: ExplorerFieldEntry[]
      other: Array<{ name: string; value: string }>
      /** Null when mkvmerge cannot read the video. */
      hasCover: boolean | null
      /** `toolMissing` when there is no mkvmerge, null when it cannot read the video. */
      audio: AudioTrack[] | 'toolMissing' | null
    }
  | { kind: 'toolMissing' }
  | { kind: 'unsupported' }
  | { kind: 'failed'; reason: string }

/** The cover image stored inside a video. */
export interface VideoCover {
  bytes: Uint8Array<ArrayBuffer>
  contentType: string
}

/** Reads what a video holds; an aborted signal kills the helper program and rejects with its reason. */
export interface VideoReader {
  tags(tools: MkvToolNixPaths, videoPath: string, isEpisode: boolean, signal: AbortSignal): Promise<VideoTags>
  cover(tools: MkvToolNixPaths, videoPath: string, signal: AbortSignal): Promise<VideoCover | null>
  close(): Promise<void>
}

type FieldValues = Partial<Record<keyof ExplorerFields, string>>

interface SimpleTag {
  level: number
  name: string
  value: string
}

// a starting guess: a read of a small file measured 0.1 s, a PowerShell start takes seconds
const READ_TIMEOUT_MS = 30_000
// a starting guess: long enough to keep one PowerShell for the videos a user clicks through
const MP4_SESSION_IDLE_MS = 30_000
const DEFAULT_TARGET_LEVEL = 50
const SEASON_TARGET_LEVEL = 60
const SHOW_TARGET_LEVEL = 70
const VALUE_SEPARATOR = '; '
// the brands are what ffmpeg copies over when it remuxes an MP4
const TECHNICAL_TAG_PATTERN = /^(ENCODER|DURATION|MAJOR_BRAND|MINOR_VERSION|COMPATIBLE_BRANDS|_STATISTICS_.*)$/
const COVER_NAME_PATTERN = /^cover\.(jpe?g|png)$/i

// The names matroskaTags writes on the video's own level.
const MATROSKA_FIELDS: ReadonlyMap<string, keyof ExplorerFields> = new Map([
  ['TITLE', 'title'],
  ['SUBTITLE', 'subtitle'],
  ['COMMENT', 'comment'],
  ['DATE_RELEASED', 'releaseDate'],
  ['GENRE', 'genre'],
  ['DIRECTOR', 'directors'],
  ['WRITTEN_BY', 'writers'],
  ['PRODUCER', 'producers'],
  ['PUBLISHER', 'publisher'],
  ['ARTIST', 'artists'],
  ['COMPOSER', 'composers'],
  ['LAW_RATING', 'parentalRating'],
  ['RATING', 'ratingStars'],
  ['KEYWORDS', 'keywords'],
  ['URL', 'authorUrl'],
  ['PART_NUMBER', 'episode'],
])

export function createVideoReader(): VideoReader {
  let session: { opened: Promise<WindowsPropertySession>; directory: string } | null = null
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  // one MP4 read at a time, so a killed PowerShell takes no other read with it
  let queue: Promise<unknown> = Promise.resolve()

  async function closeSession(): Promise<void> {
    clearTimeout(idleTimer)
    if (session === null) return
    const { opened, directory } = session
    session = null
    try {
      await (await opened).close()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  async function readProperties(videoPath: string, signal: AbortSignal) {
    signal.throwIfAborted()
    clearTimeout(idleTimer)
    if (session === null) {
      const directory = await mkdtemp(join(tmpdir(), 'plexmo-read-'))
      session = { directory, opened: openWindowsPropertySession(directory) }
    }
    try {
      const values = await (await session.opened).read(videoPath, Object.values(MP4_PROPERTY_BY_FIELD), withTimeLimit(signal))
      idleTimer = setTimeout(() => {
        queue = queue.then(closeSession).catch((error: unknown) => console.warn(error))
      }, MP4_SESSION_IDLE_MS)
      return values
    } catch (error) {
      // the process may be gone; the next read starts a new one
      await closeSession()
      throw error
    }
  }

  async function mp4Tags(tools: MkvToolNixPaths, videoPath: string, isEpisode: boolean, signal: AbortSignal): Promise<VideoTags> {
    const read = queue.then(() => readProperties(videoPath, signal))
    queue = read.catch(() => undefined)
    const values = await read
    return {
      kind: 'ok',
      container: 'MP4',
      fields: labelledFields(mp4FieldValues(values), isEpisode),
      other: [],
      hasCover: false,
      audio: existsSync(tools.mkvmerge) ? mp4AudioOf(await identifyOrNull(tools, videoPath, signal)) : 'toolMissing',
    }
  }

  return {
    async tags(tools, videoPath, isEpisode, signal) {
      const extension = extname(videoPath).toLowerCase()
      try {
        if (MP4_EXTENSIONS.has(extension)) return await mp4Tags(tools, videoPath, isEpisode, signal)
        if (!MATROSKA_EXTENSIONS.has(extension)) return { kind: 'unsupported' }
        if (!canExtract(tools)) return { kind: 'toolMissing' }
        const xml = await extractTagsXml(tools, videoPath, withTimeLimit(signal))
        const media = await identifyOrNull(tools, videoPath, signal)
        return {
          kind: 'ok',
          container: 'MKV',
          ...matroskaVideoTags(xml, isEpisode),
          hasCover: media?.attachments.some((attachment) => COVER_NAME_PATTERN.test(attachment.file_name)) ?? null,
          audio: audioOf(media),
        }
      } catch (error) {
        signal.throwIfAborted()
        const isTimeout = error instanceof DOMException && error.name === 'TimeoutError'
        return { kind: 'failed', reason: isTimeout ? 'Čítanie trvalo príliš dlho.' : errorMessage(error) }
      }
    },

    async cover(tools, videoPath, signal) {
      if (!MATROSKA_EXTENSIONS.has(extname(videoPath).toLowerCase()) || !canExtract(tools)) return null
      const limited = withTimeLimit(signal)
      const attachment = (await listAttachments(tools, videoPath, limited)).find((candidate) =>
        COVER_NAME_PATTERN.test(candidate.file_name),
      )
      if (attachment === undefined) return null
      const directory = await mkdtemp(join(tmpdir(), 'plexmo-cover-'))
      try {
        const output = join(directory, 'cover')
        await extractAttachment(tools, videoPath, attachment.id, output, limited)
        const isPng = extname(attachment.file_name).toLowerCase() === '.png'
        return { bytes: new Uint8Array(await readFile(output)), contentType: isPng ? 'image/png' : 'image/jpeg' }
      } finally {
        await rm(directory, { recursive: true, force: true })
      }
    },

    async close() {
      await queue
      await closeSession()
    },
  }
}

/** Splits the XML `mkvextract` prints into known fields and the rest; per-track and technical tags are left out. */
export function matroskaVideoTags(xml: string, isEpisode: boolean): Pick<Extract<VideoTags, { kind: 'ok' }>, 'fields' | 'other'> {
  const known = new Map<keyof ExplorerFields, Set<string>>()
  const rest: SimpleTag[] = []
  for (const tag of simpleTags(xml)) {
    const key = fieldOf(tag, isEpisode)
    if (key === null) rest.push(tag)
    else addValue(known, key, key === 'ratingStars' ? ratingText(tag.value) : tag.value)
  }

  // the show level repeats values of the episode level
  const shown = new Set([...known.values()].flatMap((values) => [...values]))
  const other = new Map<string, Set<string>>()
  for (const { name, value } of rest) {
    if (!shown.has(value)) addValue(other, name, value)
  }

  const values: FieldValues = {}
  for (const [key, texts] of known) values[key] = [...texts].join(VALUE_SEPARATOR)
  return {
    fields: labelledFields(values, isEpisode),
    other: [...other].map(([name, texts]) => ({ name, value: [...texts].join(VALUE_SEPARATOR) })),
  }
}

/** An MP4 has no default flag: a player starts with the enabled track, and the other languages are written as disabled. */
export function mp4AudioOf(media: MediaInfo | null): AudioTrack[] | null {
  return audioOf(media)?.map((track) => ({ ...track, isDefault: track.isEnabled, isEnabled: true })) ?? null
}

// the tags stay readable without what mkvmerge would add
async function identifyOrNull(tools: MkvToolNixPaths, videoPath: string, signal: AbortSignal): Promise<MediaInfo | null> {
  const warning = `Zvukové stopy sa nedajú prečítať: ${videoPath}`
  try {
    const media = await identify(tools, videoPath, withTimeLimit(signal))
    if (media.isRecognized) return media
    console.warn(warning)
  } catch (error) {
    signal.throwIfAborted()
    console.warn(warning, error)
  }
  return null
}

function audioOf(media: MediaInfo | null): AudioTrack[] | null {
  return media === null ? null : audioTracksOf(media)
}

function canExtract(tools: MkvToolNixPaths): boolean {
  return existsSync(tools.mkvextract) && existsSync(tools.mkvmerge)
}

function withTimeLimit(signal: AbortSignal): AbortSignal {
  return AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)])
}

function fieldOf({ level, name, value }: SimpleTag, isEpisode: boolean): keyof ExplorerFields | null {
  // the year is written as DATE_RELEASED too, and on the show level it is the show's year
  const isYear = name === 'DATE_RELEASED' && /^\d{4}$/.test(value)
  if (level === DEFAULT_TARGET_LEVEL) return isYear ? 'year' : (MATROSKA_FIELDS.get(name) ?? null)
  if (level === SEASON_TARGET_LEVEL && name === 'PART_NUMBER') return 'season'
  return level === SHOW_TARGET_LEVEL && isEpisode && isYear ? 'year' : null
}

function simpleTags(xml: string): SimpleTag[] {
  const groups = parseXml(xml)?.children?.filter((child) => child.name === 'Tag') ?? []
  return groups.flatMap((group) => {
    const targets = childOf(group, 'Targets')
    if (targets !== undefined && childOf(targets, 'TrackUID') !== undefined) return []
    const level = Number(textOf(targets, 'TargetTypeValue') || DEFAULT_TARGET_LEVEL)
    return simplesOf(group).flatMap((simple) => {
      const name = textOf(simple, 'Name')
      const value = textOf(simple, 'String')
      if (value === '' || TECHNICAL_TAG_PATTERN.test(name)) return []
      // a nested tag describes its parent, like the character an actor plays
      const details = simplesOf(simple).map((nested) => textOf(nested, 'String')).filter((text) => text !== '')
      return [{ level, name, value: details.length === 0 ? value : `${value} (${details.join(VALUE_SEPARATOR)})` }]
    })
  })
}

function simplesOf(element: XmlElement): XmlElement[] {
  return element.children?.filter((child) => child.name === 'Simple') ?? []
}

function childOf(element: XmlElement, name: string): XmlElement | undefined {
  return element.children?.find((child) => child.name === name)
}

function textOf(element: XmlElement | undefined, name: string): string {
  const child = element === undefined ? undefined : childOf(element, name)
  return child?.text?.replaceAll('\r\n', '\n').trim() ?? ''
}

function addValue<Key>(map: Map<Key, Set<string>>, key: Key, value: string): void {
  map.set(key, (map.get(key) ?? new Set()).add(value))
}

function mp4FieldValues(properties: Partial<Record<WindowsPropertyName, string>>): FieldValues {
  const values: FieldValues = {}
  for (const key of Object.keys(MP4_PROPERTY_BY_FIELD).filter(isMp4Field)) {
    const value = properties[MP4_PROPERTY_BY_FIELD[key]]
    if (value !== undefined) values[key] = key === 'ratingStars' ? ratingText(String(starsOf(Number(value)))) : value
  }
  return values
}

function isMp4Field(key: string): key is Mp4Field {
  return Object.hasOwn(MP4_PROPERTY_BY_FIELD, key)
}

// Windows rates 1 to 99; other programs store values between the ones plexmo writes
function starsOf(rating: number): number {
  const distances = Object.entries(WINDOWS_RATING_BY_STARS).map(
    ([stars, value]) => [Number(stars), Math.abs(value - rating)] as const,
  )
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0]
}
