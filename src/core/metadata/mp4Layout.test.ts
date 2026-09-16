import { describe, expect, test } from 'bun:test'
import { fixturePath } from './fixtures/fixtures.ts'
import { mp4AtomOrder, readMp4AtomOrder, type ByteReader } from './mp4Layout.ts'

function box(type: string, totalSize: number): Buffer {
  const buffer = Buffer.alloc(totalSize)
  buffer.writeUInt32BE(totalSize, 0)
  buffer.write(type, 4, 'latin1')
  return buffer
}

function largeBox(type: string, totalSize: number): Buffer {
  const buffer = Buffer.alloc(totalSize)
  buffer.writeUInt32BE(1, 0)
  buffer.write(type, 4, 'latin1')
  buffer.writeBigUInt64BE(BigInt(totalSize), 8)
  return buffer
}

function orderOf(...boxes: Buffer[]) {
  const file = Buffer.concat(boxes)
  const read: ByteReader = (offset, length) => file.subarray(offset, offset + length)
  return mp4AtomOrder(read, file.length)
}

describe('mp4AtomOrder', () => {
  test('detects moov before mdat (faststart)', () => {
    expect(orderOf(box('ftyp', 24), box('moov', 40), box('mdat', 100))).toBe('moovFirst')
  })

  test('detects mdat before moov', () => {
    expect(orderOf(box('ftyp', 24), box('mdat', 100), box('moov', 40))).toBe('mdatFirst')
  })

  test('walks past a box with a 64-bit size', () => {
    expect(orderOf(box('ftyp', 24), largeBox('free', 32), box('moov', 16))).toBe('moovFirst')
    expect(orderOf(box('ftyp', 24), largeBox('mdat', 32), box('moov', 16))).toBe('mdatFirst')
  })

  test('is unknown for a box running to the end of the file before moov or mdat', () => {
    const toEnd = box('free', 16)
    toEnd.writeUInt32BE(0, 0)
    expect(orderOf(box('ftyp', 24), toEnd)).toBe('unknown')
  })

  test('is unknown for an invalid box size', () => {
    const broken = box('free', 16)
    broken.writeUInt32BE(4, 0)
    expect(orderOf(box('ftyp', 24), broken)).toBe('unknown')
  })

  test('is unknown for a truncated file', () => {
    expect(orderOf(box('ftyp', 24), Buffer.from([0, 0]))).toBe('unknown')
    expect(orderOf()).toBe('unknown')
  })

  test('reads the fixture clip, which ffmpeg wrote with mdat first', () => {
    expect(readMp4AtomOrder(fixturePath('clip.mp4'))).toBe('mdatFirst')
  })
})
