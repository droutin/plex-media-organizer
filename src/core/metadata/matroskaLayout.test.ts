import { describe, expect, test } from 'bun:test'
import {
  CUES,
  EBML,
  element,
  INFO,
  matroska,
  seek,
  SEEK,
  SEEK_HEAD,
  SEEK_ID,
  SEGMENT,
  TRACKS,
  VOID,
} from '../testing/matroskaBytes.ts'
import { fixturePath } from './fixtures/fixtures.ts'
import { missingSeekHeadTargets, readMissingSeekHeadTargets } from './matroskaLayout.ts'
import type { ByteReader } from './mp4Layout.ts'

function missingIn(file: Buffer) {
  const read: ByteReader = (offset, length) => file.subarray(offset, offset + length)
  return missingSeekHeadTargets(read, file.length)
}

describe('missingSeekHeadTargets', () => {
  test('is empty when the first SeekHead references Info, Tracks and Cues', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.concat([seek(INFO, 0x10), seek(TRACKS, 0x10), seek(CUES, 0x10)]))))).toEqual([])
  })

  test('lists all targets when the first SeekHead only points to another SeekHead', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(SEEK_HEAD, 0x10))))).toEqual(['Info', 'Tracks', 'Cues'])
  })

  test('lists only the targets the SeekHead lacks', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(INFO, 0x10))))).toEqual(['Tracks', 'Cues'])
  })

  test('skips a Void element before the SeekHead', () => {
    const seekHead = element(SEEK_HEAD, Buffer.concat([seek(INFO, 0x10), seek(TRACKS, 0x10), seek(CUES, 0x10)]))
    expect(missingIn(matroska(element(VOID, Buffer.alloc(16)), seekHead))).toEqual([])
  })

  test('lists all targets when the segment starts without a SeekHead', () => {
    expect(missingIn(matroska(element(INFO, Buffer.alloc(8))))).toEqual(['Info', 'Tracks', 'Cues'])
  })

  test('is unknown for a file that is not Matroska', () => {
    expect(missingIn(Buffer.from('not a matroska file at all', 'latin1'))).toBe('unknown')
  })

  test('reads a segment of unknown size', () => {
    const seekHead = element(SEEK_HEAD, Buffer.concat([seek(INFO, 0x10), seek(TRACKS, 0x10), seek(CUES, 0x10)]))
    const unknownSize = Buffer.from([...SEGMENT, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    expect(missingIn(Buffer.concat([element(EBML, Buffer.alloc(4)), unknownSize, seekHead]))).toEqual([])
  })

  test('ignores a Seek ID wider than an EBML ID', () => {
    const wide = element(SEEK, element(SEEK_ID, Buffer.from([0, ...INFO])))
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.concat([wide, seek(TRACKS, 0x10), seek(CUES, 0x10)]))))).toEqual(['Info'])
  })

  test('stops at a Seek whose size overruns the SeekHead', () => {
    const overrun = Buffer.concat([seek(INFO, 0x10), Buffer.from([...SEEK, 0x88])])
    expect(missingIn(matroska(element(SEEK_HEAD, overrun)))).toEqual(['Tracks', 'Cues'])
  })

  test('is unknown for a SeekHead larger than the read limit', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, Buffer.alloc(64 * 1024 + 1))))).toBe('unknown')
  })

  test('is unknown when the first byte is zero', () => {
    expect(missingIn(Buffer.alloc(32))).toBe('unknown')
  })

  test('is unknown for a truncated file', () => {
    expect(missingIn(matroska(element(SEEK_HEAD, seek(INFO, 0x10))).subarray(0, 30))).toBe('unknown')
  })
})

describe('readMissingSeekHeadTargets', () => {
  test('reads the fixture written by mkvmerge', () => {
    expect(readMissingSeekHeadTargets(fixturePath('clip.mkv'))).toEqual([])
  })
})
