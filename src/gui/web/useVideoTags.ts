import { useCallback, useSyncExternalStore } from 'react'
import type { TagQueue, TagReading } from './tagQueue.ts'

/** The tag readings of the videos, read while the caller is mounted; `videos` must keep its identity between renders. */
export function useVideoTags(queue: TagQueue, videos: readonly string[]): TagReading[] {
  const subscribe = useCallback((listener: () => void) => queue.subscribe(videos, listener), [queue, videos])
  useSyncExternalStore(subscribe, queue.revision)
  return videos.map((video) => queue.snapshot(video))
}
