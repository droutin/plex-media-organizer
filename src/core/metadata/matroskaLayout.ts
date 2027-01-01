import { withByteReader, type ByteReader } from './mp4Layout.ts'

// Jellyfin's keyframe extractor reads only the first SeekHead and needs these three entries
export type SeekHeadTarget = 'Info' | 'Tracks' | 'Cues'
export type SeekHeadCheck = SeekHeadTarget[] | 'unknown'

const EBML_ID = 0x1a45dfa3
const SEGMENT_ID = 0x18538067
export const SEEK_HEAD_ID = 0x114d9b74
export const SEEK_ID = 0x4dbb
export const SEEK_ID_ID = 0x53ab
export const SEEK_POSITION_ID = 0x53ac
const CRC32_ID = 0xbf
export const VOID_ID = 0xec
export const REQUIRED_TARGETS: ReadonlyArray<readonly [SeekHeadTarget, number]> = [
  ['Info', 0x1549a966],
  ['Tracks', 0x1654ae6b],
  ['Cues', 0x1c53bb6b],
]
const MAX_VINT_BYTES = 8
const MAX_ID_BYTES = 4
const MAX_POSITION_BYTES = 8
const PADDING_CHUNK_BYTES = 64 * 1024
export const MAX_SEEK_HEAD_BYTES = 64 * 1024

interface Vint {
  value: number
  length: number
}

// EBML variable-length integer; IDs keep their length marker bit, sizes drop it
function readVint(buffer: Buffer, offset: number, keepMarker: boolean): Vint | null {
  const first = buffer[offset]
  if (first === undefined || first === 0) return null
  const length = Math.clz32(first) - 23
  if (length > MAX_VINT_BYTES || offset + length > buffer.length) return null
  let value = keepMarker ? first : first & (0xff >> length)
  for (let index = 1; index < length; index += 1) value = value * 256 + buffer[offset + index]!
  return { value, length }
}

/** An EBML element header; `size` is the payload size and means nothing when `isUnknownSize` is set. */
export interface ElementHeader {
  id: number
  size: number
  isUnknownSize: boolean
  headerLength: number
}

export function readHeader(read: ByteReader, offset: number): ElementHeader | null {
  const bytes = read(offset, 2 * MAX_VINT_BYTES)
  const id = readVint(bytes, 0, true)
  if (!id) return null
  const size = readVint(bytes, id.length, false)
  if (!size) return null
  return {
    id: id.value,
    size: size.value,
    // all size bits set; an 8-byte one rounds up to 2 ** 56, which the comparison still catches
    isUnknownSize: size.value >= 2 ** (7 * size.length) - 1,
    headerLength: id.length + size.length,
  }
}

/** The Segment element; seek positions count from `dataStart`. */
export interface Segment {
  header: ElementHeader
  dataStart: number
}

export function readSegment(read: ByteReader): Segment | null {
  const ebml = readHeader(read, 0)
  if (ebml?.id !== EBML_ID) return null
  const offset = ebml.headerLength + ebml.size
  const header = readHeader(read, offset)
  return header?.id === SEGMENT_ID ? { header, dataStart: offset + header.headerLength } : null
}

/** An element with its place in the file; `end` is the offset right behind it. */
export interface FileElement extends ElementHeader {
  offset: number
  end: number
}

/** The element at `offset`; null when it is not readable, has an unknown size or reaches behind `limit`. */
export function readElement(read: ByteReader, offset: number, limit: number): FileElement | null {
  if (offset >= limit) return null
  const header = readHeader(read, offset)
  if (!header || header.isUnknownSize) return null
  const end = offset + header.headerLength + header.size
  return end <= limit ? { ...header, offset, end } : null
}

/** One SeekHead entry; `position` counts from the Segment data and is null when the entry has none. */
export interface SeekEntry {
  id: number
  position: number | null
}

/** The entries of a SeekHead in order; null stands for one that cannot be read, and the list ends where the structure breaks. */
export function readSeekEntries(read: ByteReader, seekHead: FileElement): Array<SeekEntry | null> {
  return readChildren(read, seekHead)
    .filter((child) => child?.id !== CRC32_ID && child?.id !== VOID_ID)
    .map((child) => (child?.id === SEEK_ID ? readSeekEntry(read, child) : null))
}

function readSeekEntry(read: ByteReader, seek: FileElement): SeekEntry | null {
  const fields = readChildren(read, seek)
  const id = fields.find((field) => field?.id === SEEK_ID_ID)
  const position = fields.find((field) => field?.id === SEEK_POSITION_ID)
  if (fields.includes(null) || !id || id.size > MAX_ID_BYTES) return null
  if (position && position.size > MAX_POSITION_BYTES) return null
  return { id: readUint(read, id), position: position ? readUint(read, position) : null }
}

// a null at the end stands for a child that cannot be read
function readChildren(read: ByteReader, parent: FileElement): Array<FileElement | null> {
  const children: Array<FileElement | null> = []
  let offset = parent.offset + parent.headerLength
  while (offset < parent.end) {
    const child = readElement(read, offset, parent.end)
    children.push(child)
    if (!child) break
    offset = child.end
  }
  return children
}

function readUint(read: ByteReader, element: FileElement): number {
  return read(element.offset + element.headerLength, element.size).reduce((value, byte) => value * 256 + byte, 0)
}

/**
 * Whether the file is one whole Segment: `cut` when it ends too early, `trailing` when another Matroska file follows,
 * `unknown` when the Segment does not say how long it is.
 */
export type SegmentCheck = 'whole' | 'cut' | 'trailing' | 'unknown' | 'unreadable'

export function readSegmentCheck(path: string): SegmentCheck {
  return withByteReader(path, (read, fileSize) => {
    const segment = readSegment(read)
    if (segment === null) return 'unreadable'
    if (segment.header.isUnknownSize) return 'unknown'
    const end = segment.dataStart + segment.header.size
    if (end > fileSize) return 'cut'
    const next = readHeader(read, skipPadding(read, end, fileSize))
    return next?.id === EBML_ID || next?.id === SEGMENT_ID ? 'trailing' : 'whole'
  })
}

/** The offset of the first byte from `start` on that is in no Void and is not zero. */
function skipPadding(read: ByteReader, start: number, fileSize: number): number {
  let offset = start
  while (offset < fileSize) {
    const header = readHeader(read, offset)
    if (header?.id === VOID_ID) {
      offset += header.headerLength + header.size
      continue
    }
    const chunk = read(offset, PADDING_CHUNK_BYTES)
    const zeros = chunk.findIndex((byte) => byte !== 0)
    if (zeros === 0) return offset
    offset += zeros === -1 ? chunk.length : zeros
  }
  return offset
}

export function missingSeekHeadTargets(read: ByteReader, fileSize: number): SeekHeadCheck {
  const segment = readSegment(read)
  if (!segment) return 'unknown'
  let offset = segment.dataStart
  let child = readHeader(read, offset)
  while (child?.id === VOID_ID) {
    offset += child.headerLength + child.size
    child = readHeader(read, offset)
  }
  if (!child) return 'unknown'
  if (child.id !== SEEK_HEAD_ID) return REQUIRED_TARGETS.map(([name]) => name)
  const seekHead = readElement(read, offset, fileSize)
  if (!seekHead || seekHead.size > MAX_SEEK_HEAD_BYTES) return 'unknown'
  const found = new Set(readSeekEntries(read, seekHead).map((entry) => entry?.id))
  return REQUIRED_TARGETS.filter(([, id]) => !found.has(id)).map(([name]) => name)
}

export function readMissingSeekHeadTargets(path: string): SeekHeadCheck {
  return withByteReader(path, missingSeekHeadTargets)
}
