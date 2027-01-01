import { access, constants, lstat, rm, stat } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { audioEditProblem, canonicalLanguage, type AudioEdit, type AudioTrack } from '../audioTracks.ts'
import { errorMessage } from '../errors.ts'
import { hasErrorCode } from '../paths.ts'
import type { StepActivity } from '../types.ts'
import { readSegmentCheck } from './matroskaLayout.ts'
import { damagedHeaderReason, failed, written, type InPlaceRepair, type WriteOutcome } from './metadataWriter.ts'
import {
  audioTracksOf,
  editAudioFlags,
  identify,
  outputSeekHeadProblem,
  remuxOutputPath,
  removeAudioTracks,
  renameWhenFree,
  type MediaInfo,
  type MediaTrack,
  type MkvToolNixPaths,
} from './mkvToolNix.ts'

/** What tells that another program wrote to a file. */
interface FileStamp {
  size: bigint
  mtimeNs: bigint
}

/** The video as it was right before the edit was checked against it. */
interface CheckedVideo {
  stamp: FileStamp
  media: MediaInfo
}

class VideoChangedError extends Error {
  constructor(options?: ErrorOptions) {
    super('Video medzitým zmenil iný program, nič sa neprepísalo.', options)
    this.name = 'VideoChangedError'
  }
}

const TRACKS_CHANGED_REASON = 'Stopy vo videu sa medzitým zmenili.'
const ORIGINAL_KEPT = 'Pôvodné video ostalo bez zmeny.'
// a starting guess: enough for a removed track that ran a little longer than the picture
const MAX_DURATION_LOSS_NS = 5_000_000_000
// mkvmerge writes the tracks of a file in this order, whatever order the source has
const OUTPUT_TYPE_ORDER = ['video', 'audio', 'subtitles']

/** Writes `edit` into its video; a removal replaces the video only when the copy without the tracks passes every check. */
export async function writeAudioEdit(
  tools: MkvToolNixPaths,
  edit: AudioEdit,
  repairSeekHead: (videoPath: string) => InPlaceRepair,
  onActivity: (activity: StepActivity) => void,
): Promise<WriteOutcome> {
  const problem = audioEditProblem(edit)
  if (problem !== null) return failed(`Takáto zmena zvukových stôp sa nedá zapísať (${problem}).`)
  try {
    // a rename would replace the link and leave the video it names as it was
    if (edit.removedIds.length > 0 && (await lstat(edit.video)).isSymbolicLink()) {
      return failed('Video je odkaz na iný súbor, stopa sa nezmazala.')
    }
    // before the tracks are read, so a change during the reading is noticed too
    const stamp = await readStamp(edit.video)
    const media = await identify(tools, edit.video)
    if (!isDeepStrictEqual(audioTracksOf(media), edit.tracks)) return conflict(TRACKS_CHANGED_REASON)
    return edit.removedIds.length === 0
      ? await setMainTrack(tools, edit, repairSeekHead)
      : await removeTracks(tools, edit, { stamp, media }, onActivity)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return failed(`Video alebo MKVToolNix sa nenašli: ${errorMessage(error)}`)
    return failed(`Zmena zvukových stôp zlyhala: ${errorMessage(error)}`)
  }
}

async function setMainTrack(
  tools: MkvToolNixPaths,
  edit: AudioEdit,
  repairSeekHead: (videoPath: string) => InPlaceRepair,
): Promise<WriteOutcome> {
  switch (readSegmentCheck(edit.video)) {
    case 'cut':
      return failed('Video je neúplné, hlavná stopa sa nezmenila.')
    case 'trailing':
      return failed('Video je zložené z viacerých častí, hlavná stopa sa nezmenila.')
    case 'unreadable':
    case 'whole':
    case 'unknown':
      break
  }
  const wanted = audioAfter(edit)
  const edited = await editAudioFlags(tools, edit.video, wanted)
  if (!edited.ok) return failed(edited.error)
  const seekHead = repairSeekHead(edit.video)
  if (seekHead.kind === 'damaged') return failed(damagedHeaderReason(seekHead.error))
  let after: MediaInfo
  try {
    after = await identify(tools, edit.video)
  } catch (error) {
    return failed(`Hlavná stopa sa zapísala, ale kontrola videa zlyhala: ${errorMessage(error)}`)
  }
  if (!isDeepStrictEqual(audioTracksOf(after), wanted)) {
    return failed('Po zápise má video iné zvukové stopy, než mali byť. Skontroluj ho.')
  }
  const isIncomplete = seekHead.kind === 'notRepaired'
  return written(edited.warning, seekHead.warning, isIncomplete ? 'SeekHead ostal neúplný, Jellyfin nemusí vedieť pretáčať.' : '')
}

async function removeTracks(
  tools: MkvToolNixPaths,
  edit: AudioEdit,
  checked: CheckedVideo,
  onActivity: (activity: StepActivity) => void,
): Promise<WriteOutcome> {
  switch (readSegmentCheck(edit.video)) {
    case 'cut':
      return failed('Video je neúplné, stopa sa nezmazala.')
    case 'trailing':
      return failed('Video je zložené z viacerých častí, stopa sa nezmazala.')
    case 'unreadable':
      return failed('Hlavička videa sa nedá prečítať, stopa sa nezmazala.')
    case 'whole':
    case 'unknown':
      break
  }
  if (await isReadOnly(edit.video)) return failed('Video je iba na čítanie.')
  const outputPath = remuxOutputPath(edit.video)
  let outcome: WriteOutcome
  try {
    outcome = await replaceWithCopy(tools, edit, checked, outputPath, onActivity)
  } catch (error) {
    outcome = error instanceof VideoChangedError ? conflict(error.message) : failed(`${errorMessage(error)} ${ORIGINAL_KEPT}`)
  }
  try {
    await rm(outputPath, { force: true })
  } catch (error) {
    return { ...outcome, reason: `${outcome.reason} Dočasný súbor ${outputPath} sa nezmazal: ${errorMessage(error)}`.trim() }
  }
  return outcome
}

async function replaceWithCopy(
  tools: MkvToolNixPaths,
  edit: AudioEdit,
  { stamp, media }: CheckedVideo,
  outputPath: string,
  onActivity: (activity: StepActivity) => void,
): Promise<WriteOutcome> {
  const kept = audioAfter(edit)
  const remux = await removeAudioTracks(tools, { videoPath: edit.video, outputPath, media }, { removedIds: edit.removedIds, kept }, (percent) =>
    onActivity({ kind: 'rewriting', percent }),
  )
  if (!remux.ok) return failed(`${remux.error} ${ORIGINAL_KEPT}`)
  // a warning may mean that something is missing in the copy
  if (remux.warning !== '') return failed(`${remux.warning} ${ORIGINAL_KEPT}`)
  onActivity({ kind: 'checking' })
  const problem = copyProblem(media, kept, await identify(tools, outputPath)) ?? outputSeekHeadProblem(outputPath)
  if (problem !== null) return failed(`${problem} ${ORIGINAL_KEPT}`)
  onActivity({ kind: 'replacing' })
  await renameWhenFree(outputPath, edit.video, {
    beforeAttempt: () => assertUnchanged(edit.video, stamp),
    onWaiting: () => onActivity({ kind: 'waitingForFile' }),
    wait: sleep,
  })
  return written()
}

/** Why the copy must not replace the video; null when it holds everything but the removed tracks. */
export function copyProblem(source: MediaInfo, keptAudio: readonly AudioTrack[], copy: MediaInfo): string | null {
  const keptById = new Map(keptAudio.map((track) => [track.id, track]))
  const expected = source.tracks.flatMap((track): MediaTrack[] => {
    if (track.type !== 'audio') return [track]
    const kept = keptById.get(track.id)
    return kept === undefined ? [] : [{ ...kept, type: track.type }]
  })
  if (!isDeepStrictEqual(copy.tracks.map(comparable), expected.toSorted(byOutputOrder).map(comparable))) {
    return 'Nové video nemá stopy, ktoré malo mať.'
  }
  if (copy.attachments.length !== source.attachments.length) return 'V novom videu chýbajú prílohy.'
  if (copy.chapterEntries !== source.chapterEntries) return 'V novom videu chýbajú kapitoly.'
  if (
    (source.segmentUid !== null && copy.segmentUid !== source.segmentUid) ||
    copy.previousSegmentUid !== source.previousSegmentUid ||
    copy.nextSegmentUid !== source.nextSegmentUid
  ) {
    return 'Nové video stratilo identifikátor alebo odkaz na súvisiace video.'
  }
  if (source.durationNs === null || copy.durationNs === null) return 'Dĺžka videa sa nedá overiť.'
  // mkvmerge reports success for a source that ends too early, while its header still names the full length
  if (source.durationNs - copy.durationNs > MAX_DURATION_LOSS_NS) {
    return 'Nové video je kratšie ako pôvodné, možno bola zmazaná stopa dlhšia ako obraz.'
  }
  return null
}

function byOutputOrder(a: MediaTrack, b: MediaTrack): number {
  return OUTPUT_TYPE_ORDER.indexOf(a.type) - OUTPUT_TYPE_ORDER.indexOf(b.type)
}

// the position changes when a track before this one is removed, and a rewrite adds the new language code to a track with only the old one
function comparable({ id: _id, number: _number, language, ...track }: MediaTrack) {
  return { ...track, language: canonicalLanguage(language) }
}

/** The audio tracks once `edit` is written, still under the ids of the video before it. */
function audioAfter({ tracks, mainId, removedIds }: AudioEdit): AudioTrack[] {
  return tracks
    .filter((track) => !removedIds.includes(track.id))
    .map((track) => {
      if (mainId === null) return track
      const isMain = track.id === mainId
      return { ...track, isDefault: isMain, isEnabled: isMain || track.isEnabled }
    })
}

async function readStamp(path: string): Promise<FileStamp> {
  const { size, mtimeNs } = await stat(path, { bigint: true })
  return { size, mtimeNs }
}

async function isReadOnly(path: string): Promise<boolean> {
  try {
    await access(path, constants.W_OK)
    return false
  } catch (error) {
    if (hasErrorCode(error, 'EPERM') || hasErrorCode(error, 'EACCES')) return true
    throw error
  }
}

async function assertUnchanged(path: string, before: FileStamp): Promise<void> {
  let now: FileStamp
  try {
    now = await readStamp(path)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) throw new VideoChangedError({ cause: error })
    throw error
  }
  if (now.size !== before.size || now.mtimeNs !== before.mtimeNs) throw new VideoChangedError()
}

function conflict(reason: string): WriteOutcome {
  return { status: 'Conflict', reason, backupPath: null }
}
