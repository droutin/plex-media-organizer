import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AudioEdit } from '../audioTracks.ts'
import type { ResolvedConfig } from '../config.ts'
import { errorMessage } from '../errors.ts'
import { backupPathFor, isFileExistsError, moveFileNoClobber } from '../paths.ts'
import type {
  ArtworkPayload,
  MatroskaTagsPayload,
  Mp4PropertiesPayload,
  NfoPayload,
  PlanStatus,
  StepActivity,
} from '../types.ts'
import { ArtworkExistsError, downloadImage, hideFile, saveNewFile } from './artwork.ts'
import { writeAudioEdit } from './audioEdit.ts'
import { isPlexmoNfoFile } from './kodiNfo.ts'
import { rebuildSeekHeadInPlace } from './matroskaHeader.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { embedCover, mkvToolNixPaths, remuxMatroska, writeTags } from './mkvToolNix.ts'
import { openWindowsPropertySession, type WindowsPropertySession } from './windowsPropertyStore.ts'

export interface WriteOutcome {
  status: Extract<PlanStatus, 'Written' | 'Failed' | 'Conflict'>
  reason: string
  /** Where the replaced file was moved; null when nothing was replaced or the old file is back in place. */
  backupPath: string | null
}

export interface MetadataWriter {
  writeMatroskaTags(
    videoPath: string,
    payload: MatroskaTagsPayload,
    onActivity: (activity: StepActivity) => void,
  ): Promise<WriteOutcome>
  writeMp4Properties(videoPath: string, payload: Mp4PropertiesPayload): Promise<WriteOutcome>
  writeNfo(nfoPath: string, payload: NfoPayload): Promise<WriteOutcome>
  saveArtwork(imagePath: string, payload: ArtworkPayload): Promise<WriteOutcome>
  /** Sets the main audio track or removes audio tracks for good; a removal that is not `Written` left the video as it was. */
  editAudio(edit: AudioEdit, onActivity: (activity: StepActivity) => void): Promise<WriteOutcome>
  dispose(): Promise<void>
}

const EXISTING_TARGET_REASON = 'Cieľ vznikol počas behu; nič sa neprepísalo.'
const FOREIGN_NFO_OUTCOME: WriteOutcome = {
  status: 'Conflict',
  reason: 'Cudzí .nfo vznikol počas behu; nič sa neprepísalo.',
  backupPath: null,
}
const EXISTING_TARGET_OUTCOME: WriteOutcome = { status: 'Conflict', reason: EXISTING_TARGET_REASON, backupPath: null }
const WRITTEN_AFTER_BACKUP_REASON = 'Prepísané; pôvodný súbor je v záloze.'

export function written(...warnings: string[]): WriteOutcome {
  return { status: 'Written', reason: warnings.filter((warning) => warning !== '').join(' '), backupPath: null }
}

function usable(warning: string): SeekHeadResult {
  return { kind: 'usable', warning }
}

export function failed(reason: string): WriteOutcome {
  return { status: 'Failed', reason, backupPath: null }
}

// an existing file that cannot be read is treated as foreign
function readsAsPlexmoNfo(path: string): boolean {
  try {
    return isPlexmoNfoFile(path)
  } catch {
    return false
  }
}

/** Whether players can read the header after tagging; `damaged` means the video itself needs a restore. */
type SeekHeadResult = { kind: 'usable'; warning: string } | { kind: 'damaged'; error: string }

/** `notRepaired` leaves the header as it was, still without all entries; only a rewrite of the file completes it. */
export type InPlaceRepair = SeekHeadResult | { kind: 'notRepaired'; warning: string }

export function damagedHeaderReason(error: string): string {
  return `Hlavička videa je poškodená, obnov ju alebo celý súbor z vlastnej zálohy: ${error}`
}

export function createMetadataWriter(
  config: ResolvedConfig,
  run: { backupDir: string },
  rebuildSeekHead: typeof rebuildSeekHeadInPlace = rebuildSeekHeadInPlace,
): MetadataWriter {
  const tools = mkvToolNixPaths(config.mkvToolNixPath)
  const downloads = new Map<string, Promise<string>>()
  let workDirectory: Promise<string> | null = null
  let session: Promise<WindowsPropertySession> | null = null
  let fileCounter = 0

  function getWorkDirectory(): Promise<string> {
    workDirectory ??= mkdtemp(join(tmpdir(), 'plexmo-metadata-'))
    return workDirectory
  }

  function getSession(): Promise<WindowsPropertySession> {
    session ??= getWorkDirectory().then(openWindowsPropertySession)
    return session
  }

  async function nextWorkFile(extension: string): Promise<string> {
    fileCounter += 1
    return join(await getWorkDirectory(), `file-${fileCounter}${extension}`)
  }

  function downloadOnce(url: string): Promise<string> {
    const existing = downloads.get(url)
    if (existing) return existing
    const pending = (async () => {
      const path = await nextWorkFile('.jpg')
      await writeFile(path, await downloadImage(url))
      return path
    })()
    downloads.set(url, pending)
    pending.catch(() => downloads.delete(url))
    return pending
  }

  async function verifyTitle(videoPath: string, expectedTitle: string): Promise<string> {
    try {
      const values = await (await getSession()).read(videoPath, ['System.Title'])
      const actual = values['System.Title'] ?? ''
      return actual === expectedTitle ? '' : `Explorer tagy nevidí (prečítané: "${actual}").`
    } catch (error) {
      return `Overenie cez Explorer zlyhalo: ${errorMessage(error)}`
    }
  }

  async function embedCoverWarning(videoPath: string, coverUrl: string): Promise<string> {
    try {
      const cover = await embedCover(tools, videoPath, await downloadOnce(coverUrl))
      return cover.ok ? cover.warning : `cover sa nevložil: ${cover.error}`
    } catch (error) {
      return `cover sa nevložil: ${errorMessage(error)}`
    }
  }

  // mkvpropedit appends what no longer fits and chains a second SeekHead, which Jellyfin's keyframe reader rejects
  function repairSeekHead(videoPath: string): InPlaceRepair {
    try {
      const missing = readMissingSeekHeadTargets(videoPath)
      if (missing === 'unknown') return usable('SeekHead sa nedal prečítať; Jellyfin nemusí vedieť pretáčať.')
      if (missing.length === 0) return usable('')
      const rebuild = rebuildSeekHead(videoPath, run.backupDir)
      switch (rebuild.kind) {
        case 'rebuilt':
          return usable(rebuild.warning)
        case 'damaged':
          return rebuild
        case 'restored':
          return { kind: 'notRepaired', warning: `Oprava hlavičky na mieste zlyhala, pôvodná sa vrátila: ${rebuild.error}.` }
        case 'notPossible':
          return { kind: 'notRepaired', warning: '' }
      }
    } catch (error) {
      return usable(`SeekHead sa neopravil: ${errorMessage(error)}`)
    }
  }

  async function completeSeekHead(videoPath: string, onActivity: (activity: StepActivity) => void): Promise<SeekHeadResult> {
    const repair = repairSeekHead(videoPath)
    if (repair.kind !== 'notRepaired') return repair
    try {
      return usable(`${repair.warning} ${await remuxWarning(videoPath, onActivity)}`.trim())
    } catch (error) {
      return usable(`SeekHead sa neopravil: ${errorMessage(error)}`)
    }
  }

  async function remuxWarning(videoPath: string, onActivity: (activity: StepActivity) => void): Promise<string> {
    const remux = await remuxMatroska(tools, videoPath, onActivity)
    return remux.ok ? remux.warning : `SeekHead sa neopravil: ${remux.error}`
  }

  return {
    async writeMatroskaTags(videoPath, payload, onActivity) {
      const coverWarning = payload.coverUrl === null ? '' : await embedCoverWarning(videoPath, payload.coverUrl)
      try {
        const tagsPath = await nextWorkFile('.xml')
        await writeFile(tagsPath, payload.tagsXml, 'utf8')
        const tags = await writeTags(tools, videoPath, payload.segmentTitle, tagsPath)
        if (!tags.ok) return failed(tags.error)
        const seekHead = await completeSeekHead(videoPath, onActivity)
        if (seekHead.kind === 'damaged') {
          return failed(damagedHeaderReason(seekHead.error))
        }
        return written(coverWarning, tags.warning, seekHead.warning, await verifyTitle(videoPath, payload.segmentTitle))
      } catch (error) {
        return failed(`Zápis MKV tagov zlyhal: ${errorMessage(error)}`)
      }
    },

    async writeMp4Properties(videoPath, payload) {
      try {
        await (await getSession()).write(videoPath, payload.values)
      } catch (error) {
        return failed(`Zápis MP4 vlastností zlyhal: ${errorMessage(error)}`)
      }
      return written(await verifyTitle(videoPath, payload.expectedTitle))
    },

    async writeNfo(nfoPath, payload) {
      try {
        if (!existsSync(nfoPath)) {
          await writeFile(nfoPath, payload.content, { encoding: 'utf8', flag: 'wx' })
          return written()
        }
        switch (payload.overwrite) {
          case 'no':
            return readsAsPlexmoNfo(nfoPath) ? EXISTING_TARGET_OUTCOME : FOREIGN_NFO_OUTCOME
          case 'own':
            if (!readsAsPlexmoNfo(nfoPath)) return FOREIGN_NFO_OUTCOME
            break
          case 'any':
            break
        }
        return await replaceWithBackup(run.backupDir, nfoPath, () =>
          writeFile(nfoPath, payload.content, { encoding: 'utf8', flag: 'wx' }),
        )
      } catch (error) {
        if (isFileExistsError(error)) return FOREIGN_NFO_OUTCOME
        return failed(errorMessage(error))
      }
    },

    async saveArtwork(imagePath, payload) {
      const exists = existsSync(imagePath)
      if (exists && !payload.overwrite) return EXISTING_TARGET_OUTCOME
      try {
        const bytes = new Uint8Array(await readFile(await downloadOnce(payload.url)))
        const saved = exists
          ? await replaceWithBackup(run.backupDir, imagePath, () => saveNewFile(imagePath, bytes))
          : await saveNewFile(imagePath, bytes).then(() => written())
        if (saved.status !== 'Written' || !payload.hidden) return saved
        try {
          await hideFile(imagePath)
          return saved
        } catch (error) {
          return { ...saved, reason: `${saved.reason} skrytie zlyhalo: ${errorMessage(error)}`.trim() }
        }
      } catch (error) {
        if (error instanceof ArtworkExistsError) return EXISTING_TARGET_OUTCOME
        return failed(errorMessage(error))
      }
    },

    editAudio: (edit, onActivity) => writeAudioEdit(tools, edit, repairSeekHead, onActivity),

    async dispose() {
      // a failing cleanup step must not skip the next one or reject
      const opened = await session?.catch(() => null)
      await opened?.close().catch(() => undefined)
      const directory = await workDirectory?.catch(() => null)
      if (directory) await rm(directory, { recursive: true, force: true })
    },
  }
}

// The old file is moved aside first; the new one is created without clobbering, so a file that
// appears in between survives.
export async function replaceWithBackup(backupDir: string, target: string, create: () => Promise<void>): Promise<WriteOutcome> {
  const backupPath = backupPathFor(backupDir, target)
  try {
    await mkdir(dirname(backupPath), { recursive: true })
    await moveFileNoClobber(target, backupPath)
  } catch (error) {
    return failed(errorMessage(error))
  }
  const absentBeforeCreate = !existsSync(target)
  try {
    await create()
  } catch (error) {
    if (isFileExistsError(error) || error instanceof ArtworkExistsError) {
      return { status: 'Conflict', reason: `${EXISTING_TARGET_REASON} Pôvodný súbor je v záloze.`, backupPath }
    }
    try {
      // a file at the target that was absent before create is the partial one this attempt wrote
      if (absentBeforeCreate) await rm(target, { force: true })
      await moveFileNoClobber(backupPath, target)
    } catch {
      return {
        status: 'Failed',
        reason: `Zápis zlyhal (${errorMessage(error)}); pôvodný súbor ostal v zálohe: ${backupPath}`,
        backupPath,
      }
    }
    return failed(errorMessage(error))
  }
  return { status: 'Written', reason: WRITTEN_AFTER_BACKUP_REASON, backupPath }
}
