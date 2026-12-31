import { useEffect, useRef, useState, type ReactNode } from 'react'

/** Loads the image once the thumbnail scrolls into view; `load` must keep its identity between renders. */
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
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const element = holder.current
    if (element === null || path === null) return
    let ignore = false
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return
      observer.disconnect()
      load(path).then(
        (url) => {
          if (!ignore) setSrc(url)
        },
        (error: unknown) => {
          if (ignore) return
          console.error(error)
          setFailed(true)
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
      {path !== null && src !== null ? <img src={src} alt={alt} /> : !failed && placeholder}
      {failed && (
        <span className="muted small" title="Plagát sa nenačítal.">
          !
        </span>
      )}
    </span>
  )
}
