import { withByteReader, type ByteReader } from './mp4Layout.ts'

// Jellyfin's keyframe extractor reads only the first SeekHead and needs these three entries
export type SeekHeadTarget = 'Info' | 'Tracks' | 'Cues'
export type SeekHeadCheck = SeekHeadTarget[] | 'unknown'

const EBML_ID = 0x1a45dfa3
const SEGMENT_ID = 0x18538067
export const SEEK_HEAD_ID = 0x114d9b74
export const SEEK_ID = 0x4dbb
export const SEEK_ID_ID = 0x53ab
export const VOID_ID = 0xec
export const REQUIRED_TARGETS: ReadonlyArray<readonly [SeekHeadTarget, number]> = [
  ['Info', 0x1549a966],
  ['Tracks', 0x1654ae6b],
  ['Cues', 0x1c53bb6b],
]
const MAX_VINT_BYTES = 8
export const MAX_ID_BYTES = 4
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

function seekIds(payload: Buffer): Set<number> {
  const ids = new Set<number>()
  let offset = 0
  while (offset < payload.length) {
    const id = readVint(payload, offset, true)
    const size = id && readVint(payload, offset + id.length, false)
    if (!id || !size) break
    const start = offset + id.length + size.length
    if (id.value === SEEK_ID) {
      const inner = payload.subarray(start, start + size.value)
      const seekId = readVint(inner, 0, true)
      const seekSize = seekId && readVint(inner, seekId.length, false)
      if (seekId?.value === SEEK_ID_ID && seekSize && seekSize.value <= MAX_ID_BYTES) {
        const valueStart = seekId.length + seekSize.length
        ids.add(inner.subarray(valueStart, valueStart + seekSize.value).readUIntBE(0, seekSize.value))
      }
    }
    offset = start + size.value
  }
  return ids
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
  const payloadStart = offset + child.headerLength
  if (child.size > MAX_SEEK_HEAD_BYTES || payloadStart + child.size > fileSize) return 'unknown'
  const found = seekIds(read(payloadStart, child.size))
  return REQUIRED_TARGETS.filter(([, id]) => !found.has(id)).map(([name]) => name)
}

export function readMissingSeekHeadTargets(path: string): SeekHeadCheck {
  return withByteReader(path, missingSeekHeadTargets)
}
