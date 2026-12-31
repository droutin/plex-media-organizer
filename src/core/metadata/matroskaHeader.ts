import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, fsyncSync, mkdirSync, openSync, rmdirSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { errorMessage } from '../errors.ts'
import { hasErrorCode } from '../paths.ts'
import {
  MAX_SEEK_HEAD_BYTES,
  missingSeekHeadTargets,
  readElement,
  readHeader,
  readSeekEntries,
  readSegment,
  REQUIRED_TARGETS,
  SEEK_HEAD_ID,
  SEEK_ID,
  SEEK_ID_ID,
  SEEK_POSITION_ID,
  VOID_ID,
  type FileElement,
} from './matroskaLayout.ts'
import { FILE_IN_USE_CODES } from './mkvToolNix.ts'
import { byteReader, type ByteReader } from './mp4Layout.ts'

/** An open video file; `write` returns only when all bytes are on the disk and throws otherwise. */
export interface HeaderFile {
  size: number
  read: ByteReader
  write(bytes: Buffer, offset: number): void
}

/**
 * How an in-place SeekHead rebuild ended. The file is unchanged after `notPossible` and `restored`;
 * after `damaged` its header is neither the old nor the new one.
 */
export type HeaderRebuild =
  | { kind: 'rebuilt'; warning: string }
  | { kind: 'notPossible' }
  | { kind: 'restored'; error: string }
  | { kind: 'damaged'; error: string }

const CLUSTER_ID = 0x1f43b675
// Info, Tracks, Cues, Tags, Attachments, Chapters
const MOVABLE_IDS = new Set([0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770])
// the area is held in memory twice; a starting guess that leaves room for embedded fonts
const MAX_AREA_BYTES = 64 * 1024 * 1024
const POSITION_BYTES = 8
const MAX_ONE_BYTE_SIZE = 126

interface SeekTarget {
  id: number
  offset: number
}

interface HeaderLayout {
  dataStart: number
  /** Offset of the first SeekHead; the rebuilt area runs from here to the first Cluster. */
  areaStart: number
  clusterOffset: number
  /** Elements between the first SeekHead and the first Cluster, without SeekHeads and Voids. */
  movable: FileElement[]
  /** Verified seek targets at or behind the first Cluster. */
  fixedTargets: SeekTarget[]
  /** A second SeekHead behind the first Cluster. */
  tailSeekHead: FileElement | null
}

// no write access, or another program holds the file
const NOT_WRITABLE_CODES = [...FILE_IN_USE_CODES, 'EROFS']

/** Where the original header is kept while it is being replaced; the video path is written into the file. */
export interface HeaderBackup {
  dir: string
  videoPath: string
}

export function rebuildSeekHeadInPlace(path: string, backupDir: string): HeaderRebuild {
  let descriptor: number
  try {
    descriptor = openSync(path, 'r+')
  } catch (error) {
    if (!NOT_WRITABLE_CODES.some((code) => hasErrorCode(error, code))) throw error
    // the caller's rewrite reports why, or waits until the file is free
    return { kind: 'notPossible' }
  }
  try {
    const file: HeaderFile = {
      size: fstatSync(descriptor).size,
      read: byteReader(descriptor),
      write: (bytes, offset) => {
        const written = writeSync(descriptor, bytes, 0, bytes.length, offset)
        fsyncSync(descriptor)
        if (written !== bytes.length) throw new Error(`zapísalo sa ${written} z ${bytes.length} bajtov`)
      },
    }
    return rebuildSeekHead(file, { dir: backupDir, videoPath: path })
  } finally {
    closeSync(descriptor)
  }
}

export function rebuildSeekHead(file: HeaderFile, backup: HeaderBackup): HeaderRebuild {
  const layout = readLayout(file)
  if (!layout) return { kind: 'notPossible' }
  const { areaStart, clusterOffset, tailSeekHead } = layout
  const original = file.read(areaStart, clusterOffset - areaStart)
  const area = buildArea(layout, original)
  if (!area) return { kind: 'notPossible' }
  const saved = saveArea(backup, original, areaStart)
  if (!saved) return { kind: 'notPossible' }
  try {
    file.write(area, areaStart)
    assertRebuilt(file, areaStart, area)
  } catch (error) {
    const restoreError = restoreArea(file, areaStart, original)
    if (restoreError === null) return { kind: 'restored', error: joinSentences(errorMessage(error), saved.discard()) }
    return {
      kind: 'damaged',
      error: `${errorMessage(error)}; návrat pôvodných bajtov zlyhal: ${restoreError}. Pôvodná hlavička je v súbore ${saved.path}, patrí na pozíciu ${areaStart}.`,
    }
  }
  return { kind: 'rebuilt', warning: joinSentences(tailSeekHead ? clearSeekHead(file, tailSeekHead) : '', saved.discard()) }
}

function joinSentences(...parts: string[]): string {
  return parts.filter((part) => part !== '').join(' ')
}

/** A saved header on the disk; `discard` returns a warning when the file could not be deleted. */
interface SavedArea {
  path: string
  discard: () => string
}

// The first line says which video the bytes behind it belong to and where. Null when the file is not safely on the disk.
function saveArea({ dir, videoPath }: HeaderBackup, area: Buffer, offset: number): SavedArea | null {
  const path = join(dir, `header-${randomUUID()}.bin`)
  let isDirNew = false
  const remove = () => {
    rmSync(path, { force: true })
    if (isDirNew) rmdirSync(dir)
  }
  try {
    isDirNew = mkdirSync(dir, { recursive: true }) !== undefined
    const descriptor = openSync(path, 'wx')
    try {
      writeFileSync(descriptor, Buffer.concat([Buffer.from(`${JSON.stringify({ video: videoPath, offset })}\n`), area]))
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  } catch (error) {
    console.warn(joinSentences(`Pôvodná hlavička sa nedá odložiť, ${videoPath} sa neupraví na mieste.`, warningOf(remove)), error)
    return null
  }
  return { path, discard: () => warningOf(remove) }

  function warningOf(removal: () => void): string {
    try {
      removal()
      return ''
    } catch (error) {
      return `Odložená hlavička ${path} sa nezmazala: ${errorMessage(error)}`
    }
  }
}

function readLayout({ read, size: fileSize }: HeaderFile): HeaderLayout | null {
  const segment = readSegment(read)
  if (!segment || segment.header.isUnknownSize) return null
  const { dataStart } = segment
  const segmentEnd = dataStart + segment.header.size
  if (segmentEnd > fileSize) return null

  const front: FileElement[] = []
  let offset = dataStart
  while (readHeader(read, offset)?.id !== CLUSTER_ID) {
    const element = readElement(read, offset, segmentEnd)
    if (!element || element.end - dataStart > MAX_AREA_BYTES) return null
    front.push(element)
    offset = element.end
  }
  const clusterOffset = offset

  const [first, ...rest] = front.filter((element) => element.id !== VOID_ID)
  if (first?.id !== SEEK_HEAD_ID) return null
  const firstTargets = readSeekTargets(read, first, dataStart)
  if (!firstTargets) return null
  const chainedTargets = firstTargets.filter((target) => target.id === SEEK_HEAD_ID)
  if (chainedTargets.length > 1) return null

  let targets = firstTargets.filter((target) => target.id !== SEEK_HEAD_ID)
  let chained: FileElement | null = null
  if (chainedTargets[0]) {
    chained = readElement(read, chainedTargets[0].offset, segmentEnd)
    if (chained?.id !== SEEK_HEAD_ID) return null
    if (chained.offset < clusterOffset && !rest.some((element) => element.offset === chained?.offset)) return null
    const more = readSeekTargets(read, chained, dataStart)
    if (!more || more.some((target) => target.id === SEEK_HEAD_ID)) return null
    targets = [...targets, ...more]
  }

  const movable = rest.filter((element) => element.offset !== chained?.offset)
  if (movable.some((element) => !MOVABLE_IDS.has(element.id))) return null

  const fixedTargets = new Map<number, SeekTarget>()
  for (const target of targets) {
    if (target.offset < clusterOffset) {
      if (!movable.some((element) => element.offset === target.offset && element.id === target.id)) return null
    } else {
      if (readElement(read, target.offset, segmentEnd)?.id !== target.id) return null
      fixedTargets.set(target.offset, target)
    }
  }
  const listedIds = new Set([...movable, ...fixedTargets.values()].map((element) => element.id))
  if (REQUIRED_TARGETS.some(([, id]) => !listedIds.has(id))) return null
  return {
    dataStart,
    areaStart: first.offset,
    clusterOffset,
    movable,
    fixedTargets: [...fixedTargets.values()],
    tailSeekHead: chained && chained.offset > clusterOffset ? chained : null,
  }
}

// stricter than what players accept: one entry that is not understood makes the whole SeekHead unusable
function readSeekTargets(read: ByteReader, seekHead: FileElement, dataStart: number): SeekTarget[] | null {
  if (seekHead.size > MAX_SEEK_HEAD_BYTES) return null
  const targets: SeekTarget[] = []
  for (const entry of readSeekEntries(read, seekHead)) {
    if (!entry || entry.position === null) return null
    targets.push({ id: entry.id, offset: dataStart + entry.position })
  }
  return targets
}

// null when the elements do not fit, or when the rest is one byte, which no Void can fill
function buildArea(layout: HeaderLayout, original: Buffer): Buffer | null {
  const { areaStart, dataStart, movable, fixedTargets } = layout
  const seekHeadLength = buildSeekHead([...movable, ...fixedTargets], dataStart).length
  const kept: Buffer[] = []
  const targets: SeekTarget[] = []
  let offset = areaStart + seekHeadLength
  for (const element of movable) {
    kept.push(original.subarray(element.offset - areaStart, element.end - areaStart))
    targets.push({ id: element.id, offset })
    offset += element.end - element.offset
  }
  const rest = layout.clusterOffset - offset
  if (rest < 0 || rest === 1) return null
  return Buffer.concat([
    buildSeekHead([...targets, ...fixedTargets], dataStart),
    ...kept,
    ...(rest === 0 ? [] : [buildVoid(rest)]),
  ])
}

function assertRebuilt(file: HeaderFile, areaStart: number, area: Buffer): void {
  if (!file.read(areaStart, area.length).equals(area)) throw new Error('zapísaná hlavička sa prečítala inak')
  const missing = missingSeekHeadTargets(file.read, file.size)
  const layout = readLayout(file)
  if (missing === 'unknown' || missing.length > 0 || layout?.clusterOffset !== areaStart + area.length) {
    throw new Error('nová hlavička neprešla kontrolou')
  }
}

// Null when the original bytes are back. What the file holds decides: a flush can fail after they were written.
function restoreArea(file: HeaderFile, areaStart: number, original: Buffer): string | null {
  let restoreError = 'pôvodné bajty sa prečítali inak'
  try {
    file.write(original, areaStart)
  } catch (error) {
    restoreError = errorMessage(error)
  }
  try {
    return file.read(areaStart, original.length).equals(original) ? null : restoreError
  } catch (error) {
    return `${restoreError}; ${errorMessage(error)}`
  }
}

// nothing points at the old SeekHead any more, so a failure here leaves a readable file
function clearSeekHead(file: HeaderFile, seekHead: FileElement): string {
  try {
    file.write(buildVoid(seekHead.end - seekHead.offset), seekHead.offset)
    return ''
  } catch (error) {
    return `Starý SeekHead na konci súboru sa neodstránil: ${errorMessage(error)}`
  }
}

function buildSeekHead(targets: SeekTarget[], dataStart: number): Buffer {
  const entries = targets.map(({ id, offset }) => {
    const position = Buffer.alloc(POSITION_BYTES)
    position.writeBigUInt64BE(BigInt(offset - dataStart))
    return buildElement(SEEK_ID, Buffer.concat([buildElement(SEEK_ID_ID, idBytes(id)), buildElement(SEEK_POSITION_ID, position)]))
  })
  return buildElement(SEEK_HEAD_ID, Buffer.concat(entries))
}

function buildVoid(totalLength: number): Buffer {
  const oneByteSize = totalLength - 2
  const size = oneByteSize <= MAX_ONE_BYTE_SIZE ? Buffer.from([0x80 | oneByteSize]) : eightByteSize(totalLength - 9)
  const element = Buffer.alloc(totalLength)
  Buffer.concat([idBytes(VOID_ID), size]).copy(element)
  return element
}

function buildElement(id: number, payload: Buffer): Buffer {
  const size = payload.length <= MAX_ONE_BYTE_SIZE ? Buffer.from([0x80 | payload.length]) : eightByteSize(payload.length)
  return Buffer.concat([idBytes(id), size, payload])
}

function eightByteSize(size: number): Buffer {
  const bytes = Buffer.alloc(8)
  bytes.writeBigUInt64BE(BigInt(size) | (1n << 56n))
  return bytes
}

function idBytes(id: number): Buffer {
  return Buffer.from(id.toString(16), 'hex')
}
