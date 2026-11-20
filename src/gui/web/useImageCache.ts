import { useCallback, useEffect, useRef } from 'react'
import { fetchImageBlobUrl } from './api.ts'

/** One blob URL per image path; every URL is revoked when `scope` changes or the owner unmounts. */
export function useImageCache(scope: unknown): (path: string) => Promise<string> {
  const urls = useRef(new Map<string, Promise<string>>())

  useEffect(() => {
    const held = urls.current
    return () => {
      for (const url of held.values()) void url.then((loaded) => URL.revokeObjectURL(loaded), () => undefined)
      held.clear()
    }
  }, [scope])

  return useCallback((path: string) => {
    const cached = urls.current.get(path)
    if (cached !== undefined) return cached
    const loading = fetchImageBlobUrl(path)
    urls.current.set(path, loading)
    // A failed load is not kept, so the next view of the row tries again; the thumbnail reports the error.
    loading.catch(() => urls.current.delete(path))
    return loading
  }, [])
}
