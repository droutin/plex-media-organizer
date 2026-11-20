import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { deleteTmdbCacheFiles, openTmdbCache, type TmdbCache } from './tmdbCache.ts'

const DAY_MS = 24 * 60 * 60 * 1000

let dir: string
let open: TmdbCache[]

function openCache(path: string, now?: () => number): TmdbCache {
  const cache = openTmdbCache(path, now)
  open.push(cache)
  return cache
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-tmdbcache-'))
  open = []
})

afterEach(async () => {
  for (const cache of open) cache.close()
  await rm(dir, { recursive: true, force: true })
})

describe('openTmdbCache', () => {
  test('returns undefined for a key that was never set', () => {
    expect(openCache(join(dir, 'cache.sqlite')).get('missing')).toBeUndefined()
  })

  test('creates missing parent directories', () => {
    const cache = openCache(join(dir, 'nested', 'cache.sqlite'))
    cache.set('k', 'v')
    expect(cache.get('k')).toBe('v')
  })

  test('an entry set by one cache is read by a second cache on the same file', () => {
    const cachePath = join(dir, 'cache.sqlite')
    openCache(cachePath).set('movie|inception|2010', { id: 27205 })
    expect(openCache(cachePath).get('movie|inception|2010')).toEqual({ id: 27205 })
  })

  test('set overwrites the value of an existing key', () => {
    const cache = openCache(join(dir, 'cache.sqlite'))
    cache.set('k', 1)
    cache.set('k', 2)
    expect(cache.get('k')).toBe(2)
  })

  test('expired entry is not returned and purged on open', () => {
    const cachePath = join(dir, 'cache.sqlite')
    const start = 1_000_000_000_000
    const writer = openCache(cachePath, () => start)
    writer.set('old', { id: 1 })
    writer.close()

    const withinTtl = openCache(cachePath, () => start + 29 * DAY_MS)
    expect(withinTtl.get('old')).toEqual({ id: 1 })
    withinTtl.close()

    openCache(cachePath, () => start + 31 * DAY_MS).close()

    // a clock back at the write time would return the row had the previous open not deleted it
    expect(openCache(cachePath, () => start).get('old')).toBeUndefined()
  })

  test('an entry past the TTL is not returned by a cache opened before it expired', () => {
    let current = 1_000_000_000_000
    const cache = openCache(join(dir, 'cache.sqlite'), () => current)
    cache.set('k', 'v')
    current += 31 * DAY_MS
    expect(cache.get('k')).toBeUndefined()
  })

  test('clear removes every entry', () => {
    const cache = openCache(join(dir, 'cache.sqlite'))
    cache.set('a', 1)
    cache.set('b', 2)
    cache.clear()
    expect(cache.get('a')).toBeUndefined()
    expect(cache.get('b')).toBeUndefined()
  })

  test('a corrupt file fails with its path', async () => {
    const cachePath = join(dir, 'cache.sqlite')
    await writeFile(cachePath, Buffer.alloc(4096, 0xab))
    expect(() => openTmdbCache(cachePath)).toThrow(`TMDb cache sa nedá otvoriť: ${cachePath}`)
    expect(() => openTmdbCache(cachePath)).toThrow('Skontroluj tmdbCachePath v konfigurácii; poškodený súbor vymaž alebo v GUI použi Nastavenia › Vymazať TMDb cache.')
  })

  test('deleting the cache files lets a corrupt file be opened again', async () => {
    const cachePath = join(dir, 'cache.sqlite')
    await writeFile(cachePath, Buffer.alloc(4096, 0xab))
    await writeFile(`${cachePath}-wal`, 'x')
    await writeFile(`${cachePath}-shm`, 'x')
    deleteTmdbCacheFiles(cachePath)
    expect(existsSync(`${cachePath}-wal`) || existsSync(`${cachePath}-shm`) || existsSync(cachePath)).toBe(false)
    const cache = openCache(cachePath)
    cache.set('k', 1)
    expect(cache.get('k')).toBe(1)
  })

  test('deleting files that do not exist is a no-op', () => {
    expect(() => deleteTmdbCacheFiles(join(dir, 'nothing.sqlite'))).not.toThrow()
  })
})
