import { useEffect, useMemo } from 'react'
import { fetchImageBlobUrl } from './api.ts'

/** One blob URL per image path. A new `scope` gives a new loader and revokes the old one's URLs, as unmounting does. */
export function useImageCache(scope: unknown): (path: string) => Promise<string> {
  const { urls, load } = useMemo(() => {
    const urls = new Map<string, Promise<string>>()
    const load = (path: string) => {
      const cached = urls.get(path)
      if (cached !== undefined) return cached
      const loading = fetchImageBlobUrl(path)
      urls.set(path, loading)
      // A failed load is not kept, so the next view of the row tries again; the thumbnail reports the error.
      loading.catch(() => urls.delete(path))
      return loading
    }
    return { urls, load }
  }, [scope])

  useEffect(
    () => () => {
      for (const url of urls.values()) void url.then((loaded) => URL.revokeObjectURL(loaded), () => undefined)
      urls.clear()
    },
    [urls],
  )

  return load
}
