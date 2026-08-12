import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface CacheEntry {
  value: unknown
  savedAt: number
}

export interface TmdbCache {
  get(key: string): unknown | undefined
  set(key: string, value: unknown): void
  save(): Promise<void>
}

const TTL_MS = 30 * 24 * 60 * 60 * 1000

export async function loadTmdbCache(cachePath: string): Promise<TmdbCache> {
  const entries = new Map<string, CacheEntry>()

  try {
    const raw = JSON.parse(await readFile(cachePath, 'utf8')) as Record<string, CacheEntry>
    const now = Date.now()
    for (const [key, entry] of Object.entries(raw)) {
      if (now - entry.savedAt < TTL_MS) entries.set(key, entry)
    }
  } catch {
    // no cache file yet, or unreadable: start empty
  }

  return {
    get(key) {
      return entries.get(key)?.value
    },
    set(key, value) {
      entries.set(key, { value, savedAt: Date.now() })
    },
    async save() {
      const cacheDir = dirname(cachePath)
      if (!existsSync(cacheDir)) await mkdir(cacheDir, { recursive: true })
      const raw: Record<string, CacheEntry> = {}
      for (const [key, entry] of entries) raw[key] = entry
      await writeFile(cachePath, JSON.stringify(raw), 'utf8')
    },
  }
}
