import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { errorMessage } from '../errors.ts'
import { labelledFields, ratingText, type ExplorerFieldEntry, type ExplorerFields } from '../metadata/explorerFields.ts'
import { MP4_EXTENSIONS } from '../metadata/metadataRows.ts'
import { extractAttachment, extractTagsXml, listAttachments, type MkvToolNixPaths } from '../metadata/mkvToolNix.ts'
import {
  openWindowsPropertySession,
  WINDOWS_RATING_BY_STARS,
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
      hasCover: boolean
    }
  | { kind: 'toolMissing' }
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

type Mp4Field = Exclude<keyof ExplorerFields, 'releaseDate' | 'season' | 'episode'>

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
const TECHNICAL_TAG_PATTERN = /^(ENCODER|DURATION|_STATISTICS_.*)$/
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

const MP4_PROPERTIES: Record<Mp4Field, WindowsPropertyName> = {
  title: 'System.Title',
  subtitle: 'System.Media.SubTitle',
  comment: 'System.Comment',
  year: 'System.Media.Year',
  genre: 'System.Music.Genre',
  directors: 'System.Video.Director',
  writers: 'System.Media.Writer',
  producers: 'System.Media.Producer',
  publisher: 'System.Media.Publisher',
  artists: 'System.Music.Artist',
  composers: 'System.Music.Composer',
  parentalRating: 'System.ParentalRating',
  ratingStars: 'System.Rating',
  keywords: 'System.Keywords',
  authorUrl: 'System.Media.AuthorUrl',
  promotionUrl: 'System.Media.PromotionUrl',
}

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
      const values = await (await session.opened).read(videoPath, Object.values(MP4_PROPERTIES), withTimeLimit(signal))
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

  async function mp4Tags(videoPath: string, isEpisode: boolean, signal: AbortSignal): Promise<VideoTags> {
    const read = queue.then(() => readProperties(videoPath, signal))
    queue = read.catch(() => undefined)
    return {
      kind: 'ok',
      container: 'MP4',
      fields: labelledFields(mp4FieldValues(await read), isEpisode),
      other: [],
      hasCover: false,
    }
  }

  return {
    async tags(tools, videoPath, isEpisode, signal) {
      const extension = extname(videoPath).toLowerCase()
      try {
        if (MP4_EXTENSIONS.has(extension)) return await mp4Tags(videoPath, isEpisode, signal)
        if (extension !== '.mkv') return { kind: 'failed', reason: 'Tagy sa dajú čítať iba z MKV a MP4.' }
        if (!canExtract(tools)) return { kind: 'toolMissing' }
        const limited = withTimeLimit(signal)
        const xml = await extractTagsXml(tools, videoPath, limited)
        const attachments = await listAttachments(tools, videoPath, limited)
        return {
          kind: 'ok',
          container: 'MKV',
          ...matroskaVideoTags(xml, isEpisode),
          hasCover: attachments.some((attachment) => COVER_NAME_PATTERN.test(attachment.file_name)),
        }
      } catch (error) {
        signal.throwIfAborted()
        const isTimeout = error instanceof DOMException && error.name === 'TimeoutError'
        return { kind: 'failed', reason: isTimeout ? 'Čítanie trvalo príliš dlho.' : errorMessage(error) }
      }
    },

    async cover(tools, videoPath, signal) {
      if (extname(videoPath).toLowerCase() !== '.mkv' || !canExtract(tools)) return null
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
  for (const key of Object.keys(MP4_PROPERTIES).filter(isMp4Field)) {
    const value = properties[MP4_PROPERTIES[key]]
    if (value !== undefined) values[key] = key === 'ratingStars' ? ratingText(String(starsOf(Number(value)))) : value
  }
  return values
}

function isMp4Field(key: string): key is Mp4Field {
  return Object.hasOwn(MP4_PROPERTIES, key)
}

// Windows rates 1 to 99; other programs store values between the ones plexmo writes
function starsOf(rating: number): number {
  const distances = Object.entries(WINDOWS_RATING_BY_STARS).map(
    ([stars, value]) => [Number(stars), Math.abs(value - rating)] as const,
  )
  return distances.reduce((best, next) => (next[1] < best[1] ? next : best))[0]
}
