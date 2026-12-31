import { closeSync, fstatSync, fsyncSync, openSync, writeSync } from 'node:fs'
import { errorMessage } from '../errors.ts'
import {
  MAX_ID_BYTES,
  MAX_SEEK_HEAD_BYTES,
  missingSeekHeadTargets,
  readHeader,
  readSegment,
  REQUIRED_TARGETS,
  SEEK_HEAD_ID,
  SEEK_ID,
  SEEK_ID_ID,
  VOID_ID,
  type ElementHeader,
} from './matroskaLayout.ts'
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
const CRC32_ID = 0xbf
const SEEK_POSITION_ID = 0x53ac
// Info, Tracks, Cues, Tags, Attachments, Chapters
const MOVABLE_IDS = new Set([0x1549a966, 0x1654ae6b, 0x1c53bb6b, 0x1254c367, 0x1941a469, 0x1043a770])
// the area is held in memory twice; a starting guess that leaves room for embedded fonts
const MAX_AREA_BYTES = 64 * 1024 * 1024
const POSITION_BYTES = 8
const MAX_ONE_BYTE_SIZE = 126

interface SegmentElement extends ElementHeader {
  offset: number
  end: number
}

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
  movable: SegmentElement[]
  /** Verified seek targets at or behind the first Cluster. */
  fixedTargets: SeekTarget[]
  /** A second SeekHead behind the first Cluster. */
  tailSeekHead: SegmentElement | null
}

export function rebuildSeekHeadInPlace(path: string): HeaderRebuild {
  let descriptor: number
  try {
    descriptor = openSync(path, 'r+')
  } catch {
    // no write access: the caller's rewrite reports why, or waits until the file is free
    return { kind: 'notPossible' }
  }
  try {
    return rebuildSeekHead({
      size: fstatSync(descriptor).size,
      read: byteReader(descriptor),
      write: (bytes, offset) => {
        const written = writeSync(descriptor, bytes, 0, bytes.length, offset)
        fsyncSync(descriptor)
        if (written !== bytes.length) throw new Error(`zapísalo sa ${written} z ${bytes.length} bajtov`)
      },
    })
  } finally {
    closeSync(descriptor)
  }
}

export function rebuildSeekHead(file: HeaderFile): HeaderRebuild {
  const layout = readLayout(file)
  if (!layout) return { kind: 'notPossible' }
  const { areaStart, clusterOffset, tailSeekHead } = layout
  const original = file.read(areaStart, clusterOffset - areaStart)
  const area = buildArea(layout, original)
  if (!area) return { kind: 'notPossible' }
  try {
    file.write(area, areaStart)
    assertRebuilt(file, areaStart, area)
  } catch (error) {
    return restoreArea(file, areaStart, original, errorMessage(error))
  }
  return { kind: 'rebuilt', warning: tailSeekHead ? clearSeekHead(file, tailSeekHead) : '' }
}

function readLayout({ read, size: fileSize }: HeaderFile): HeaderLayout | null {
  const segment = readSegment(read)
  if (!segment || segment.header.isUnknownSize) return null
  const { dataStart } = segment
  const segmentEnd = dataStart + segment.header.size
  if (segmentEnd > fileSize) return null

  const front: SegmentElement[] = []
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
  let chained: SegmentElement | null = null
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

function readElement(read: ByteReader, offset: number, limit: number): SegmentElement | null {
  if (offset >= limit) return null
  const header = readHeader(read, offset)
  if (!header || header.isUnknownSize) return null
  const end = offset + header.headerLength + header.size
  return end <= limit ? { ...header, offset, end } : null
}

// stricter than what players accept: one entry that is not understood makes the whole SeekHead unusable
function readSeekTargets(read: ByteReader, seekHead: SegmentElement, dataStart: number): SeekTarget[] | null {
  if (seekHead.size > MAX_SEEK_HEAD_BYTES) return null
  const children = readChildren(read, seekHead)
  if (!children) return null
  const targets: SeekTarget[] = []
  for (const child of children) {
    if (child.id === CRC32_ID || child.id === VOID_ID) continue
    const fields = child.id === SEEK_ID ? readChildren(read, child) : null
    const id = fields?.find((field) => field.id === SEEK_ID_ID)
    const position = fields?.find((field) => field.id === SEEK_POSITION_ID)
    if (!id || !position || id.size > MAX_ID_BYTES || position.size > POSITION_BYTES) return null
    targets.push({ id: readUint(read, id), offset: dataStart + readUint(read, position) })
  }
  return targets
}

function readChildren(read: ByteReader, parent: SegmentElement): SegmentElement[] | null {
  const children: SegmentElement[] = []
  let offset = parent.offset + parent.headerLength
  while (offset < parent.end) {
    const child = readElement(read, offset, parent.end)
    if (!child) return null
    children.push(child)
    offset = child.end
  }
  return children
}

function readUint(read: ByteReader, element: SegmentElement): number {
  return read(element.offset + element.headerLength, element.size).reduce((value, byte) => value * 256 + byte, 0)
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

function restoreArea(file: HeaderFile, areaStart: number, original: Buffer, error: string): HeaderRebuild {
  try {
    file.write(original, areaStart)
    if (!file.read(areaStart, original.length).equals(original)) throw new Error('pôvodné bajty sa prečítali inak')
  } catch (restoreError) {
    return { kind: 'damaged', error: `${error}; návrat pôvodných bajtov zlyhal: ${errorMessage(restoreError)}` }
  }
  return { kind: 'restored', error }
}

// nothing points at the old SeekHead any more, so a failure here leaves a readable file
function clearSeekHead(file: HeaderFile, seekHead: SegmentElement): string {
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
