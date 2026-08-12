import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTmdbCache } from './tmdbCache.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-tmdbcache-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('loadTmdbCache', () => {
  test('returns undefined for a key that was never set', async () => {
    const cache = await loadTmdbCache(join(dir, 'cache.json'))
    expect(cache.get('missing')).toBeUndefined()
  })

  test('set then get returns the stored value within the same instance', async () => {
    const cache = await loadTmdbCache(join(dir, 'cache.json'))
    cache.set('movie|inception|2010', { id: 27205 })
    expect(cache.get('movie|inception|2010')).toEqual({ id: 27205 })
  })

  test('save then reload round-trips entries from disk', async () => {
    const cachePath = join(dir, 'cache.json')
    const cache = await loadTmdbCache(cachePath)
    cache.set('movie|inception|2010', { id: 27205 })
    await cache.save()

    const reloaded = await loadTmdbCache(cachePath)
    expect(reloaded.get('movie|inception|2010')).toEqual({ id: 27205 })
  })

  test('creates missing parent directories on save', async () => {
    const cachePath = join(dir, 'nested', 'cache.json')
    const cache = await loadTmdbCache(cachePath)
    cache.set('k', 'v')
    await cache.save()
    const reloaded = await loadTmdbCache(cachePath)
    expect(reloaded.get('k')).toBe('v')
  })

  test('starts empty when the cache file does not exist yet', async () => {
    const cache = await loadTmdbCache(join(dir, 'does-not-exist.json'))
    expect(cache.get('anything')).toBeUndefined()
    await cache.save()
  })

  test('ignores entries older than the 30-day TTL', async () => {
    const cachePath = join(dir, 'cache.json')
    const staleTimestamp = Date.now() - 31 * 24 * 60 * 60 * 1000
    await writeFile(
      cachePath,
      JSON.stringify({ 'movie|old|1999': { value: { id: 1 }, savedAt: staleTimestamp } }),
      'utf8',
    )
    const cache = await loadTmdbCache(cachePath)
    expect(cache.get('movie|old|1999')).toBeUndefined()
  })

  test('keeps entries within the 30-day TTL', async () => {
    const cachePath = join(dir, 'cache.json')
    const freshTimestamp = Date.now() - 1 * 24 * 60 * 60 * 1000
    await writeFile(
      cachePath,
      JSON.stringify({ 'movie|fresh|2020': { value: { id: 2 }, savedAt: freshTimestamp } }),
      'utf8',
    )
    const cache = await loadTmdbCache(cachePath)
    expect(cache.get('movie|fresh|2020')).toEqual({ id: 2 })
  })
})
