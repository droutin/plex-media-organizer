import { Database } from 'bun:sqlite'
import { rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { ensureDirectory } from './paths.ts'

export interface TmdbCache {
  get(key: string): unknown | undefined
  set(key: string, value: unknown): void
  clear(): void
  close(): void
}

const TTL_MS = 30 * 24 * 60 * 60 * 1000

interface EntryRow {
  value: string
  saved_at: number
}

export function openTmdbCache(cachePath: string, now: () => number = Date.now): TmdbCache {
  const db = openDatabase(cachePath, now)
  const select = db.query<EntryRow, [string]>('SELECT value, saved_at FROM entries WHERE key = ?')
  const upsert = db.query<unknown, [string, string, number]>(
    'INSERT OR REPLACE INTO entries (key, value, saved_at) VALUES (?, ?, ?)',
  )

  return {
    get(key) {
      const row = select.get(key)
      if (row === null || now() - row.saved_at >= TTL_MS) return undefined
      const value: unknown = JSON.parse(row.value)
      return value
    },
    set(key, value) {
      upsert.run(key, JSON.stringify(value), now())
    },
    clear() {
      db.run('DELETE FROM entries')
    },
    close() {
      db.close()
    },
  }
}

/** Removes the cache database with its write-ahead log and shared-memory files, so a corrupt cache can be recreated. */
export function deleteTmdbCacheFiles(cachePath: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(`${cachePath}${suffix}`, { force: true })
}

function openDatabase(cachePath: string, now: () => number): Database {
  let db: Database | undefined
  try {
    ensureDirectory(dirname(cachePath))
    db = new Database(cachePath, { create: true })
    db.run('PRAGMA journal_mode = WAL')
    db.run('CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY, value TEXT NOT NULL, saved_at INTEGER NOT NULL)')
    db.run('DELETE FROM entries WHERE saved_at <= ?', [now() - TTL_MS])
    return db
  } catch (error) {
    db?.close()
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`TMDb cache sa nedá otvoriť: ${cachePath} (${reason}). Skontroluj tmdbCachePath v konfigurácii; poškodený súbor vymaž alebo v GUI použi Nastavenia › Vymazať TMDb cache.`, { cause: error })
  }
}
