import type { VideoTags } from '../../core/library/videoTags.ts'
import { errorMessage } from '../../core/errors.ts'
import { hasApiCode } from './apiError.ts'

/** What is known about the tags of one video; `busy` waits for a run to end. */
export type TagReading = { kind: 'reading' } | { kind: 'busy' } | VideoTags

/** Reads tags only for subscribed videos and remembers the results. */
export interface TagQueue {
  /** `listener` runs when the reading of any of the videos changes; the returned function ends the interest in them. */
  subscribe(videos: readonly string[], listener: () => void): () => void
  /** The same object until the reading of the video changes. */
  snapshot(video: string): TagReading
  /** Grows with every change, a stable snapshot for a subscriber of many videos. */
  revision(): number
  /** Repeats the reads that a run held up; call when the run has ended or another one has begun. */
  resume(): void
  /** Drops what is remembered about videos that may have changed, all of them without an argument. */
  forget(videos?: readonly string[]): void
}

// a starting guess: 3 fill a show faster than one by one and start only a few helper programs at once
const MAX_READS = 3
const READING: TagReading = { kind: 'reading' }
const BUSY: TagReading = { kind: 'busy' }

export function createTagQueue(read: (video: string, signal: AbortSignal) => Promise<VideoTags>): TagQueue {
  const listeners = new Map<string, Set<() => void>>()
  const readings = new Map<string, TagReading>()
  const running = new Map<string, AbortController>()
  let revision = 0

  function pump(): void {
    for (const video of listeners.keys()) {
      if (running.size >= MAX_READS) return
      if (!readings.has(video) && !running.has(video)) void start(video)
    }
  }

  async function start(video: string): Promise<void> {
    const controller = new AbortController()
    running.set(video, controller)
    let reading: TagReading
    try {
      reading = await read(video, controller.signal)
    } catch (error) {
      reading = hasApiCode(error, 'busy') ? BUSY : { kind: 'failed', reason: errorMessage(error) }
    }
    // an aborted read may still answer; its place is already free
    if (running.get(video) !== controller) return
    running.delete(video)
    readings.set(video, reading)
    notify(video)
    pump()
  }

  function notify(video: string): void {
    revision += 1
    for (const listener of listeners.get(video) ?? []) listener()
  }

  function stop(video: string): void {
    running.get(video)?.abort()
    running.delete(video)
  }

  return {
    subscribe(videos, listener) {
      // two subscriptions may share one listener, each has to end on its own
      const subscription = () => listener()
      for (const video of videos) listeners.set(video, (listeners.get(video) ?? new Set()).add(subscription))
      pump()
      return () => {
        for (const video of videos) {
          const subscribed = listeners.get(video)
          subscribed?.delete(subscription)
          if (subscribed === undefined || subscribed.size > 0) continue
          listeners.delete(video)
          stop(video)
          // the next subscription tries what did not succeed again
          const reading = readings.get(video)
          if (reading === BUSY || reading?.kind === 'failed' || (reading?.kind === 'ok' && reading.audio === null)) readings.delete(video)
        }
        pump()
      }
    },
    snapshot: (video) => readings.get(video) ?? READING,
    revision: () => revision,
    resume() {
      // a read still on its way was asked during the earlier run and may yet answer busy
      for (const video of [...running.keys()]) stop(video)
      for (const [video, reading] of [...readings]) {
        if (reading !== BUSY) continue
        readings.delete(video)
        notify(video)
      }
      pump()
    },
    forget(videos = [...new Set([...readings.keys(), ...running.keys()])]) {
      for (const video of videos) {
        stop(video)
        readings.delete(video)
        notify(video)
      }
      pump()
    },
  }
}
