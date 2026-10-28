import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { ByteReader } from './mp4Layout.ts'

// Jellyfin's keyframe extractor reads only the first SeekHead and needs these three entries
export type SeekHeadTarget = 'Info' | 'Tracks' | 'Cues'
export type SeekHeadCheck = SeekHeadTarget[] | 'unknown'

const EBML_ID = 0x1a45dfa3
const SEGMENT_ID = 0x18538067
const SEEK_HEAD_ID = 0x114d9b74
const SEEK_ID = 0x4dbb
const SEEK_ID_ID = 0x53ab
const VOID_ID = 0xec
const TARGET_IDS: ReadonlyArray<readonly [SeekHeadTarget, number]> = [
  ['Info', 0x1549a966],
  ['Tracks', 0x1654ae6b],
  ['Cues', 0x1c53bb6b],
]
const MAX_VINT_BYTES = 8
const MAX_ID_BYTES = 4
const MAX_SEEK_HEAD_BYTES = 64 * 1024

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

interface ElementHeader {
  id: number
  size: number
  headerLength: number
}

function readHeader(read: ByteReader, offset: number): ElementHeader | null {
  const bytes = read(offset, 2 * MAX_VINT_BYTES)
  const id = readVint(bytes, 0, true)
  if (!id) return null
  const size = readVint(bytes, id.length, false)
  if (!size) return null
  return { id: id.value, size: size.value, headerLength: id.length + size.length }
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
  const ebml = readHeader(read, 0)
  if (ebml?.id !== EBML_ID) return 'unknown'
  const segmentOffset = ebml.headerLength + ebml.size
  const segment = readHeader(read, segmentOffset)
  if (segment?.id !== SEGMENT_ID) return 'unknown'
  let offset = segmentOffset + segment.headerLength
  let child = readHeader(read, offset)
  while (child?.id === VOID_ID) {
    offset += child.headerLength + child.size
    child = readHeader(read, offset)
  }
  if (!child) return 'unknown'
  if (child.id !== SEEK_HEAD_ID) return TARGET_IDS.map(([name]) => name)
  const payloadStart = offset + child.headerLength
  if (child.size > MAX_SEEK_HEAD_BYTES || payloadStart + child.size > fileSize) return 'unknown'
  const found = seekIds(read(payloadStart, child.size))
  return TARGET_IDS.filter(([, id]) => !found.has(id)).map(([name]) => name)
}

export function readMissingSeekHeadTargets(path: string): SeekHeadCheck {
  const descriptor = openSync(path, 'r')
  try {
    const read: ByteReader = (offset, length) => {
      const buffer = Buffer.alloc(length)
      const bytesRead = readSync(descriptor, buffer, 0, length, offset)
      return buffer.subarray(0, bytesRead)
    }
    return missingSeekHeadTargets(read, fstatSync(descriptor).size)
  } finally {
    closeSync(descriptor)
  }
}
