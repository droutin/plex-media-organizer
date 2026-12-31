import { describe, expect, test } from 'bun:test'
import {
  CLUSTER,
  CRC32,
  CUES,
  element,
  INFO,
  matroska,
  seek,
  SEEK_HEAD,
  SEGMENT,
  TAGS,
  TRACKS,
  VOID,
} from '../testing/matroskaBytes.ts'
import { rebuildSeekHead, type HeaderFile } from './matroskaHeader.ts'
import { missingSeekHeadTargets } from './matroskaLayout.ts'

const info = element(INFO, Buffer.from('info'))
const tracks = element(TRACKS, Buffer.from('tracks'))
const frontTags = element(TAGS, Buffer.from('front tags'))
const tailTags = element(TAGS, Buffer.from('tail tags'))
const cues = element(CUES, Buffer.from('cues'))
const cluster = element(CLUSTER, Buffer.from('frames'))

interface TaggedLayout {
  voidBytes: number
  tracksPositionShift: number
  tailCues: Buffer
  mediaData: Buffer
  segmentStart: Buffer
}

const DEFAULT_LAYOUT: TaggedLayout = {
  voidBytes: 200,
  tracksPositionShift: 0,
  tailCues: cues,
  mediaData: cluster,
  segmentStart: Buffer.alloc(0),
}

// what mkvpropedit leaves behind: the first SeekHead points at a second one at the end of the file
function taggedFile(overrides: Partial<TaggedLayout> = {}): Buffer {
  const layout = { ...DEFAULT_LAYOUT, ...overrides }
  const firstSeekHead = (chainedAt: number) =>
    element(SEEK_HEAD, Buffer.concat([element(CRC32, Buffer.alloc(4)), seek(SEEK_HEAD, chainedAt)]))
  const infoAt = layout.segmentStart.length + firstSeekHead(0).length
  const tracksAt = infoAt + info.length
  const frontEnd = tracksAt + tracks.length + frontTags.length + element(VOID, Buffer.alloc(layout.voidBytes)).length
  const cuesAt = frontEnd + layout.mediaData.length
  const tagsAt = cuesAt + layout.tailCues.length
  const chainedAt = tagsAt + tailTags.length
  return matroska(
    layout.segmentStart,
    firstSeekHead(chainedAt),
    info,
    tracks,
    frontTags,
    element(VOID, Buffer.alloc(layout.voidBytes)),
    layout.mediaData,
    layout.tailCues,
    tailTags,
    element(
      SEEK_HEAD,
      Buffer.concat([
        seek(INFO, infoAt),
        seek(TRACKS, tracksAt + layout.tracksPositionShift),
        ...(layout.tailCues.length > 0 ? [seek(CUES, cuesAt)] : []),
        seek(TAGS, tagsAt),
      ]),
    ),
  )
}

function withUnknownSegmentSize(file: Buffer): Buffer {
  const changed = Buffer.from(file)
  changed.fill(0xff, changed.indexOf(Buffer.from(SEGMENT)) + SEGMENT.length + 1, changed.indexOf(Buffer.from(SEEK_HEAD)))
  return changed
}

/** An in-memory disk; `store` decides what each write leaves on it, counted from 1. */
function memoryFile(bytes: Buffer, store: (written: Buffer, writeNumber: number) => Buffer = (written) => written): HeaderFile {
  let writes = 0
  return {
    size: bytes.length,
    read: (offset, length) => Buffer.from(bytes.subarray(offset, offset + length)),
    write: (written, offset) => {
      writes += 1
      store(written, writes).copy(bytes, offset)
    },
  }
}

function corrupted(written: Buffer): Buffer {
  const changed = Buffer.from(written)
  changed.fill(0, 20, 40)
  return changed
}

describe('rebuildSeekHead', () => {
  test.each<[string, number]>([
    ['much space', 200],
    ['a rest that needs an 8-byte Void size', 167],
    ['the smallest possible Void', 40],
    ['no space left over', 38],
  ])('completes the only SeekHead and leaves the media data and the file size as they were with %s', (_case, voidBytes) => {
    const before = taggedFile({ voidBytes })
    const bytes = Buffer.from(before)
    expect(rebuildSeekHead(memoryFile(bytes))).toEqual({ kind: 'rebuilt', warning: '' })

    expect(missingSeekHeadTargets((offset, length) => bytes.subarray(offset, offset + length), bytes.length)).toEqual([])
    const mediaStart = before.indexOf(cluster)
    const chainedAt = before.lastIndexOf(Buffer.from(SEEK_HEAD))
    expect(bytes.length).toBe(before.length)
    expect(bytes.subarray(mediaStart, chainedAt).equals(before.subarray(mediaStart, chainedAt))).toBe(true)
    expect(bytes.lastIndexOf(Buffer.from(SEEK_HEAD))).toBe(bytes.indexOf(Buffer.from(SEEK_HEAD)))
    expect(bytes[chainedAt]).toBe(VOID[0]!)
  })

  test('keeps every Tags element and lists each of them', () => {
    const bytes = taggedFile()
    rebuildSeekHead(memoryFile(bytes))
    const dataStart = bytes.indexOf(Buffer.from(SEEK_HEAD))
    const header = bytes.subarray(dataStart, bytes.indexOf(info))
    for (const tags of [frontTags, tailTags]) {
      const position = Buffer.alloc(8)
      position.writeBigUInt64BE(BigInt(bytes.indexOf(tags) - dataStart))
      expect(header.includes(position)).toBe(true)
    }
  })

  test.each<[string, Buffer]>([
    ['the elements do not fit before the first Cluster', taggedFile({ voidBytes: 37 })],
    ['one byte is left over, too little for a Void', taggedFile({ voidBytes: 39 })],
    ['the Segment has an unknown size', withUnknownSegmentSize(taggedFile())],
    ['the Segment has its own CRC-32', taggedFile({ segmentStart: element(CRC32, Buffer.alloc(4)) })],
    ['a seek target points at something else', taggedFile({ tracksPositionShift: 1 })],
    ['there is no Cluster', taggedFile({ mediaData: Buffer.alloc(0) })],
    ['there are no Cues', taggedFile({ tailCues: Buffer.alloc(0) })],
    ['the file is not Matroska', Buffer.from('not a matroska file at all')],
  ])('writes nothing when %s', (_case, before) => {
    const bytes = Buffer.from(before)
    expect(rebuildSeekHead(memoryFile(bytes))).toEqual({ kind: 'notPossible' })
    expect(bytes.equals(before)).toBe(true)
  })

  test('puts the original bytes back when the written header does not pass the check', () => {
    const before = taggedFile()
    const bytes = Buffer.from(before)
    const outcome = rebuildSeekHead(memoryFile(bytes, (written, write) => (write === 1 ? corrupted(written) : written)))
    expect(outcome.kind).toBe('restored')
    expect(bytes.equals(before)).toBe(true)
  })

  test('says the header is damaged when the original bytes cannot be put back', () => {
    const outcome = rebuildSeekHead(
      memoryFile(taggedFile(), (written, write) => {
        if (write > 1) throw new Error('disk odpojený')
        return corrupted(written)
      }),
    )
    expect(outcome).toMatchObject({ kind: 'damaged' })
    expect(outcome.kind === 'damaged' ? outcome.error : '').toContain('disk odpojený')
  })

  test('stays rebuilt with a warning when only the old SeekHead cannot be cleared', () => {
    const bytes = taggedFile()
    const outcome = rebuildSeekHead(
      memoryFile(bytes, (written, write) => {
        if (write > 1) throw new Error('disk odpojený')
        return written
      }),
    )
    expect(outcome.kind).toBe('rebuilt')
    expect(outcome.kind === 'rebuilt' ? outcome.warning : '').toContain('disk odpojený')
    expect(missingSeekHeadTargets((offset, length) => bytes.subarray(offset, offset + length), bytes.length)).toEqual([])
  })
})
