import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

export type Mp4AtomOrder = 'moovFirst' | 'mdatFirst' | 'unknown'
export type ByteReader = (offset: number, length: number) => Buffer

const BOX_HEADER_BYTES = 8
const LARGE_BOX_HEADER_BYTES = 16
const LARGE_SIZE_MARKER = 1
const TO_END_OF_FILE_MARKER = 0
const MAX_TOP_LEVEL_BOXES = 64

export function mp4AtomOrder(read: ByteReader, fileSize: number): Mp4AtomOrder {
  let offset = 0
  for (let index = 0; index < MAX_TOP_LEVEL_BOXES && offset + BOX_HEADER_BYTES <= fileSize; index += 1) {
    const header = read(offset, LARGE_BOX_HEADER_BYTES)
    if (header.length < BOX_HEADER_BYTES) return 'unknown'
    const type = header.toString('latin1', 4, 8)
    if (type === 'moov') return 'moovFirst'
    if (type === 'mdat') return 'mdatFirst'
    let size = header.readUInt32BE(0)
    if (size === TO_END_OF_FILE_MARKER) return 'unknown'
    if (size === LARGE_SIZE_MARKER) {
      if (header.length < LARGE_BOX_HEADER_BYTES) return 'unknown'
      size = Number(header.readBigUInt64BE(8))
    }
    if (size < BOX_HEADER_BYTES) return 'unknown'
    offset += size
  }
  return 'unknown'
}

export function withByteReader<T>(path: string, inspect: (read: ByteReader, fileSize: number) => T): T {
  const descriptor = openSync(path, 'r')
  try {
    return inspect(byteReader(descriptor), fstatSync(descriptor).size)
  } finally {
    closeSync(descriptor)
  }
}

export function byteReader(descriptor: number): ByteReader {
  return (offset, length) => {
    const buffer = Buffer.alloc(length)
    const bytesRead = readSync(descriptor, buffer, 0, length, offset)
    return buffer.subarray(0, bytesRead)
  }
}

export function readMp4AtomOrder(path: string): Mp4AtomOrder {
  return withByteReader(path, mp4AtomOrder)
}
