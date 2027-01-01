import { describe, expect, test } from 'bun:test'
import type { VideoTags } from '../../core/library/videoTags.ts'
import { ApiError } from './apiError.ts'
import { createTagQueue } from './tagQueue.ts'

const TAGS: VideoTags = { kind: 'ok', container: 'MKV', fields: [], other: [], hasCover: false, audio: [] }
const VIDEOS = ['a', 'b', 'c', 'd', 'e']

/** A server whose answers the test gives one by one. */
function setup() {
  const reads: Array<{ video: string; signal: AbortSignal; answer: (result?: VideoTags | Error) => Promise<void> }> = []
  const queue = createTagQueue((video, signal) => {
    const { promise, resolve, reject } = Promise.withResolvers<VideoTags>()
    const answer = async (result: VideoTags | Error = TAGS) => {
      if (result instanceof Error) reject(result)
      else resolve(result)
      await Bun.sleep(0)
    }
    reads.push({ video, signal, answer })
    return promise
  })
  return { queue, reads, asked: () => reads.map((read) => read.video) }
}

describe('tag queue', () => {
  test('reads at most three videos at once and remembers the answers', async () => {
    const { queue, reads, asked } = setup()
    const stop = queue.subscribe(VIDEOS, () => {})
    expect(asked()).toEqual(['a', 'b', 'c'])
    await reads[0]!.answer()
    expect(asked()).toEqual(['a', 'b', 'c', 'd'])
    stop()
    queue.subscribe(['a'], () => {})
    expect(queue.snapshot('a')).toBe(TAGS)
    expect(asked()).toHaveLength(4)
  })

  test('stops reading what nobody waits for any more', async () => {
    const { queue, reads, asked } = setup()
    const stop = queue.subscribe(VIDEOS, () => {})
    stop()
    expect(reads.map((read) => read.signal.aborted)).toEqual([true, true, true])
    await reads[0]!.answer()
    expect(queue.snapshot('a')).toEqual({ kind: 'reading' })
    expect(asked()).toEqual(['a', 'b', 'c'])
  })

  test('asks again after a run for what was busy', async () => {
    const { queue, reads, asked } = setup()
    let changes = 0
    queue.subscribe(['a'], () => (changes += 1))
    await reads[0]!.answer(new ApiError('busy', 409, 'Beží beh.'))
    expect(queue.snapshot('a')).toEqual({ kind: 'busy' })
    queue.resume()
    expect(asked()).toEqual(['a', 'a'])
    await reads[1]!.answer()
    expect(queue.snapshot('a')).toBe(TAGS)
    expect(changes).toBe(3)
  })

  test.each<[string, VideoTags | Error]>([
    ['a failed read', new Error('locked')],
    ['a read without the audio tracks', { ...TAGS, audio: null }],
  ])('tries %s again once someone asks anew', async (_case, result) => {
    const { queue, reads, asked } = setup()
    const stop = queue.subscribe(['a'], () => {})
    await reads[0]!.answer(result)
    stop()
    queue.subscribe(['a'], () => {})
    expect(asked()).toEqual(['a', 'a'])
  })

  test('reads a forgotten video again', async () => {
    const { queue, reads, asked } = setup()
    queue.subscribe(['a'], () => {})
    await reads[0]!.answer()
    queue.forget(['a'])
    expect(queue.snapshot('a')).toEqual({ kind: 'reading' })
    expect(asked()).toEqual(['a', 'a'])
  })
})
