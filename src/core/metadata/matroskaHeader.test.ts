import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
import { rebuildSeekHead, rebuildSeekHeadInPlace, type HeaderFile } from './matroskaHeader.ts'
import { missingSeekHeadTargets } from './matroskaLayout.ts'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'plexorg-header-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const VIDEO = 'D:\\Filmy\\Žena.mkv'
const backupDir = () => join(dir, 'backup')
const backup = () => ({ dir: backupDir(), videoPath: VIDEO })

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
    expect(rebuildSeekHead(memoryFile(bytes), backup())).toEqual({ kind: 'rebuilt', warning: '' })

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
    rebuildSeekHead(memoryFile(bytes), backup())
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
    expect(rebuildSeekHead(memoryFile(bytes), backup())).toEqual({ kind: 'notPossible' })
    expect(bytes.equals(before)).toBe(true)
  })

  test('puts the original bytes back when the written header does not pass the check', () => {
    const before = taggedFile()
    const bytes = Buffer.from(before)
    const outcome = rebuildSeekHead(memoryFile(bytes, (written, write) => (write === 1 ? corrupted(written) : written)), backup())
    expect(outcome.kind).toBe('restored')
    expect(bytes.equals(before)).toBe(true)
    expect(existsSync(backupDir())).toBe(false)
  })

  test('counts as restored when the write fails after the original bytes are back', () => {
    const before = taggedFile()
    const bytes = Buffer.from(before)
    const disk = memoryFile(bytes, (written, write) => (write === 1 ? corrupted(written) : written))
    const outcome = rebuildSeekHead(
      {
        ...disk,
        write: (written, offset) => {
          disk.write(written, offset)
          throw new Error('fsync zlyhal')
        },
      },
      backup(),
    )
    expect(outcome.kind).toBe('restored')
    expect(bytes.equals(before)).toBe(true)
  })

  test('keeps the original bytes in a file when they cannot be put back, and says where', () => {
    const before = taggedFile()
    const outcome = rebuildSeekHead(
      memoryFile(Buffer.from(before), (written, write) => {
        if (write > 1) throw new Error('disk odpojený')
        return corrupted(written)
      }),
      backup(),
    )
    expect(outcome).toMatchObject({ kind: 'damaged' })
    const error = outcome.kind === 'damaged' ? outcome.error : ''
    expect(error).toContain('disk odpojený')

    const [name] = readdirSync(backupDir())
    const saved = readFileSync(join(backupDir(), name!))
    const lineEnd = saved.indexOf('\n')
    const offset = before.indexOf(Buffer.from(SEEK_HEAD))
    expect(JSON.parse(saved.subarray(0, lineEnd).toString())).toEqual({ video: VIDEO, offset })
    expect(saved.subarray(lineEnd + 1).equals(before.subarray(offset, before.indexOf(cluster)))).toBe(true)
    expect(error).toContain(join(backupDir(), name!))
    expect(error).toContain(String(offset))
  })

  test('writes nothing when the original bytes cannot be saved first', () => {
    writeFileSync(backupDir(), 'in the way')
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined)
    const before = taggedFile()
    const bytes = Buffer.from(before)
    expect(rebuildSeekHead(memoryFile(bytes), backup())).toEqual({ kind: 'notPossible' })
    expect(bytes.equals(before)).toBe(true)
    expect(String(warned.mock.calls[0]?.[0])).toContain(VIDEO)
    warned.mockRestore()
  })

  test('stays rebuilt with a warning when only the old SeekHead cannot be cleared', () => {
    const bytes = taggedFile()
    const outcome = rebuildSeekHead(
      memoryFile(bytes, (written, write) => {
        if (write > 1) throw new Error('disk odpojený')
        return written
      }),
      backup(),
    )
    expect(outcome.kind).toBe('rebuilt')
    expect(outcome.kind === 'rebuilt' ? outcome.warning : '').toContain('disk odpojený')
    expect(missingSeekHeadTargets((offset, length) => bytes.subarray(offset, offset + length), bytes.length)).toEqual([])
  })
})

describe('rebuildSeekHeadInPlace', () => {
  test('rebuilds a file on disk and leaves no saved header behind', () => {
    const video = join(dir, 'movie.mkv')
    writeFileSync(video, taggedFile())
    expect(rebuildSeekHeadInPlace(video, backupDir())).toEqual({ kind: 'rebuilt', warning: '' })
    expect(existsSync(backupDir())).toBe(false)
  })

  test('is not possible for a file that must not be written', () => {
    const video = join(dir, 'movie.mkv')
    writeFileSync(video, taggedFile())
    chmodSync(video, 0o444)
    expect(rebuildSeekHeadInPlace(video, backupDir())).toEqual({ kind: 'notPossible' })
    chmodSync(video, 0o666)
  })

  test('throws when the file cannot be opened for another reason', () => {
    expect(() => rebuildSeekHeadInPlace(join(dir, 'gone.mkv'), backupDir())).toThrow('ENOENT')
  })
})
