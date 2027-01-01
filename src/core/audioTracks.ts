import { z } from 'zod'

// Node-free on purpose: the browser shows and checks audio tracks with these functions too.

export const audioTrackSchema = z.object({
  /** What mkvmerge calls the track; it changes when a track before it is removed. */
  id: z.number(),
  /** What mkvpropedit calls the track (`track:@number`). */
  number: z.number(),
  /** A language code, or an empty text when the video names none. */
  language: z.string(),
  codec: z.string(),
  channels: z.number().nullable(),
  name: z.string(),
  isDefault: z.boolean(),
  /** Players skip a track that is not. */
  isEnabled: z.boolean(),
  isCommentary: z.boolean(),
  /** Describes the picture for viewers who cannot see it. */
  isDescribed: z.boolean(),
})
export type AudioTrack = z.infer<typeof audioTrackSchema>

export const audioEditSchema = z.object({
  video: z.string(),
  /** All audio tracks as the user saw them; the write is refused when the video has others by then. */
  tracks: z.array(audioTrackSchema),
  /** The track to make the main one; null keeps the present one. */
  mainId: z.number().nullable(),
  removedIds: z.array(z.number()),
})
export type AudioEdit = z.infer<typeof audioEditSchema>

export type AudioEditProblem = 'nothingToDo' | 'unknownTrack' | 'removesMainTrack'

const CHANNEL_NAMES: ReadonlyMap<number, string> = new Map([
  [1, '1.0'],
  [2, '2.0'],
  [6, '5.1'],
  [8, '7.1'],
])
// ISO 639-2/B, which old videos use and Intl does not translate
const BIBLIOGRAPHIC_LANGUAGES: ReadonlyMap<string, string> = new Map([
  ['alb', 'sq'], ['arm', 'hy'], ['baq', 'eu'], ['bur', 'my'], ['chi', 'zh'], ['cze', 'cs'], ['dut', 'nl'], ['fre', 'fr'], ['geo', 'ka'], ['ger', 'de'],
  ['gre', 'el'], ['ice', 'is'], ['mac', 'mk'], ['mao', 'mi'], ['may', 'ms'], ['per', 'fa'], ['rum', 'ro'], ['slo', 'sk'], ['tib', 'bo'], ['wel', 'cy'],
])
const UNKNOWN_LANGUAGE = 'Neznámy jazyk'
const languageNames = new Intl.DisplayNames(['sk'], { type: 'language', fallback: 'none' })

/** The track a player starts with: the first enabled one marked as default, else the first enabled one, else the first; null without tracks. */
export function mainTrackOf(tracks: readonly AudioTrack[]): AudioTrack | null {
  const enabled = tracks.filter((track) => track.isEnabled)
  return enabled.find((track) => track.isDefault) ?? enabled[0] ?? tracks[0] ?? null
}

/** The main track once `edit` is written. */
export function mainTrackAfter({ tracks, mainId }: Pick<AudioEdit, 'tracks' | 'mainId'>): AudioTrack | null {
  return mainId === null ? mainTrackOf(tracks) : (tracks.find((track) => track.id === mainId) ?? null)
}

/** Why an edit must not be written; null when it may. As the main track cannot go, one track always stays. */
export function audioEditProblem({ tracks, mainId, removedIds }: Omit<AudioEdit, 'video'>): AudioEditProblem | null {
  const ids = new Set(tracks.map((track) => track.id))
  const named = mainId === null ? removedIds : [...removedIds, mainId]
  if (named.some((id) => !ids.has(id)) || new Set(removedIds).size !== removedIds.length) return 'unknownTrack'
  if (removedIds.includes(mainTrackAfter({ tracks, mainId })?.id ?? -1)) return 'removesMainTrack'
  if (removedIds.length === 0 && (mainId === null || mainId === mainTrackOf(tracks)?.id)) return 'nothingToDo'
  return null
}

/** Equal for tracks of several videos that a viewer cannot tell apart. */
export function trackKey({ language, codec, channels, name, isCommentary, isDescribed, isEnabled }: AudioTrack): string {
  return JSON.stringify([canonicalLanguage(language), codec, channels, name, isCommentary, isDescribed, isEnabled])
}

/** One spelling for all codes of a language: `cs` for `cze`, `ces` and `cs`. */
export function canonicalLanguage(code: string): string {
  try {
    return Intl.getCanonicalLocales(BIBLIOGRAPHIC_LANGUAGES.get(code.toLowerCase()) ?? code)[0] ?? code
  } catch {
    // an empty or malformed code
    return code
  }
}

export function languageName(code: string): string {
  try {
    const name = languageNames.of(code)
    if (name === undefined || code === 'und') return UNKNOWN_LANGUAGE
    return name.charAt(0).toUpperCase() + name.slice(1)
  } catch {
    // an empty or malformed code
    return code === '' ? UNKNOWN_LANGUAGE : code
  }
}

/** The codec and the speakers, like `DTS 5.1`. */
export function trackFormat({ codec, channels }: Pick<AudioTrack, 'codec' | 'channels'>): string {
  if (channels === null) return codec
  return `${codec} ${CHANNEL_NAMES.get(channels) ?? `(počet kanálov: ${channels})`}`
}

/** One track in a sentence, like `Nemčina, DTS 5.1, komentár`. */
export function trackLabel(track: AudioTrack): string {
  return `${languageName(track.language)}, ${trackDescription(track)}`
}

/** What {@link trackLabel} says after the language. */
export function trackDescription(track: AudioTrack): string {
  const parts = [trackFormat(track), track.name]
  if (track.isCommentary) parts.push('komentár')
  if (track.isDescribed) parts.push('opis obrazu')
  if (!track.isEnabled) parts.push('vypnutá')
  return parts.filter((part) => part !== '').join(', ')
}
