import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { ExplorerFields, RatingStars } from './explorerFields.ts'
import propertyStoreScript from './windowsPropertyStore.ps1' with { type: 'text' }

export type WindowsPropertyName =
  | 'System.Title'
  | 'System.Media.SubTitle'
  | 'System.Rating'
  | 'System.Keywords'
  | 'System.Comment'
  | 'System.Music.Artist'
  | 'System.Media.Year'
  | 'System.Music.Genre'
  | 'System.Video.Director'
  | 'System.Media.Producer'
  | 'System.Media.Writer'
  | 'System.Media.Publisher'
  | 'System.Media.ContentDistributor'
  | 'System.Media.AuthorUrl'
  | 'System.Media.PromotionUrl'
  | 'System.ParentalRating'
  | 'System.Music.Composer'

export type WindowsPropertyValue = string | string[] | number
export type WindowsPropertyValues = Partial<Record<WindowsPropertyName, WindowsPropertyValue>>

export const WINDOWS_RATING_BY_STARS: Record<RatingStars, number> = { 1: 1, 2: 25, 3: 50, 4: 75, 5: 99 }

/** The fields an MP4 holds as Windows properties. */
export type Mp4Field = Exclude<keyof ExplorerFields, 'releaseDate' | 'season' | 'episode'>

export const MP4_PROPERTY_BY_FIELD: Record<Mp4Field, WindowsPropertyName> = {
  title: 'System.Title',
  subtitle: 'System.Media.SubTitle',
  comment: 'System.Comment',
  year: 'System.Media.Year',
  genre: 'System.Music.Genre',
  directors: 'System.Video.Director',
  writers: 'System.Media.Writer',
  producers: 'System.Media.Producer',
  publisher: 'System.Media.Publisher',
  artists: 'System.Music.Artist',
  composers: 'System.Music.Composer',
  parentalRating: 'System.ParentalRating',
  ratingStars: 'System.Rating',
  keywords: 'System.Keywords',
  authorUrl: 'System.Media.AuthorUrl',
  promotionUrl: 'System.Media.PromotionUrl',
}

const CONTENT_DISTRIBUTOR = 'TMDb'
// the MP4 handler silently drops a multi-value artist vector; a single joined string is stored
const ARTIST_SEPARATOR = '; '

export function mp4PropertyValues(fields: ExplorerFields): WindowsPropertyValues {
  const values: WindowsPropertyValues = {}
  const setText = (name: WindowsPropertyName, value: string | null) => {
    if (value !== null && value !== '') values[name] = value
  }
  const setList = (name: WindowsPropertyName, list: string[]) => {
    if (list.length > 0) values[name] = list
  }
  setText(MP4_PROPERTY_BY_FIELD.title, fields.title)
  setText(MP4_PROPERTY_BY_FIELD.subtitle, fields.subtitle)
  setText(MP4_PROPERTY_BY_FIELD.comment, fields.comment)
  if (fields.year !== null) values[MP4_PROPERTY_BY_FIELD.year] = fields.year
  setText(MP4_PROPERTY_BY_FIELD.genre, fields.genre)
  setList(MP4_PROPERTY_BY_FIELD.directors, fields.directors)
  setList(MP4_PROPERTY_BY_FIELD.writers, fields.writers)
  setList(MP4_PROPERTY_BY_FIELD.producers, fields.producers)
  setText(MP4_PROPERTY_BY_FIELD.publisher, fields.publisher)
  setText(MP4_PROPERTY_BY_FIELD.artists, fields.artists.join(ARTIST_SEPARATOR))
  setList(MP4_PROPERTY_BY_FIELD.composers, fields.composers)
  setText(MP4_PROPERTY_BY_FIELD.parentalRating, fields.parentalRating)
  if (fields.ratingStars !== null) values[MP4_PROPERTY_BY_FIELD.ratingStars] = WINDOWS_RATING_BY_STARS[fields.ratingStars]
  setList(MP4_PROPERTY_BY_FIELD.keywords, fields.keywords)
  setText(MP4_PROPERTY_BY_FIELD.authorUrl, fields.authorUrl)
  setText(MP4_PROPERTY_BY_FIELD.promotionUrl, fields.promotionUrl)
  values['System.Media.ContentDistributor'] = CONTENT_DISTRIBUTOR
  return values
}

export class WindowsPropertyError extends Error {}

export interface WindowsPropertySession {
  write(path: string, values: WindowsPropertyValues): Promise<void>
  /** Aborting kills the PowerShell process, which ends the session. */
  read(path: string, names: WindowsPropertyName[], signal?: AbortSignal): Promise<Partial<Record<WindowsPropertyName, string>>>
  close(): Promise<void>
}

type SessionRequest =
  | { op: 'write'; path: string; values: WindowsPropertyValues }
  | { op: 'read'; path: string; names: WindowsPropertyName[] }

const SessionResponseSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  values: z.record(z.string(), z.string()).optional(),
})

async function* readLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of stream) {
    buffer += decoder.decode(chunk, { stream: true })
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      yield buffer.slice(0, newline).replace(/\r$/, '')
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
    }
  }
}

export async function openWindowsPropertySession(workDirectory: string): Promise<WindowsPropertySession> {
  const scriptPath = join(workDirectory, 'windowsPropertyStore.ps1')
  await writeFile(scriptPath, propertyStoreScript, 'utf8')
  const child = Bun.spawn(
    ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
    { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe', windowsHide: true },
  )
  const lines = readLines(child.stdout)
  // drained from the start so a chatty stderr cannot fill the pipe and block the session
  const stderrText = new Response(child.stderr).text()
  let queue: Promise<unknown> = Promise.resolve()
  let closed = false

  async function send(request: SessionRequest): Promise<Partial<Record<WindowsPropertyName, string>>> {
    if (closed) throw new WindowsPropertyError('PowerShell session je ukončená.')
    child.stdin.write(`${JSON.stringify(request)}\n`)
    await child.stdin.flush()
    const next = await lines.next()
    if (next.done) {
      closed = true
      const stderr = (await stderrText).trim()
      throw new WindowsPropertyError(`PowerShell session skončila. ${stderr}`.trim())
    }
    const response = SessionResponseSchema.parse(JSON.parse(next.value))
    if (!response.ok) throw new WindowsPropertyError(response.error ?? 'Neznáma chyba Windows Property System.')
    return response.values ?? {}
  }

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = queue.then(task, task)
    queue = result.catch(() => undefined)
    return result
  }

  return {
    write: (path, values) =>
      enqueue(async () => {
        await send({ op: 'write', path, values })
      }),
    read: (path, names, signal) =>
      enqueue(async () => {
        signal?.throwIfAborted()
        const kill = () => {
          closed = true
          child.kill()
        }
        signal?.addEventListener('abort', kill)
        try {
          return await send({ op: 'read', path, names })
        } catch (error) {
          if (!signal?.aborted) throw error
          await child.exited
          throw signal.reason
        } finally {
          signal?.removeEventListener('abort', kill)
        }
      }),
    close: async () => {
      if (!closed) {
        closed = true
        child.stdin.end()
      }
      await child.exited
    },
  }
}
