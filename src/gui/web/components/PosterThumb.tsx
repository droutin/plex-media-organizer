import { useEffect, useRef, useState } from 'react'

/** Loads the image once the thumbnail scrolls into view; `load` must keep its identity between renders. */
export function PosterThumb({ path, alt, load }: { path: string; alt: string; load: (path: string) => Promise<string> }) {
  const holder = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const element = holder.current
    if (element === null) return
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
    <span ref={holder} className="thumb">
      {src !== null && <img src={src} alt={alt} />}
      {failed && (
        <span className="muted small" title="Plagát sa nenačítal.">
          !
        </span>
      )}
    </span>
  )
}
