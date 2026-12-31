import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Loads the image once the thumbnail scrolls into view, and anew when `path` or `load` changes. */
export function PosterThumb({
  path,
  alt,
  load,
  className = 'thumb',
  placeholder,
}: {
  /** Null when there is no image; the placeholder stays. */
  path: string | null
  alt: string
  load: (path: string) => Promise<string>
  /** Gives the thumbnail its size. */
  className?: string
  /** Shown while there is no image to show. */
  placeholder?: ReactNode
}) {
  const holder = useRef<HTMLSpanElement>(null)
  // the url is null when the load failed
  const [result, setResult] = useState<{ path: string; load: typeof load; url: string | null } | null>(null)
  // a picture of another path or loader may be gone or out of date
  const current = result?.path === path && result.load === load ? result : null
  const src = current?.url ?? null
  const failed = current !== null && current.url === null

  useEffect(() => {
    const element = holder.current
    if (element === null || path === null) return
    let ignore = false
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      load(path).then(
        (url) => {
          if (!ignore) setResult({ path, load, url })
        },
        (error: unknown) => {
          if (ignore) return
          console.error(error)
          setResult({ path, load, url: null })
        },
      )
    })
    observer.observe(element)
    return () => {
      ignore = true
      observer.disconnect()
    }
  }, [path, load])

  return (
    <span ref={holder} className={className}>
      {src !== null ? <img src={src} alt={alt} /> : !failed && placeholder}
      {failed && (
        <span className="muted small" title="Plagát sa nenačítal.">
          !
        </span>
      )}
    </span>
  )
}
