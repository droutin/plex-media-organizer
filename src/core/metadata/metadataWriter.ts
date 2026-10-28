import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import { isFileExistsError } from '../paths.ts'
import type { ArtworkPayload, MatroskaTagsPayload, Mp4PropertiesPayload, PlanStatus } from '../types.ts'
import { ArtworkExistsError, downloadImage, hideFile, saveNewFile } from './artwork.ts'
import { isPlexorgNfoFile } from './kodiNfo.ts'
import { readMissingSeekHeadTargets } from './matroskaLayout.ts'
import { embedCover, mkvToolNixPaths, remuxMatroska, writeTags } from './mkvToolNix.ts'
import { openWindowsPropertySession, type WindowsPropertySession } from './windowsPropertyStore.ts'

export interface WriteOutcome {
  status: Extract<PlanStatus, 'Written' | 'Failed' | 'Conflict'>
  reason: string
}

export interface MetadataWriter {
  writeMatroskaTags(videoPath: string, payload: MatroskaTagsPayload): Promise<WriteOutcome>
  writeMp4Properties(videoPath: string, payload: Mp4PropertiesPayload): Promise<WriteOutcome>
  writeNfo(nfoPath: string, content: string): Promise<WriteOutcome>
  saveArtwork(imagePath: string, payload: ArtworkPayload): Promise<WriteOutcome>
  dispose(): Promise<void>
}

const EXISTING_TARGET_REASON = 'Cieľ vznikol počas behu; nič sa neprepísalo.'
const FOREIGN_NFO_OUTCOME: WriteOutcome = { status: 'Conflict', reason: 'Cudzí .nfo vznikol počas behu; nič sa neprepísalo.' }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function written(...warnings: string[]): WriteOutcome {
  return { status: 'Written', reason: warnings.filter((warning) => warning !== '').join(' ') }
}

function failed(reason: string): WriteOutcome {
  return { status: 'Failed', reason }
}

// an existing file that cannot be read is treated as foreign
function readsAsPlexorgNfo(path: string): boolean {
  try {
    return isPlexorgNfoFile(path)
  } catch {
    return false
  }
}

export function createMetadataWriter(config: ResolvedConfig): MetadataWriter {
  const tools = mkvToolNixPaths(config.mkvToolNixPath)
  const downloads = new Map<string, Promise<string>>()
  let workDirectory: Promise<string> | null = null
  let session: Promise<WindowsPropertySession> | null = null
  let fileCounter = 0

  function getWorkDirectory(): Promise<string> {
    workDirectory ??= mkdtemp(join(tmpdir(), 'plexorg-metadata-'))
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
  async function rebuildSeekHeadWarning(videoPath: string): Promise<string> {
    try {
      const missing = readMissingSeekHeadTargets(videoPath)
      if (missing === 'unknown') return 'SeekHead sa nedal prečítať; Jellyfin nemusí vedieť pretáčať.'
      if (missing.length === 0) return ''
      const remux = await remuxMatroska(tools, videoPath)
      return remux.ok ? remux.warning : `SeekHead sa neopravil: ${remux.error}`
    } catch (error) {
      return `SeekHead sa neopravil: ${errorMessage(error)}`
    }
  }

  return {
    async writeMatroskaTags(videoPath, payload) {
      const coverWarning = payload.coverUrl === null ? '' : await embedCoverWarning(videoPath, payload.coverUrl)
      try {
        const tagsPath = await nextWorkFile('.xml')
        await writeFile(tagsPath, payload.tagsXml, 'utf8')
        const tags = await writeTags(tools, videoPath, payload.segmentTitle, tagsPath)
        if (!tags.ok) return failed(tags.error)
        const remuxWarning = await rebuildSeekHeadWarning(videoPath)
        return written(coverWarning, tags.warning, remuxWarning, await verifyTitle(videoPath, payload.segmentTitle))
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

    async writeNfo(nfoPath, content) {
      try {
        if (!existsSync(nfoPath)) {
          await writeFile(nfoPath, content, { encoding: 'utf8', flag: 'wx' })
          return written()
        }
        if (!readsAsPlexorgNfo(nfoPath)) return FOREIGN_NFO_OUTCOME
        await writeFile(nfoPath, content, 'utf8')
        return written()
      } catch (error) {
        if (isFileExistsError(error)) return FOREIGN_NFO_OUTCOME
        return failed(errorMessage(error))
      }
    },

    async saveArtwork(imagePath, payload) {
      if (existsSync(imagePath)) return { status: 'Conflict', reason: EXISTING_TARGET_REASON }
      try {
        const downloaded = await downloadOnce(payload.url)
        await saveNewFile(imagePath, new Uint8Array(await readFile(downloaded)))
        if (!payload.hidden) return written()
        try {
          await hideFile(imagePath)
          return written()
        } catch (error) {
          return written(`skrytie zlyhalo: ${errorMessage(error)}`)
        }
      } catch (error) {
        if (error instanceof ArtworkExistsError) return { status: 'Conflict', reason: EXISTING_TARGET_REASON }
        return failed(errorMessage(error))
      }
    },

    async dispose() {
      // a failing cleanup step must not skip the next one or reject
      const opened = await session?.catch(() => null)
      await opened?.close().catch(() => undefined)
      const directory = await workDirectory?.catch(() => null)
      if (directory) await rm(directory, { recursive: true, force: true })
    },
  }
}
