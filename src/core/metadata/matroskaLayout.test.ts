import { describe, expect, test } from 'bun:test'
import { fixturePath } from './fixtures/fixtures.ts'
import { missingSeekHeadTargets, readMissingSeekHeadTargets } from './matroskaLayout.ts'
import type { ByteReader } from './mp4Layout.ts'

const EBML = [0x1a, 0x45, 0xdf, 0xa3]
const SEGMENT = [0x18, 0x53, 0x80, 0x67]
const SEEK_HEAD = [0x11, 0x4d, 0x9b, 0x74]
const SEEK = [0x4d, 0xbb]
const SEEK_ID = [0x53, 0xab]
const SEEK_POSITION = [0x53, 0xac]
const VOID = [0xec]
const INFO = [0x15, 0x49, 0xa9, 0x66]
const TRACKS = [0x16, 0x54, 0xae, 0x6b]
const CUES = [0x1c, 0x53, 0xbb, 0x6b]

function element(id: number[], payload: Buffer): Buffer {
  const size = Buffer.alloc(8)
  size.writeBigUInt64BE(BigInt(payload.length) | 0x01n << 56n)
  return Buffer.concat([Buffer.from(id), size, payload])
}

function seek(target: number[]): Buffer {
  return element(SEEK, Buffer.concat([element(SEEK_ID, Buffer.from(target)), element(SEEK_POSITION, Buffer.from([0x10]))]))
}

function matroska(...segmentChildren: Buffer[]): Buffer {
  return Buffer.concat([element(EBML, Buffer.alloc(4)), element(SEGMENT, Buffer.concat(segmentChildren))])
}

function missingIn(file: Buffer) {
  const read: ByteReader = (offset, length) => file.subarray(offset, offset + length)
  return missingSeekHeadTargets(read, file.length)
}

describe('missingSeekHeadTargets', () => {
  test('is empty when the first SeekHead references Info, Tracks and Cues', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.concat([seek(INFO), seek(TRACKS), seek(CUES)]))))).toEqual([])
  })

  test('lists all targets when the first SeekHead only points to another SeekHead', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(SEEK_HEAD))))).toEqual(['Info', 'Tracks', 'Cues'])
  })

  test('lists only the targets the SeekHead lacks', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(INFO))))).toEqual(['Tracks', 'Cues'])
  })

  test('skips a Void element before the SeekHead', () => {
    const seekHead = element(SEEK_HEAD, Buffer.concat([seek(INFO), seek(TRACKS), seek(CUES)]))
    expect(missingIn(matroska(element(VOID, Buffer.alloc(16)), seekHead))).toEqual([])
  })

  test('lists all targets when the segment starts without a SeekHead', () => {
    expect(missingIn(matroska(element(INFO, Buffer.alloc(8))))).toEqual(['Info', 'Tracks', 'Cues'])
  })

  test('is unknown for a file that is not Matroska', () => {
    expect(missingIn(Buffer.from('not a matroska file at all', 'latin1'))).toBe('unknown')
  })

  test('reads a segment of unknown size', () => {
    const seekHead = element(SEEK_HEAD, Buffer.concat([seek(INFO), seek(TRACKS), seek(CUES)]))
    const unknownSize = Buffer.from([...SEGMENT, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    expect(missingIn(Buffer.concat([element(EBML, Buffer.alloc(4)), unknownSize, seekHead]))).toEqual([])
  })

  test('ignores a Seek ID wider than an EBML ID', () => {
    const wide = element(SEEK, element(SEEK_ID, Buffer.from([0, ...INFO])))
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.concat([wide, seek(TRACKS), seek(CUES)]))))).toEqual(['Info'])
  })

  test('stops at a Seek whose size overruns the SeekHead', () => {
    const overrun = Buffer.concat([seek(INFO), Buffer.from([...SEEK, 0x88])])
    expect(missingIn(matroska(element(SEEK_HEAD, overrun)))).toEqual(['Tracks', 'Cues'])
  })

  test('is unknown for a SeekHead larger than the read limit', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.alloc(64 * 1024 + 1))))).toBe('unknown')
  })

  test('is unknown when the first byte is zero', () => {
    expect(missingIn(Buffer.alloc(32))).toBe('unknown')
  })

  test('is unknown for a truncated file', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(INFO))).subarray(0, 30))).toBe('unknown')
  })
})

describe('readMissingSeekHeadTargets', () => {
  test('reads the fixture written by mkvmerge', () => {
    expect(readMissingSeekHeadTargets(fixturePath('clip.mkv'))).toEqual([])
  })
})
