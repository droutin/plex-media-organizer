# TMDb Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add optional TMDb-backed enrichment so movies/TV episodes with missing years or Slovak/Czech titles get English canonical titles, correct release years, and English episode names — falling back to today's pure local-filename parsing whenever TMDb is disabled, unreachable, or finds no match.

**Architecture:** Two new leaf modules (`tmdbClient.ts` HTTP wrapper, `tmdbCache.ts` JSON file cache) feed a new orchestrator (`enrichment.ts`) that does a lightweight local pre-parse to find search seeds, queries TMDb (deduped, cached, concurrency-limited, circuit-broken on repeated network failure), and returns a `Map<fileKey, TitleOverride>`. `parseMovie.ts`/`parseTvEpisode.ts` gain an **optional** override parameter (fully backward compatible). `computePlan` gains an optional `titleOverrides` input (same DI pattern as its existing `destinationExists` callback) and stays synchronous. `buildPlan` (already async) orchestrates scan → enrichment → compute. A new Ink screen shows lookup progress; the config wizard gains two new steps.

**Tech Stack:** TypeScript, Bun (`bun:test`, global `fetch`), Ink/React, zod. No new npm dependencies.

## Global Constraints

- TMDb v3 REST API (`api_key` query param auth), `language=en-US` on every request.
- Zero new npm dependencies — use global `fetch` and hand-rolled concurrency/cache helpers.
- Every new/changed function in `src/core/` must stay synchronous where the spec says so (`computePlan` never becomes `async`) and asynchronous only where network I/O is genuinely involved.
- All 74 pre-existing tests must keep passing unchanged; `parseMovie`/`parseTvEpisode`/`computePlan`/`buildPlan` must behave byte-identically when called without the new optional parameters.
- No new interactive disambiguation in the TUI — TMDb match selection is always automatic (best/year-matching result).
- Slovak UI strings, matching the existing tone (see `ConfigWizard.tsx`, `main.ts` for examples).
- Circuit breaker: 3 consecutive `TmdbNetworkError`s during one `buildTitleOverrides` run stop all further TMDb calls for that run.
- TMDb search/lookup concurrency limit: 4 simultaneous in-flight requests.
- Cache TTL: 30 days.
- Commit after every task (see repo's commit-message conventions in the user's global CLAUDE.md — subject-only, Karma convention, no trailers).

---

### Task 1: TMDb HTTP client

**Files:**
- Create: `src/core/tmdbClient.ts`
- Test: `src/core/tmdbClient.test.ts`

**Interfaces:**
- Produces: `TmdbNetworkError` (class extends `Error`), `TmdbMovieResult { id: number; title: string; releaseYear: number | null }`, `TmdbTvResult { id: number; name: string; firstAirYear: number | null }`, `TmdbClient { searchMovie(query: string, year: number | null): Promise<TmdbMovieResult[]>; searchTv(query: string): Promise<TmdbTvResult[]>; getEpisodeName(showId: number, season: number, episode: number): Promise<string | null> }`, `createTmdbClient(apiKey: string): TmdbClient`.

- [ ] **Step 1: Write the failing test**

Create `src/core/tmdbClient.test.ts`:

```ts
import { afterEach, describe, expect, test } from 'bun:test'
import { createTmdbClient, TmdbNetworkError } from './tmdbClient.ts'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function mockFetchOnce(status: number, body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch
}

function mockFetchSequence(responses: Array<{ status: number; body: unknown }>) {
  let call = 0
  globalThis.fetch = (async () => {
    const response = responses[call] ?? responses[responses.length - 1]!
    call += 1
    return new Response(JSON.stringify(response.body), { status: response.status })
  }) as typeof fetch
}

describe('createTmdbClient', () => {
  describe('searchMovie', () => {
    test('maps TMDb results to TmdbMovieResult with a parsed release year', async () => {
      mockFetchOnce(200, { results: [{ id: 27205, title: 'Inception', release_date: '2010-07-15' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('Počiatok', 2010)
      expect(results).toEqual([{ id: 27205, title: 'Inception', releaseYear: 2010 }])
    })

    test('returns a null release year when release_date is missing', async () => {
      mockFetchOnce(200, { results: [{ id: 1, title: 'No Date' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('query', null)
      expect(results[0]?.releaseYear).toBeNull()
    })

    test('returns an empty array when TMDb finds no results', async () => {
      mockFetchOnce(200, { results: [] })
      const client = createTmdbClient('test-key')
      expect(await client.searchMovie('nothing', null)).toEqual([])
    })

    test('retries once on HTTP 429 and succeeds', async () => {
      mockFetchSequence([
        { status: 429, body: {} },
        { status: 200, body: { results: [{ id: 5, title: 'Retried', release_date: '2020-01-01' }] } },
      ])
      const client = createTmdbClient('test-key')
      const results = await client.searchMovie('query', null)
      expect(results).toEqual([{ id: 5, title: 'Retried', releaseYear: 2020 }])
    })

    test('throws TmdbNetworkError when fetch rejects', async () => {
      globalThis.fetch = (async () => {
        throw new Error('offline')
      }) as typeof fetch
      const client = createTmdbClient('test-key')
      await expect(client.searchMovie('query', null)).rejects.toThrow(TmdbNetworkError)
    })

    test('throws TmdbNetworkError on a non-ok, non-429 response', async () => {
      mockFetchOnce(500, {})
      const client = createTmdbClient('test-key')
      await expect(client.searchMovie('query', null)).rejects.toThrow(TmdbNetworkError)
    })
  })

  describe('searchTv', () => {
    test('maps TMDb results to TmdbTvResult with a parsed first-air year', async () => {
      mockFetchOnce(200, { results: [{ id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('Hra o tróny')
      expect(results).toEqual([{ id: 1399, name: 'Game of Thrones', firstAirYear: 2011 }])
    })

    test('returns a null first-air year when first_air_date is missing', async () => {
      mockFetchOnce(200, { results: [{ id: 2, name: 'Unaired' }] })
      const client = createTmdbClient('test-key')
      const results = await client.searchTv('query')
      expect(results[0]?.firstAirYear).toBeNull()
    })
  })

  describe('getEpisodeName', () => {
    test('returns the English episode name', async () => {
      mockFetchOnce(200, { name: 'Winter Is Coming' })
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 1, 1)).toBe('Winter Is Coming')
    })

    test('returns null when TMDb has no translation (placeholder name)', async () => {
      mockFetchOnce(200, { name: 'Episode 5' })
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 1, 5)).toBeNull()
    })

    test('returns null on HTTP 404', async () => {
      mockFetchOnce(404, {})
      const client = createTmdbClient('test-key')
      expect(await client.getEpisodeName(1399, 99, 1)).toBeNull()
    })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/core/tmdbClient.test.ts`
Expected: FAIL — `./tmdbClient.ts` does not exist.

- [ ] **Step 3: Write the implementation**

Create `src/core/tmdbClient.ts`:

```ts
export class TmdbNetworkError extends Error {}

export interface TmdbMovieResult {
  id: number
  title: string
  releaseYear: number | null
}

export interface TmdbTvResult {
  id: number
  name: string
  firstAirYear: number | null
}

export interface TmdbClient {
  searchMovie(query: string, year: number | null): Promise<TmdbMovieResult[]>
  searchTv(query: string): Promise<TmdbTvResult[]>
  getEpisodeName(showId: number, season: number, episode: number): Promise<string | null>
}

const BASE_URL = 'https://api.themoviedb.org/3'
const EPISODE_PLACEHOLDER_PATTERN = /^Episode\s+\d+$/i

function yearFromDate(date: string | undefined): number | null {
  return date && date.length >= 4 ? Number(date.slice(0, 4)) : null
}

async function fetchJson(url: string): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new TmdbNetworkError(`TMDb požiadavka zlyhala: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, 500))
    try {
      response = await fetch(url)
    } catch (error) {
      throw new TmdbNetworkError(`TMDb požiadavka zlyhala: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (response.status === 404) return null
  if (!response.ok) {
    throw new TmdbNetworkError(`TMDb odpovedalo HTTP ${response.status}`)
  }
  return response.json()
}

export function createTmdbClient(apiKey: string): TmdbClient {
  return {
    async searchMovie(query, year) {
      const params = new URLSearchParams({ api_key: apiKey, query, language: 'en-US', include_adult: 'false' })
      if (year !== null) params.set('primary_release_year', String(year))
      const data = (await fetchJson(`${BASE_URL}/search/movie?${params}`)) as { results?: unknown[] } | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; title: string; release_date?: string }
        return { id: item.id, title: item.title, releaseYear: yearFromDate(item.release_date) }
      })
    },

    async searchTv(query) {
      const params = new URLSearchParams({ api_key: apiKey, query, language: 'en-US' })
      const data = (await fetchJson(`${BASE_URL}/search/tv?${params}`)) as { results?: unknown[] } | null
      const results = data?.results ?? []
      return results.map((raw) => {
        const item = raw as { id: number; name: string; first_air_date?: string }
        return { id: item.id, name: item.name, firstAirYear: yearFromDate(item.first_air_date) }
      })
    },

    async getEpisodeName(showId, season, episode) {
      const params = new URLSearchParams({ api_key: apiKey, language: 'en-US' })
      const data = (await fetchJson(
        `${BASE_URL}/tv/${showId}/season/${season}/episode/${episode}?${params}`,
      )) as { name?: string } | null
      const name = data?.name?.trim() ?? ''
      if (name === '' || EPISODE_PLACEHOLDER_PATTERN.test(name)) return null
      return name
    },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test src/core/tmdbClient.test.ts`
Expected: PASS, all cases green.

- [ ] **Step 5: Commit**

```bash
git add src/core/tmdbClient.ts src/core/tmdbClient.test.ts
git commit -m "feat: add TMDb HTTP client"
```

---

### Task 2: TMDb result cache

**Files:**
- Create: `src/core/tmdbCache.ts`
- Test: `src/core/tmdbCache.test.ts`

**Interfaces:**
- Produces: `TmdbCache { get(key: string): unknown | undefined; set(key: string, value: unknown): void; save(): Promise<void> }`, `loadTmdbCache(cachePath: string): Promise<TmdbCache>`.

- [ ] **Step 1: Write the failing test**

Create `src/core/tmdbCache.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/core/tmdbCache.test.ts`
Expected: FAIL — `./tmdbCache.ts` does not exist.

- [ ] **Step 3: Write the implementation**

Create `src/core/tmdbCache.ts`:

```ts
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
      await mkdir(dirname(cachePath), { recursive: true })
      const raw: Record<string, CacheEntry> = {}
      for (const [key, entry] of entries) raw[key] = entry
      await writeFile(cachePath, JSON.stringify(raw), 'utf8')
    },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `bun test src/core/tmdbCache.test.ts`
Expected: PASS, all cases green.

- [ ] **Step 5: Commit**

```bash
git add src/core/tmdbCache.ts src/core/tmdbCache.test.ts
git commit -m "feat: add TMDb result cache"
```

---

### Task 3: Config fields for TMDb

**Files:**
- Modify: `src/core/config.ts` (whole file — small, shown in full below)
- Modify: `src/core/config.test.ts` (append tests)
- Modify: `src/core/planBuilder.test.ts:9-26` (its local `baseConfig()` helper must include the 3 new required `ResolvedConfig` fields, or the file fails to typecheck once `ResolvedConfig` grows)
- Test: `src/core/config.test.ts`

**Interfaces:**
- Produces: `ResolvedConfig` gains `enableOnlineLookup: boolean`, `tmdbApiKey: string`, `tmdbCachePath: string`.

- [ ] **Step 1: Write the failing tests**

Append to `src/core/config.test.ts` (inside the existing `describe('loadConfig', ...)` block, after the last test):

```ts
  test('applies TMDb defaults when omitted', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.enableOnlineLookup).toBe(true)
    expect(config.tmdbApiKey).toBe('')
    expect(config.tmdbCachePath).toBe(join(dir, 'tmdb-cache.json'))
  })

  test('resolves a relative tmdbCachePath against the config directory', async () => {
    const configPath = await writeConfig({ tmdbCachePath: '.\\cache\\tmdb.json' })
    const config = await loadConfig(configPath)
    expect(config.tmdbCachePath).toBe(join(dir, 'cache', 'tmdb.json'))
  })
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/config.test.ts`
Expected: FAIL — `config.enableOnlineLookup` etc. are `undefined`.

- [ ] **Step 3: Write the implementation**

Replace the full contents of `src/core/config.ts` with:

```ts
import { readFile, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'

const ConfigSchema = z.object({
  sourcePath: z.string(),
  moviesPath: z.string(),
  tvShowsPath: z.string(),
  unmatchedPath: z.string().optional().default(''),
  logsPath: z.string().optional().default('.\\logs'),
  contentType: z.enum(['Auto', 'Movies', 'TV']).optional().default('Auto'),
  includeSidecars: z.boolean().optional().default(true),
  includeExactArtworkSidecars: z.boolean().optional().default(true),
  keepQualityTags: z.boolean().optional().default(true),
  skipSamples: z.boolean().optional().default(true),
  minimumVideoSizeMB: z.number().optional().default(20),
  moveUnmatched: z.boolean().optional().default(false),
  removeEmptyFolders: z.boolean().optional().default(false),
  enableOnlineLookup: z.boolean().optional().default(true),
  tmdbApiKey: z.string().optional().default(''),
  tmdbCachePath: z.string().optional().default('.\\tmdb-cache.json'),
})

export interface ResolvedConfig {
  sourcePath: string
  moviesPath: string
  tvShowsPath: string
  unmatchedPath: string
  logsPath: string
  contentType: 'Auto' | 'Movies' | 'TV'
  includeSidecars: boolean
  includeExactArtworkSidecars: boolean
  keepQualityTags: boolean
  skipSamples: boolean
  minimumVideoSizeMB: number
  moveUnmatched: boolean
  removeEmptyFolders: boolean
  enableOnlineLookup: boolean
  tmdbApiKey: string
  tmdbCachePath: string
}

function expandEnvironmentVariables(value: string): string {
  return value.replace(/%([^%]+)%/g, (match, name) => process.env[name] ?? match)
}

function resolveConfiguredPath(pathValue: string, baseDirectory: string): string {
  const expanded = expandEnvironmentVariables(pathValue.trim())
  if (expanded.includes('CHANGE_ME')) {
    throw new Error(`V konfigurácii zostal zástupný text CHANGE_ME: ${pathValue}`)
  }
  if (isAbsolute(expanded)) return resolve(expanded)
  return resolve(join(baseDirectory, expanded))
}

export async function loadConfig(configPath: string): Promise<ResolvedConfig> {
  let configStat
  try {
    configStat = await stat(configPath)
  } catch {
    throw new Error(`Konfiguračný súbor neexistuje: ${configPath}`)
  }
  if (!configStat.isFile()) {
    throw new Error(`Konfiguračný súbor neexistuje: ${configPath}`)
  }

  const raw: unknown = JSON.parse(await readFile(configPath, 'utf8'))
  const parsed = ConfigSchema.parse(raw)
  const configDirectory = dirname(resolve(configPath))

  const unmatchedPath =
    parsed.unmatchedPath.trim() === '' ? '' : resolveConfiguredPath(parsed.unmatchedPath, configDirectory)

  if (parsed.moveUnmatched && unmatchedPath === '') {
    throw new Error('moveUnmatched=true vyžaduje nastavený unmatchedPath.')
  }

  const resolved: ResolvedConfig = {
    sourcePath: resolveConfiguredPath(parsed.sourcePath, configDirectory),
    moviesPath: resolveConfiguredPath(parsed.moviesPath, configDirectory),
    tvShowsPath: resolveConfiguredPath(parsed.tvShowsPath, configDirectory),
    unmatchedPath,
    logsPath: resolveConfiguredPath(parsed.logsPath, configDirectory),
    contentType: parsed.contentType,
    includeSidecars: parsed.includeSidecars,
    includeExactArtworkSidecars: parsed.includeExactArtworkSidecars,
    keepQualityTags: parsed.keepQualityTags,
    skipSamples: parsed.skipSamples,
    minimumVideoSizeMB: parsed.minimumVideoSizeMB,
    moveUnmatched: parsed.moveUnmatched,
    removeEmptyFolders: parsed.removeEmptyFolders,
    enableOnlineLookup: parsed.enableOnlineLookup,
    tmdbApiKey: parsed.tmdbApiKey,
    tmdbCachePath: resolveConfiguredPath(parsed.tmdbCachePath, configDirectory),
  }

  try {
    const sourceStat = await stat(resolved.sourcePath)
    if (!sourceStat.isDirectory()) throw new Error()
  } catch {
    throw new Error(`Zdrojový priečinok neexistuje: ${resolved.sourcePath}`)
  }

  return resolved
}
```

In `src/core/planBuilder.test.ts`, update the `baseConfig` helper (around line 9) to include the 3 new fields so the file still typechecks:

```ts
function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    sourcePath: 'C:\\Inbox',
    moviesPath: 'C:\\Library\\Movies',
    tvShowsPath: 'C:\\Library\\TV Shows',
    unmatchedPath: '',
    logsPath: 'C:\\Inbox\\logs',
    contentType: 'Auto',
    includeSidecars: true,
    includeExactArtworkSidecars: true,
    keepQualityTags: true,
    skipSamples: true,
    minimumVideoSizeMB: 20,
    moveUnmatched: false,
    removeEmptyFolders: false,
    enableOnlineLookup: false,
    tmdbApiKey: '',
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.json',
    ...overrides,
  }
}
```

(`enableOnlineLookup: false` as the test default keeps every existing `computePlan`-only test — which never touches TMDb — obviously offline; individual tests override it where needed.)

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test`
Expected: PASS — full suite (74 previous + 2 new config tests), plus `bun run typecheck` clean.

- [ ] **Step 5: Commit**

```bash
git add src/core/config.ts src/core/config.test.ts src/core/planBuilder.test.ts
git commit -m "feat: add TMDb config fields"
```

---

### Task 4: Movie title override + year-less title guess

**Files:**
- Modify: `src/core/parseMovie.ts` (whole file — shown in full below)
- Modify: `src/core/parseMovie.test.ts` (append tests)
- Test: `src/core/parseMovie.test.ts`

**Interfaces:**
- Produces: `MovieTitleOverride { title: string; year: number }`, `guessMovieTitle(file: SourceFile): string`. `parseMovie` gains an optional 3rd parameter `override?: MovieTitleOverride`.
- Consumes: `SourceFile` from `./parseTvEpisode.ts` (unchanged), `naming.ts` helpers (unchanged).

- [ ] **Step 1: Write the failing tests**

Append to `src/core/parseMovie.test.ts` (after the existing `describe('parseMovie', ...)` block; also add `guessMovieTitle` to the import line at the top):

Change the import line from:
```ts
import { parseMovie } from './parseMovie.ts'
```
to:
```ts
import { guessMovieTitle, parseMovie } from './parseMovie.ts'
```

Then append:

```ts
describe('parseMovie with a TMDb override', () => {
  test('uses the override title and year, bypassing the missing-year rule', () => {
    const result = parseMovie(file({ baseName: 'Kral Lev' }), true, { title: 'The Lion King', year: 1994 })
    expect(result?.title).toBe('The Lion King')
    expect(result?.year).toBe(1994)
    expect(result?.folderName).toBe('The Lion King (1994)')
    expect(result?.warning).toContain('TMDb')
  })

  test('still strips quality tags from the filename when an override is given', () => {
    const result = parseMovie(file({ baseName: 'Kral Lev 1080p BluRay x264-GROUP' }), true, {
      title: 'The Lion King',
      year: 1994,
    })
    expect(result?.targetBaseName).toBe('The Lion King (1994) [1080p BluRay x264]')
  })
})

describe('guessMovieTitle', () => {
  test('strips release noise without requiring a year', () => {
    expect(guessMovieTitle(file({ baseName: 'Kral Lev 1080p WEB-DL x264-GROUP' }))).toBe('Kral Lev')
  })

  test('returns the cleaned stem when there is no noise to strip', () => {
    expect(guessMovieTitle(file({ baseName: 'Kral Lev' }))).toBe('Kral Lev')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/parseMovie.test.ts`
Expected: FAIL — `guessMovieTitle` is not exported, `parseMovie` doesn't accept a 3rd argument (TS error) / override is ignored.

- [ ] **Step 3: Write the implementation**

Replace the full contents of `src/core/parseMovie.ts` with:

```ts
import { basename } from 'node:path'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseNoise,
} from './naming.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import type { ParsedMovie } from './types.ts'

const EXTRA_SUFFIX_PATTERN = /-(behindthescenes|deleted|featurette|interview|scene|short|trailer|other)$/i

export interface MovieTitleOverride {
  title: string
  year: number
}

export function guessMovieTitle(file: SourceFile): string {
  return normalizeTitle(removeReleaseNoise(file.baseName))
}

export function parseMovie(
  file: SourceFile,
  keepQualityTags: boolean,
  override?: MovieTitleOverride,
): ParsedMovie | null {
  const stem = file.baseName
  const yearMatch = getYearMatch(stem)
  const afterYear = yearMatch ? stem.slice(yearMatch.index + yearMatch.length) : stem

  let title: string
  let year: number
  let warning = ''

  if (override) {
    title = override.title
    year = override.year
    warning = 'TMDb: názov a rok doplnené online.'
  } else {
    let titleRaw = ''
    let localYear: number | null = null

    if (yearMatch) {
      localYear = yearMatch.year
      titleRaw = stem.slice(0, yearMatch.index)
    } else {
      const parentDirName = basename(file.directoryName)
      const parentYearMatch = getYearMatch(parentDirName)
      if (parentYearMatch) {
        localYear = parentYearMatch.year
        titleRaw = parentDirName.slice(0, parentYearMatch.index)
      }
    }

    if (localYear === null) return null

    const normalized = normalizeTitle(titleRaw)
    if (normalized === 'Unknown') return null

    title = normalized
    year = localYear
  }

  const plexTags = getPlexTags(`${file.directoryName} ${stem}`)
  const folderName = `${title} (${year})${plexTags}`

  const extraMatch = EXTRA_SUFFIX_PATTERN.exec(stem)
  const extraType = extraMatch ? `-${extraMatch[1]!.toLowerCase()}` : ''

  let targetBase: string
  if (extraType !== '') {
    let withoutSuffix = afterYear
    if (afterYear.endsWith(extraType)) {
      withoutSuffix = afterYear.slice(0, afterYear.length - extraType.length)
    }
    let description = removeReleaseNoise(withoutSuffix.replace(/^[\s._-]+|[\s._-]+$/g, ''))
    if (description.trim() === '' || description === 'Unknown') {
      description = `${title} Extra`
    }
    targetBase = removeInvalidNameCharacters(description) + extraType
  } else {
    targetBase = folderName + getQualityTag(stem, keepQualityTags)
  }

  return {
    mediaType: extraType !== '' ? 'MovieExtra' : 'Movie',
    title,
    year,
    folderName: removeInvalidNameCharacters(folderName),
    targetBaseName: removeInvalidNameCharacters(targetBase),
    confidence: 'High',
    warning,
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/parseMovie.test.ts`
Expected: PASS — original 5 tests plus 4 new ones green.

- [ ] **Step 5: Commit**

```bash
git add src/core/parseMovie.ts src/core/parseMovie.test.ts
git commit -m "feat: support a TMDb title override in parseMovie"
```

---

### Task 5: TV episode title/episode-name override

**Files:**
- Modify: `src/core/parseTvEpisode.ts` (whole file — shown in full below)
- Modify: `src/core/parseTvEpisode.test.ts` (append tests)
- Test: `src/core/parseTvEpisode.test.ts`

**Interfaces:**
- Produces: `TvTitleOverride { title: string; year: number | null; episodeTitle?: string }`. `parseTvEpisode` gains an optional 4th parameter `override?: TvTitleOverride`.

- [ ] **Step 1: Write the failing tests**

Append to `src/core/parseTvEpisode.test.ts` (after the existing `describe('parseTvEpisode', ...)` block):

```ts
describe('parseTvEpisode with a TMDb override', () => {
  test('uses the override show title and year', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
    })
    expect(result?.title).toBe('Game of Thrones')
    expect(result?.year).toBe(2011)
    expect(result?.folderName).toBe('Game of Thrones (2011)')
  })

  test('uses the override episode title in the file name', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
      episodeTitle: 'Winter Is Coming',
    })
    expect(result?.targetBaseName).toContain('Winter Is Coming')
  })

  test('keeps the locally extracted episode title when the override has none', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01 Prvy Diel' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
    })
    expect(result?.targetBaseName).toContain('Prvy Diel')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/parseTvEpisode.test.ts`
Expected: FAIL — TS error, `parseTvEpisode` doesn't accept a 4th argument yet.

- [ ] **Step 3: Write the implementation**

Replace the full contents of `src/core/parseTvEpisode.ts` with:

```ts
import { basename, dirname } from 'node:path'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseNoise,
} from './naming.ts'
import { isUnderPath, stripTrailingSep } from './paths.ts'
import type { ParsedTvEpisode } from './types.ts'

export interface SourceFile {
  fullPath: string
  directoryName: string
  baseName: string
  extension: string
  sizeBytes: number
}

export interface TvTitleOverride {
  title: string
  year: number | null
  episodeTitle?: string
}

const EPISODE_PATTERN =
  /^(?<show>.*?)(?:[\s._-]+)?S(?<season>\d{1,2})[\s._-]*E(?<ep1>\d{1,3})(?:[\s._-]*-?E(?<ep2>\d{1,3}))?(?<after>.*)$/i
const ALT_EPISODE_PATTERN =
  /^(?<show>.*?)(?:[\s._-]+)?(?<season>\d{1,2})x(?<ep1>\d{1,3})(?:-(?<ep2>\d{1,3}))?(?<after>.*)$/i
const SEASON_FOLDER_PATTERN = /^(?:Season|Series)\s*\d{1,3}$/i

function getYearFromAncestors(file: SourceFile, sourceRoot: string): number | null {
  let directory = file.directoryName
  while (isUnderPath(directory, sourceRoot)) {
    const match = getYearMatch(basename(directory))
    if (match) return match.year
    if (stripTrailingSep(directory).toLowerCase() === stripTrailingSep(sourceRoot).toLowerCase()) break
    const parent = dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return null
}

function getSeriesNameFromParents(file: SourceFile, sourceRoot: string): string {
  let directory = file.directoryName
  if (SEASON_FOLDER_PATTERN.test(basename(directory))) {
    const parent = dirname(directory)
    if (parent !== directory) directory = parent
  }
  if (stripTrailingSep(directory).toLowerCase() === stripTrailingSep(sourceRoot).toLowerCase()) {
    return ''
  }
  return basename(directory)
}

function pad2(value: number): string {
  return value.toString().padStart(2, '0')
}

export function parseTvEpisode(
  file: SourceFile,
  sourceRoot: string,
  keepQualityTags: boolean,
  override?: TvTitleOverride,
): ParsedTvEpisode | null {
  const stem = file.baseName
  const match = EPISODE_PATTERN.exec(stem) ?? ALT_EPISODE_PATTERN.exec(stem)
  if (!match?.groups) return null

  let showRaw = match.groups.show ?? ''
  if (showRaw.replace(/[\s._-]/g, '') === '') {
    showRaw = getSeriesNameFromParents(file, sourceRoot)
  }

  let showTitle: string
  let year: number | null
  let warning: string

  if (override) {
    showTitle = override.title
    year = override.year
    warning = 'TMDb: názov doplnený online.'
  } else {
    const showYearMatch = getYearMatch(showRaw)
    if (showYearMatch) {
      year = showYearMatch.year
      showRaw = showRaw.slice(0, showYearMatch.index)
    } else {
      year = getYearFromAncestors(file, sourceRoot)
    }

    const normalized = normalizeTitle(showRaw)
    if (normalized === 'Unknown') return null
    showTitle = normalized
    warning = year === null ? 'Rok seriálu sa nenašiel; Plex ho odporúča uviesť.' : ''
  }

  const season = Number(match.groups.season)
  const episodeStart = Number(match.groups.ep1)
  const episodeEnd = match.groups.ep2 ? Number(match.groups.ep2) : null

  let episodeTitle: string
  if (override?.episodeTitle && override.episodeTitle.trim() !== '') {
    episodeTitle = override.episodeTitle.trim()
  } else {
    episodeTitle = removeReleaseNoise((match.groups.after ?? '').replace(/^[\s._-]+|[\s._-]+$/g, ''))
    if (episodeTitle === 'Unknown') episodeTitle = ''
  }

  let folderTitle = showTitle
  if (year !== null) folderTitle += ` (${year})`
  folderTitle += getPlexTags(`${file.directoryName} ${stem}`)

  let episodeCode = `S${pad2(season)}E${pad2(episodeStart)}`
  if (episodeEnd !== null) episodeCode += `-E${pad2(episodeEnd)}`

  let fileTitle = `${folderTitle} - ${episodeCode}`
  if (episodeTitle.trim() !== '') fileTitle += ` - ${episodeTitle}`
  fileTitle += getQualityTag(stem, keepQualityTags)

  return {
    mediaType: 'TV',
    title: showTitle,
    year,
    season,
    episode: episodeStart,
    episodeEnd,
    folderName: removeInvalidNameCharacters(folderTitle),
    seasonFolder: `Season ${pad2(season)}`,
    targetBaseName: removeInvalidNameCharacters(fileTitle),
    confidence: year !== null ? 'High' : 'Medium',
    warning,
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/parseTvEpisode.test.ts`
Expected: PASS — original 7 tests plus 3 new ones green.

- [ ] **Step 5: Commit**

```bash
git add src/core/parseTvEpisode.ts src/core/parseTvEpisode.test.ts
git commit -m "feat: support a TMDb title override in parseTvEpisode"
```

---

### Task 6: Extract shared video-file selection helpers

**Why:** `enrichment.ts` (Task 8) needs the exact same "is this a video file we should classify" rule `computePlan` already uses (extension check, destination-root exclusion, sample-size skip). Duplicating that logic risks the two falling out of sync. Extracting it to a dependency-free leaf module also avoids a circular import between `planBuilder.ts` and `enrichment.ts` (enrichment needs planBuilder's file-selection rule; planBuilder will need enrichment's `buildTitleOverrides` in Task 9).

**Files:**
- Create: `src/core/videoFiles.ts`
- Test: `src/core/videoFiles.test.ts`
- Modify: `src/core/planBuilder.ts:1-56` (remove local `VIDEO_EXTENSIONS`/`SAMPLE_PATTERN`/`isExcluded`, import from the new module)

**Interfaces:**
- Produces: `VIDEO_EXTENSIONS: Set<string>`, `SAMPLE_PATTERN: RegExp`, `isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean`, `selectCandidateVideoFiles(files: SourceFile[], config: ResolvedConfig): SourceFile[]`.
- Consumes: `SourceFile` from `./parseTvEpisode.ts`, `ResolvedConfig` from `./config.ts`, `isUnderPath`/`samePath` from `./paths.ts` (all unchanged).

- [ ] **Step 1: Write the failing test**

Create `src/core/videoFiles.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { isExcluded, SAMPLE_PATTERN, selectCandidateVideoFiles, VIDEO_EXTENSIONS } from './videoFiles.ts'

function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    sourcePath: 'C:\\Inbox',
    moviesPath: 'C:\\Library\\Movies',
    tvShowsPath: 'C:\\Library\\TV Shows',
    unmatchedPath: '',
    logsPath: 'C:\\Inbox\\logs',
    contentType: 'Auto',
    includeSidecars: true,
    includeExactArtworkSidecars: true,
    keepQualityTags: true,
    skipSamples: true,
    minimumVideoSizeMB: 20,
    moveUnmatched: false,
    removeEmptyFolders: false,
    enableOnlineLookup: false,
    tmdbApiKey: '',
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.json',
    ...overrides,
  }
}

function sourceFile(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

describe('VIDEO_EXTENSIONS / SAMPLE_PATTERN', () => {
  test('recognizes common video extensions', () => {
    expect(VIDEO_EXTENSIONS.has('.mkv')).toBe(true)
    expect(VIDEO_EXTENSIONS.has('.srt')).toBe(false)
  })

  test('matches "sample" as a whole word in a file stem', () => {
    expect(SAMPLE_PATTERN.test('movie.2020.sample')).toBe(true)
    expect(SAMPLE_PATTERN.test('sampled.footage')).toBe(false)
  })
})

describe('isExcluded', () => {
  test('excludes a file already under a configured destination root', () => {
    const file = sourceFile({ fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv' })
    expect(isExcluded(file, ['C:\\Library\\Movies'], 'C:\\Inbox')).toBe(true)
  })

  test('does not exclude a file under the source root even if a root matches it', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Inception.2010.mkv' })
    expect(isExcluded(file, ['C:\\Inbox'], 'C:\\Inbox')).toBe(false)
  })
})

describe('selectCandidateVideoFiles', () => {
  test('keeps a normal video file', () => {
    const file = sourceFile({})
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([file])
  })

  test('drops non-video files', () => {
    const file = sourceFile({ extension: '.srt' })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('drops files already under the movies/tv/unmatched destination', () => {
    const file = sourceFile({ fullPath: 'C:\\Library\\Movies\\x.mkv' })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('drops a small sample file when skipSamples is on', () => {
    const file = sourceFile({ baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig())).toEqual([])
  })

  test('keeps a small sample file when skipSamples is off', () => {
    const file = sourceFile({ baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    expect(selectCandidateVideoFiles([file], baseConfig({ skipSamples: false }))).toEqual([file])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bun test src/core/videoFiles.test.ts`
Expected: FAIL — `./videoFiles.ts` does not exist.

- [ ] **Step 3: Write the implementation**

Create `src/core/videoFiles.ts`:

```ts
import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import { isUnderPath, samePath } from './paths.ts'

export const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
  '.mpg', '.mpeg', '.webm', '.flv', '.vob',
])

export const SAMPLE_PATTERN = /(^|[\s._-])sample($|[\s._-])/i

export function isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean {
  for (const root of excludedRoots) {
    const rootIsSource = samePath(root, sourcePath)
    if (!rootIsSource && isUnderPath(file.fullPath, root)) return true
  }
  return false
}

export function selectCandidateVideoFiles(files: SourceFile[], config: ResolvedConfig): SourceFile[] {
  const excludedRoots = [config.moviesPath, config.tvShowsPath]
  if (config.unmatchedPath !== '') excludedRoots.push(config.unmatchedPath)
  const sampleThresholdBytes = config.minimumVideoSizeMB * 1024 * 1024

  return files.filter((file) => {
    if (!VIDEO_EXTENSIONS.has(file.extension)) return false
    if (isExcluded(file, excludedRoots, config.sourcePath)) return false
    if (config.skipSamples && SAMPLE_PATTERN.test(file.baseName) && file.sizeBytes < sampleThresholdBytes) return false
    return true
  })
}
```

Now update `src/core/planBuilder.ts` to use it instead of its own local copies. Change the import block at the top from:

```ts
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { isUnderPath, samePath } from './paths.ts'
import type { PlanRow, RunMode } from './types.ts'

export type { SourceFile } from './parseTvEpisode.ts'

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
  '.mpg', '.mpeg', '.webm', '.flv', '.vob',
])
const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi'])
const EXACT_SIDECAR_EXTENSIONS = new Set(['.nfo', '.xml', '.jpg', '.jpeg', '.png'])
const SAMPLE_PATTERN = /(^|[\s._-])sample($|[\s._-])/i
```

to:

```ts
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { samePath } from './paths.ts'
import { isExcluded, SAMPLE_PATTERN, VIDEO_EXTENSIONS } from './videoFiles.ts'
import type { PlanRow, RunMode } from './types.ts'

export type { SourceFile } from './parseTvEpisode.ts'

const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi'])
const EXACT_SIDECAR_EXTENSIONS = new Set(['.nfo', '.xml', '.jpg', '.jpeg', '.png'])
```

`samePath` stays imported from `./paths.ts` because `computePlan` uses it directly later (`const isSamePath = samePath(file.fullPath, targetPath)`), not only inside `isExcluded`. Only `isUnderPath` becomes unused here (its only caller, `isExcluded`, just moved out) — drop it from this import, keep `samePath`.

Then remove the now-duplicate local `isExcluded` function (originally around line 50-56):

```ts
function isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean {
  for (const root of excludedRoots) {
    const rootIsSource = samePath(root, sourcePath)
    if (!rootIsSource && isUnderPath(file.fullPath, root)) return true
  }
  return false
}
```

Delete that whole function — `computePlan` now calls the imported `isExcluded` (same name, same signature, so no call sites change).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test`
Expected: PASS — full suite including the new `videoFiles.test.ts`, and `bun run typecheck` clean (`isUnderPath` is no longer imported in `planBuilder.ts` — its only caller, `isExcluded`, moved out; `samePath` stays imported since `computePlan` still calls it directly).

- [ ] **Step 5: Commit**

```bash
git add src/core/videoFiles.ts src/core/videoFiles.test.ts src/core/planBuilder.ts
git commit -m "refactor: extract video-file selection into videoFiles.ts"
```

---

### Task 7: Wire `titleOverrides` into `computePlan`

**Files:**
- Modify: `src/core/types.ts` (append `TitleOverride`, `EnrichmentProgress`)
- Modify: `src/core/planBuilder.ts` (add `titleOverrides` to `ComputePlanInput` and apply it in the parse loop)
- Modify: `src/core/planBuilder.test.ts` (append tests)
- Test: `src/core/planBuilder.test.ts`

**Interfaces:**
- Produces (in `types.ts`): `TitleOverride = { kind: 'movie'; title: string; year: number } | { kind: 'tv'; title: string; year: number | null; episodeTitle?: string }`, `EnrichmentProgress { done: number; total: number }`.
- Produces (in `planBuilder.ts`): `ComputePlanInput.titleOverrides?: Map<string, TitleOverride>`.
- Consumes: `MovieTitleOverride` from `./parseMovie.ts`, `TvTitleOverride` from `./parseTvEpisode.ts` (both from Tasks 4/5).

- [ ] **Step 1: Write the failing tests**

Append to `src/core/planBuilder.test.ts`, inside the existing `describe('computePlan', ...)` block, after its last test:

```ts
  test('applies a movie title override, bypassing the missing-year rule', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const titleOverrides = new Map<string, TitleOverride>([
      ['c:\\inbox|kral lev', { kind: 'movie', title: 'The Lion King', year: 1994 }],
    ])
    const [row] = run({ allFiles: [file], titleOverrides })
    expect(row?.status).toBe('Planned')
    expect(row?.destination).toContain('The Lion King (1994)')
  })

  test('applies a TV title and episode-name override', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const titleOverrides = new Map<string, TitleOverride>([
      ['c:\\inbox|hra o truny s01e01', { kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming' }],
    ])
    const [row] = run({ allFiles: [file], titleOverrides })
    expect(row?.destination).toContain('Game of Thrones (2011)')
    expect(row?.destination).toContain('Winter Is Coming')
  })
```

Add `TitleOverride` to the existing type-only import from `./types.ts`. The file currently doesn't import from `./types.ts` directly (it imports `ComputePlanInput` from `./planBuilder.ts`); add a new import line near the top:

```ts
import type { TitleOverride } from './types.ts'
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/planBuilder.test.ts`
Expected: FAIL — TS error (`TitleOverride` not exported from `types.ts`, `titleOverrides` not a known property of `ComputePlanInput`).

- [ ] **Step 3: Write the implementation**

Append to the end of `src/core/types.ts`:

```ts

export type TitleOverride =
  | { kind: 'movie'; title: string; year: number }
  | { kind: 'tv'; title: string; year: number | null; episodeTitle?: string }

export interface EnrichmentProgress {
  done: number
  total: number
}
```

In `src/core/planBuilder.ts`, add `TitleOverride` to the `types.ts` import:

```ts
import type { PlanRow, RunMode, TitleOverride } from './types.ts'
```

Add `titleOverrides` to the `ComputePlanInput` interface (find it, currently):

```ts
export interface ComputePlanInput {
  allFiles: SourceFile[]
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  destinationExists: (path: string) => boolean
}
```

replace with:

```ts
export interface ComputePlanInput {
  allFiles: SourceFile[]
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  destinationExists: (path: string) => boolean
  titleOverrides?: Map<string, TitleOverride>
}
```

In `computePlan`, change the destructure at the top from:

```ts
export function computePlan(input: ComputePlanInput): PlanRow[] {
  const { allFiles, config, runId, timestamp, mode, destinationExists } = input
```

to:

```ts
export function computePlan(input: ComputePlanInput): PlanRow[] {
  const { allFiles, config, runId, timestamp, mode, destinationExists, titleOverrides } = input
```

Then in the per-file loop, find:

```ts
    let parsed = null
    if (config.contentType === 'TV' || config.contentType === 'Auto') {
      parsed = parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    }
    if (!parsed && (config.contentType === 'Movies' || config.contentType === 'Auto')) {
      parsed = parseMovie(file, config.keepQualityTags)
    }
```

replace with:

```ts
    const override = titleOverrides?.get(`${file.directoryName}|${file.baseName}`.toLowerCase())

    let parsed = null
    if (config.contentType === 'TV' || config.contentType === 'Auto') {
      const tvOverride =
        override?.kind === 'tv'
          ? { title: override.title, year: override.year, episodeTitle: override.episodeTitle }
          : undefined
      parsed = parseTvEpisode(file, config.sourcePath, config.keepQualityTags, tvOverride)
    }
    if (!parsed && (config.contentType === 'Movies' || config.contentType === 'Auto')) {
      const movieOverride = override?.kind === 'movie' ? { title: override.title, year: override.year } : undefined
      parsed = parseMovie(file, config.keepQualityTags, movieOverride)
    }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test`
Expected: PASS — full suite plus the 2 new override tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/types.ts src/core/planBuilder.ts src/core/planBuilder.test.ts
git commit -m "feat: apply TMDb title overrides in computePlan"
```

---

### Task 8: TMDb enrichment orchestrator

**Files:**
- Create: `src/core/enrichment.ts`
- Test: `src/core/enrichment.test.ts`

**Interfaces:**
- Produces: `buildTitleOverrides(files: SourceFile[], config: ResolvedConfig, client: TmdbClient, cache: TmdbCache, onProgress?: (progress: EnrichmentProgress) => void): Promise<Map<string, TitleOverride>>`.
- Consumes: `selectCandidateVideoFiles` (Task 6), `parseMovie`/`guessMovieTitle` (Task 4), `parseTvEpisode` (Task 5), `TmdbClient`/`TmdbNetworkError` (Task 1), `TmdbCache` (Task 2), `TitleOverride`/`EnrichmentProgress` (Task 7).

- [ ] **Step 1: Write the failing tests**

Create `src/core/enrichment.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from './config.ts'
import { buildTitleOverrides } from './enrichment.ts'
import type { SourceFile } from './parseTvEpisode.ts'
import type { TmdbCache } from './tmdbCache.ts'
import { TmdbNetworkError } from './tmdbClient.ts'
import type { TmdbClient } from './tmdbClient.ts'

function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
  return {
    sourcePath: 'C:\\Inbox',
    moviesPath: 'C:\\Library\\Movies',
    tvShowsPath: 'C:\\Library\\TV Shows',
    unmatchedPath: '',
    logsPath: 'C:\\Inbox\\logs',
    contentType: 'Auto',
    includeSidecars: true,
    includeExactArtworkSidecars: true,
    keepQualityTags: true,
    skipSamples: true,
    minimumVideoSizeMB: 20,
    moveUnmatched: false,
    removeEmptyFolders: false,
    enableOnlineLookup: true,
    tmdbApiKey: 'test-key',
    tmdbCachePath: 'C:\\Inbox\\tmdb-cache.json',
    ...overrides,
  }
}

function sourceFile(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

function fakeClient(overrides: Partial<TmdbClient> = {}): TmdbClient {
  return {
    searchMovie: async () => [],
    searchTv: async () => [],
    getEpisodeName: async () => null,
    ...overrides,
  }
}

function fakeCache(): TmdbCache {
  const store = new Map<string, unknown>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
    save: async () => {},
  }
}

describe('buildTitleOverrides', () => {
  test('finds a movie without a year and overrides title and year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Kral Lev.mkv', baseName: 'Kral Lev' })
    const client = fakeClient({ searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }] })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|kral lev')).toEqual({ kind: 'movie', title: 'The Lion King', year: 1994 })
  })

  test('prefers the search result matching a known local year', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const client = fakeClient({
      searchMovie: async () => [
        { id: 1, title: 'Wrong Movie', releaseYear: 2005 },
        { id: 2, title: 'Right Movie', releaseYear: 1999 },
      ],
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|movie.1999')).toEqual({ kind: 'movie', title: 'Right Movie', year: 1999 })
  })

  test('does not override when TMDb finds no results', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const overrides = await buildTitleOverrides([file], baseConfig(), fakeClient(), fakeCache())
    expect(overrides.size).toBe(0)
  })

  test('finds a TV episode name and applies it alongside the show title', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getEpisodeName: async () => 'Winter Is Coming',
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|hra o truny s01e01')).toEqual({
      kind: 'tv',
      title: 'Game of Thrones',
      year: 2011,
      episodeTitle: 'Winter Is Coming',
    })
  })

  test('leaves episodeTitle unset when TMDb has no translation for it', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Hra o truny S01E01.mkv', baseName: 'Hra o truny S01E01' })
    const client = fakeClient({
      searchTv: async () => [{ id: 99, name: 'Game of Thrones', firstAirYear: 2011 }],
      getEpisodeName: async () => null,
    })
    const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(overrides.get('c:\\inbox|hra o truny s01e01')?.episodeTitle).toBeUndefined()
  })

  test('queries TMDb once for two episodes of the same show', async () => {
    const fileA = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E01.mkv', baseName: 'Show S01E01' })
    const fileB = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E02.mkv', baseName: 'Show S01E02' })
    let searchCalls = 0
    const client = fakeClient({
      searchTv: async () => {
        searchCalls += 1
        return [{ id: 1, name: 'Show', firstAirYear: null }]
      },
    })
    await buildTitleOverrides([fileA, fileB], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(1)
  })

  test('reuses a cached search result on a second run without calling the client again', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return [{ id: 1, title: 'Right Movie', releaseYear: 1999 }]
      },
    })
    const cache = fakeCache()
    await buildTitleOverrides([file], baseConfig(), client, cache)
    await buildTitleOverrides([file], baseConfig(), client, cache)
    expect(searchCalls).toBe(1)
  })

  test('opens the circuit breaker after repeated network failures and stops early', async () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      sourceFile({ fullPath: `C:\\Inbox\\Movie${index}.1999.mkv`, baseName: `Movie${index}.1999` }),
    )
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        throw new TmdbNetworkError('offline')
      },
    })
    const overrides = await buildTitleOverrides(files, baseConfig(), client, fakeCache())
    expect(overrides.size).toBe(0)
    expect(searchCalls).toBeLessThan(5)
  })

  test('reports progress as files are processed', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\Movie.1999.mkv', baseName: 'Movie.1999' })
    const progressUpdates: Array<{ done: number; total: number }> = []
    await buildTitleOverrides([file], baseConfig(), fakeClient(), fakeCache(), (progress) => progressUpdates.push(progress))
    expect(progressUpdates[0]).toEqual({ done: 0, total: 1 })
    expect(progressUpdates[progressUpdates.length - 1]).toEqual({ done: 1, total: 1 })
  })

  test('does not query TMDb for a sample file below the size threshold', async () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\movie.2020.sample.mkv', baseName: 'movie.2020.sample', sizeBytes: 10_000_000 })
    let searchCalls = 0
    const client = fakeClient({
      searchMovie: async () => {
        searchCalls += 1
        return []
      },
    })
    await buildTitleOverrides([file], baseConfig(), client, fakeCache())
    expect(searchCalls).toBe(0)
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/enrichment.test.ts`
Expected: FAIL — `./enrichment.ts` does not exist.

- [ ] **Step 3: Write the implementation**

Create `src/core/enrichment.ts`:

```ts
import type { ResolvedConfig } from './config.ts'
import { guessMovieTitle, parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { TmdbNetworkError, type TmdbClient, type TmdbMovieResult, type TmdbTvResult } from './tmdbClient.ts'
import type { TmdbCache } from './tmdbCache.ts'
import type { EnrichmentProgress, TitleOverride } from './types.ts'
import { selectCandidateVideoFiles } from './videoFiles.ts'

type MovieSeed = { kind: 'movie'; title: string; year: number | null }
type TvSeed = { kind: 'tv'; title: string; year: number | null; season: number; episode: number }
type Seed = MovieSeed | TvSeed

function computeSeed(file: SourceFile, config: ResolvedConfig): Seed | null {
  if (config.contentType === 'TV' || config.contentType === 'Auto') {
    const tv = parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    if (tv) return { kind: 'tv', title: tv.title, year: tv.year, season: tv.season, episode: tv.episode }
  }
  if (config.contentType === 'Movies' || config.contentType === 'Auto') {
    const movie = parseMovie(file, config.keepQualityTags)
    if (movie) return { kind: 'movie', title: movie.title, year: movie.year }
    const guess = guessMovieTitle(file)
    if (guess !== '' && guess !== 'Unknown') return { kind: 'movie', title: guess, year: null }
  }
  return null
}

function fileKeyOf(file: SourceFile): string {
  return `${file.directoryName}|${file.baseName}`.toLowerCase()
}

function pickMovieMatch(results: TmdbMovieResult[], year: number | null): TmdbMovieResult | undefined {
  if (results.length === 0) return undefined
  if (year !== null) {
    const exact = results.find((result) => result.releaseYear === year)
    if (exact) return exact
  }
  return results[0]
}

function pickTvMatch(results: TmdbTvResult[], year: number | null): TmdbTvResult | undefined {
  if (results.length === 0) return undefined
  if (year !== null) {
    const exact = results.find((result) => result.firstAirYear === year)
    if (exact) return exact
  }
  return results[0]
}

async function runWithConcurrency<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let index = 0
  async function worker(): Promise<void> {
    while (index < items.length) {
      const item = items[index]!
      index += 1
      await task(item)
    }
  }
  const workerCount = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))
}

interface MovieGroup {
  title: string
  year: number | null
  fileKeys: string[]
}
interface EpisodeNeed {
  season: number
  episode: number
  fileKeys: string[]
}
interface TvGroup {
  title: string
  year: number | null
  fileKeys: string[]
  episodes: Map<string, EpisodeNeed>
}

export async function buildTitleOverrides(
  files: SourceFile[],
  config: ResolvedConfig,
  client: TmdbClient,
  cache: TmdbCache,
  onProgress?: (progress: EnrichmentProgress) => void,
): Promise<Map<string, TitleOverride>> {
  const candidateFiles = selectCandidateVideoFiles(files, config)

  const fileSeeds: Array<{ fileKey: string; seed: Seed }> = []
  for (const file of candidateFiles) {
    const seed = computeSeed(file, config)
    if (seed) fileSeeds.push({ fileKey: fileKeyOf(file), seed })
  }

  const movieGroups = new Map<string, MovieGroup>()
  const tvGroups = new Map<string, TvGroup>()

  for (const { fileKey, seed } of fileSeeds) {
    if (seed.kind === 'movie') {
      const groupKey = `${seed.title.toLowerCase()}|${seed.year ?? ''}`
      let group = movieGroups.get(groupKey)
      if (!group) {
        group = { title: seed.title, year: seed.year, fileKeys: [] }
        movieGroups.set(groupKey, group)
      }
      group.fileKeys.push(fileKey)
    } else {
      const showKey = seed.title.toLowerCase()
      let show = tvGroups.get(showKey)
      if (!show) {
        show = { title: seed.title, year: seed.year, fileKeys: [], episodes: new Map() }
        tvGroups.set(showKey, show)
      }
      show.fileKeys.push(fileKey)
      const episodeKey = `S${seed.season}E${seed.episode}`
      let episodeNeed = show.episodes.get(episodeKey)
      if (!episodeNeed) {
        episodeNeed = { season: seed.season, episode: seed.episode, fileKeys: [] }
        show.episodes.set(episodeKey, episodeNeed)
      }
      episodeNeed.fileKeys.push(fileKey)
    }
  }

  const overrides = new Map<string, TitleOverride>()
  let consecutiveNetworkFailures = 0
  let circuitOpen = false
  let done = 0
  const total = fileSeeds.length
  onProgress?.({ done, total })

  async function withCircuitBreaker<T>(fetchFn: () => Promise<T>): Promise<T | undefined> {
    if (circuitOpen) return undefined
    try {
      const result = await fetchFn()
      consecutiveNetworkFailures = 0
      return result
    } catch (error) {
      if (!(error instanceof TmdbNetworkError)) throw error
      consecutiveNetworkFailures += 1
      if (consecutiveNetworkFailures >= 3) circuitOpen = true
      return undefined
    }
  }

  await runWithConcurrency([...movieGroups.values()], 4, async (group) => {
    const cacheKey = `movie|${group.title.toLowerCase()}|${group.year ?? ''}`
    let results = cache.get(cacheKey) as TmdbMovieResult[] | undefined
    if (results === undefined) {
      const fetched = await withCircuitBreaker(() => client.searchMovie(group.title, group.year))
      if (fetched === undefined) {
        results = []
      } else {
        results = fetched
        cache.set(cacheKey, results)
      }
    }

    const match = pickMovieMatch(results, group.year)
    if (match && match.releaseYear !== null) {
      for (const fileKey of group.fileKeys) {
        overrides.set(fileKey, { kind: 'movie', title: match.title, year: match.releaseYear })
      }
    }

    done += group.fileKeys.length
    onProgress?.({ done, total })
  })

  await runWithConcurrency([...tvGroups.values()], 4, async (show) => {
    const cacheKey = `tv|${show.title.toLowerCase()}`
    let results = cache.get(cacheKey) as TmdbTvResult[] | undefined
    if (results === undefined) {
      const fetched = await withCircuitBreaker(() => client.searchTv(show.title))
      if (fetched === undefined) {
        results = []
      } else {
        results = fetched
        cache.set(cacheKey, results)
      }
    }

    const match = pickTvMatch(results, show.year)
    if (!match) {
      done += show.fileKeys.length
      onProgress?.({ done, total })
      return
    }

    const episodeTitles = new Map<string, string | null>()
    for (const [episodeKey, episodeNeed] of show.episodes) {
      const episodeCacheKey = `episode|${match.id}|${episodeKey}`
      let episodeTitle = cache.get(episodeCacheKey) as string | null | undefined
      if (episodeTitle === undefined) {
        const fetched = await withCircuitBreaker(() =>
          client.getEpisodeName(match.id, episodeNeed.season, episodeNeed.episode),
        )
        if (fetched === undefined) {
          episodeTitle = null
        } else {
          episodeTitle = fetched
          cache.set(episodeCacheKey, episodeTitle)
        }
      }
      episodeTitles.set(episodeKey, episodeTitle)
    }

    for (const [episodeKey, episodeNeed] of show.episodes) {
      const episodeTitle = episodeTitles.get(episodeKey) ?? undefined
      for (const fileKey of episodeNeed.fileKeys) {
        overrides.set(fileKey, { kind: 'tv', title: match.name, year: match.firstAirYear, episodeTitle })
      }
    }

    done += show.fileKeys.length
    onProgress?.({ done, total })
  })

  return overrides
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/enrichment.test.ts`
Expected: PASS, all cases green.

- [ ] **Step 5: Commit**

```bash
git add src/core/enrichment.ts src/core/enrichment.test.ts
git commit -m "feat: add TMDb enrichment orchestrator"
```

---

### Task 9: Wire enrichment into `buildPlan`

**Files:**
- Modify: `src/core/planBuilder.ts` (imports + `buildPlan`)
- Modify: `src/core/planBuilder.test.ts` (append tests + imports)
- Test: `src/core/planBuilder.test.ts`

**Interfaces:**
- Produces: `BuildPlanOptions { onProgress?: (progress: EnrichmentProgress) => void; client?: TmdbClient; cache?: TmdbCache }`. `buildPlan` gains an optional 5th parameter `options: BuildPlanOptions = {}`.
- Consumes: `buildTitleOverrides` (Task 8), `createTmdbClient` (Task 1), `loadTmdbCache` (Task 2).

- [ ] **Step 1: Write the failing tests**

In `src/core/planBuilder.test.ts`, add to the imports at the top:

```ts
import { buildPlan, computePlan, scanSourceFiles, type ComputePlanInput } from './planBuilder.ts'
import type { TmdbCache } from './tmdbCache.ts'
import type { TmdbClient } from './tmdbClient.ts'
```

(replacing the existing `import { computePlan, scanSourceFiles, type ComputePlanInput } from './planBuilder.ts'` line with the `buildPlan`-inclusive version above).

Append a new `describe` block at the end of the file:

```ts
describe('buildPlan', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-buildplan-'))
    await writeFile(join(dir, 'Kral Lev.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function fakeCache(): TmdbCache {
    const store = new Map<string, unknown>()
    return {
      get: (key) => store.get(key),
      set: (key, value) => {
        store.set(key, value)
      },
      save: async () => {},
    }
  }

  test('skips TMDb enrichment entirely when disabled', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: false, tmdbApiKey: 'unused' })
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', 'Preview')
    expect(plan[0]?.status).toBe('NeedsReview')
  })

  test('applies a TMDb override end-to-end when enabled with an injected client', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'test-key' })
    const client: TmdbClient = {
      searchMovie: async () => [{ id: 1, title: 'The Lion King', releaseYear: 1994 }],
      searchTv: async () => [],
      getEpisodeName: async () => null,
    }
    const plan = await buildPlan(config, '20260101-120000', '2026-01-01T12:00:00', 'Preview', {
      client,
      cache: fakeCache(),
    })
    expect(plan[0]?.status).toBe('Planned')
    expect(plan[0]?.destination).toContain('The Lion King (1994)')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/planBuilder.test.ts`
Expected: FAIL — TS error, `buildPlan` doesn't accept a 5th argument yet.

- [ ] **Step 3: Write the implementation**

In `src/core/planBuilder.ts`, add these imports (near the existing top-of-file imports):

```ts
import { buildTitleOverrides } from './enrichment.ts'
import { createTmdbClient, type TmdbClient } from './tmdbClient.ts'
import { loadTmdbCache, type TmdbCache } from './tmdbCache.ts'
```

and add `EnrichmentProgress` to the existing `./types.ts` import so it reads:

```ts
import type { EnrichmentProgress, PlanRow, RunMode, TitleOverride } from './types.ts'
```

Replace the existing `buildPlan` function (currently at the end of the file):

```ts
export async function buildPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  mode: RunMode,
): Promise<PlanRow[]> {
  const allFiles = await scanSourceFiles(config.sourcePath)
  return computePlan({ allFiles, config, runId, timestamp, mode, destinationExists: existsSync })
}
```

with:

```ts
export interface BuildPlanOptions {
  onProgress?: (progress: EnrichmentProgress) => void
  client?: TmdbClient
  cache?: TmdbCache
}

export async function buildPlan(
  config: ResolvedConfig,
  runId: string,
  timestamp: string,
  mode: RunMode,
  options: BuildPlanOptions = {},
): Promise<PlanRow[]> {
  const allFiles = await scanSourceFiles(config.sourcePath)

  let titleOverrides: Map<string, TitleOverride> | undefined
  if (config.enableOnlineLookup && config.tmdbApiKey !== '') {
    const client = options.client ?? createTmdbClient(config.tmdbApiKey)
    const cache = options.cache ?? (await loadTmdbCache(config.tmdbCachePath))
    titleOverrides = await buildTitleOverrides(allFiles, config, client, cache, options.onProgress)
    await cache.save()
  }

  return computePlan({ allFiles, config, runId, timestamp, mode, destinationExists: existsSync, titleOverrides })
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test`
Expected: PASS — full suite, plus `bun run typecheck` clean.

- [ ] **Step 5: Commit**

```bash
git add src/core/planBuilder.ts src/core/planBuilder.test.ts
git commit -m "feat: wire TMDb enrichment into buildPlan"
```

---

### Task 10: Config wizard steps for TMDb

**Files:**
- Modify: `src/tui/screens/ConfigWizard.tsx` (whole file — shown in full below)

**Interfaces:**
- Produces: `ConfigDraft` gains `enableOnlineLookup: boolean`, `tmdbApiKey: string`, `tmdbCachePath: string`.

No test file — this project has no TUI component tests (`ApplyProgress.tsx`, `PlanReview.tsx`, `UndoPicker.tsx` are all untested by the same convention); verification is `bun run typecheck` plus the manual TUI check the user already knows is outstanding for the whole app.

- [ ] **Step 1: Write the implementation**

Replace the full contents of `src/tui/screens/ConfigWizard.tsx` with:

```tsx
import { useState } from 'react'
import { Box, Text } from 'ink'
import TextInput from 'ink-text-input'
import SelectInput from 'ink-select-input'
import { writeFile } from 'node:fs/promises'

interface ConfigDraft {
  sourcePath: string
  moviesPath: string
  tvShowsPath: string
  unmatchedPath: string
  logsPath: string
  contentType: 'Auto' | 'Movies' | 'TV'
  includeSidecars: boolean
  includeExactArtworkSidecars: boolean
  keepQualityTags: boolean
  skipSamples: boolean
  minimumVideoSizeMB: number
  moveUnmatched: boolean
  removeEmptyFolders: boolean
  enableOnlineLookup: boolean
  tmdbApiKey: string
  tmdbCachePath: string
}

const DEFAULT_DRAFT: ConfigDraft = {
  sourcePath: '.\\inbox',
  moviesPath: '.\\library\\Movies',
  tvShowsPath: '.\\library\\TV Shows',
  unmatchedPath: '.\\library\\_Needs Review',
  logsPath: '.\\logs',
  contentType: 'Auto',
  includeSidecars: true,
  includeExactArtworkSidecars: true,
  keepQualityTags: true,
  skipSamples: true,
  minimumVideoSizeMB: 20,
  moveUnmatched: false,
  removeEmptyFolders: false,
  enableOnlineLookup: true,
  tmdbApiKey: '',
  tmdbCachePath: '.\\tmdb-cache.json',
}

const YES_NO_OPTIONS = [
  { label: 'Áno', value: 'true' },
  { label: 'Nie', value: 'false' },
]
const CONTENT_TYPE_OPTIONS = [
  { label: 'Auto (filmy aj seriály)', value: 'Auto' },
  { label: 'Iba filmy', value: 'Movies' },
  { label: 'Iba seriály', value: 'TV' },
]

type TextFieldKey =
  | 'sourcePath'
  | 'moviesPath'
  | 'tvShowsPath'
  | 'unmatchedPath'
  | 'logsPath'
  | 'minimumVideoSizeMB'
  | 'tmdbApiKey'
type BooleanFieldKey =
  | 'includeSidecars'
  | 'includeExactArtworkSidecars'
  | 'keepQualityTags'
  | 'skipSamples'
  | 'moveUnmatched'
  | 'removeEmptyFolders'
  | 'enableOnlineLookup'

type WizardStep =
  | { kind: 'text'; key: TextFieldKey; label: string }
  | { kind: 'select'; key: 'contentType'; label: string }
  | { kind: 'boolean'; key: BooleanFieldKey; label: string }

const STEPS: WizardStep[] = [
  { kind: 'text', key: 'sourcePath', label: 'Zdrojový priečinok (kam padajú stiahnuté súbory)' },
  { kind: 'text', key: 'moviesPath', label: 'Priečinok pre filmy' },
  { kind: 'text', key: 'tvShowsPath', label: 'Priečinok pre seriály' },
  { kind: 'text', key: 'unmatchedPath', label: 'Priečinok pre nerozpoznané súbory (prázdne = žiadny)' },
  { kind: 'text', key: 'logsPath', label: 'Priečinok pre CSV logy' },
  { kind: 'select', key: 'contentType', label: 'Typ obsahu' },
  { kind: 'boolean', key: 'includeSidecars', label: 'Presúvať titulky a sidecar súbory?' },
  { kind: 'boolean', key: 'includeExactArtworkSidecars', label: 'Presúvať aj presne pomenované .nfo/.jpg/.png?' },
  { kind: 'boolean', key: 'keepQualityTags', label: 'Zachovať tagy kvality (1080p, x264, ...) v názve?' },
  { kind: 'boolean', key: 'skipSamples', label: 'Preskočiť malé "sample" súbory?' },
  { kind: 'text', key: 'minimumVideoSizeMB', label: 'Minimálna veľkosť videa v MB (pod ňou sa sample preskočí)' },
  { kind: 'boolean', key: 'moveUnmatched', label: 'Presúvať nerozpoznané súbory do Unmatched priečinka?' },
  { kind: 'boolean', key: 'removeEmptyFolders', label: 'Po apply zmazať prázdne priečinky v zdroji?' },
  { kind: 'boolean', key: 'enableOnlineLookup', label: 'Hľadať anglické názvy, roky a názvy epizód online cez TMDb?' },
  {
    kind: 'text',
    key: 'tmdbApiKey',
    label: 'TMDb API kľúč (zadarmo na themoviedb.org; nechaj prázdne na vypnutie)',
  },
]

export interface ConfigWizardProps {
  configPath: string
  onDone: (configPath: string) => void
}

export function ConfigWizard({ configPath, onDone }: ConfigWizardProps) {
  const [stepIndex, setStepIndex] = useState(0)
  const [draft, setDraft] = useState<ConfigDraft>(DEFAULT_DRAFT)
  const [textValue, setTextValue] = useState('')
  const [saved, setSaved] = useState(false)

  const step = STEPS[stepIndex]

  async function commit(nextDraft: ConfigDraft) {
    setDraft(nextDraft)
    if (stepIndex + 1 < STEPS.length) {
      setStepIndex(stepIndex + 1)
      setTextValue('')
      return
    }
    const { sourcePath, moviesPath, tvShowsPath, unmatchedPath, logsPath, ...rest } = nextDraft
    await writeFile(
      configPath,
      JSON.stringify({ sourcePath, moviesPath, tvShowsPath, unmatchedPath, logsPath, ...rest }, null, 2),
      'utf8',
    )
    setSaved(true)
    onDone(configPath)
  }

  if (saved || !step) {
    return <Text color="green">Konfigurácia uložená: {configPath}</Text>
  }

  if (step.kind === 'text') {
    const currentValue = textValue === '' ? String(draft[step.key]) : textValue
    return (
      <Box flexDirection="column">
        <Text>{step.label}:</Text>
        <TextInput
          value={currentValue}
          onChange={setTextValue}
          onSubmit={(value) => {
            const parsedNumber = Number(value)
            const parsed: string | number =
              step.key === 'minimumVideoSizeMB'
                ? value.trim() !== '' && !Number.isNaN(parsedNumber)
                  ? parsedNumber
                  : draft.minimumVideoSizeMB
                : value
            void commit({ ...draft, [step.key]: parsed })
          }}
        />
      </Box>
    )
  }

  if (step.kind === 'select') {
    return (
      <Box flexDirection="column">
        <Text>{step.label}:</Text>
        <SelectInput
          items={CONTENT_TYPE_OPTIONS}
          onSelect={(item) => void commit({ ...draft, contentType: item.value as ConfigDraft['contentType'] })}
        />
      </Box>
    )
  }

  return (
    <Box flexDirection="column">
      <Text>{step.label}:</Text>
      <SelectInput
        items={YES_NO_OPTIONS}
        onSelect={(item) => void commit({ ...draft, [step.key]: item.value === 'true' })}
      />
    </Box>
  )
}
```

(Only additions vs. today's file: the 3 new `ConfigDraft` fields, their defaults, `tmdbApiKey` added to `TextFieldKey`, `enableOnlineLookup` added to `BooleanFieldKey`, and 2 new entries appended to `STEPS`. `tmdbCachePath` deliberately has no `STEPS` entry — its default is written as-is.)

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: clean, no errors.

Run: `bun test`
Expected: PASS — unaffected (no test file touches this component).

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/ConfigWizard.tsx
git commit -m "feat: add TMDb steps to the config wizard"
```

---

### Task 11: TMDb lookup progress screen + CLI wiring

**Files:**
- Create: `src/tui/screens/TmdbLookupProgress.tsx`
- Modify: `src/cli/main.ts`

**Interfaces:**
- Produces: `TmdbLookupProgress` component with props `{ config: ResolvedConfig; runId: string; timestamp: string; mode: RunMode; onDone: (plan: PlanRow[]) => void }`.
- Consumes: `buildPlan` (Task 9).

No test file (same TUI-untested convention as Task 10).

- [ ] **Step 1: Write the implementation**

Create `src/tui/screens/TmdbLookupProgress.tsx`:

```tsx
import { useEffect, useState } from 'react'
import { Text } from 'ink'
import { buildPlan } from '../../core/planBuilder.ts'
import type { ResolvedConfig } from '../../core/config.ts'
import type { PlanRow, RunMode } from '../../core/types.ts'

export interface TmdbLookupProgressProps {
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  onDone: (plan: PlanRow[]) => void
}

export function TmdbLookupProgress({ config, runId, timestamp, mode, onDone }: TmdbLookupProgressProps) {
  const [progress, setProgress] = useState({ done: 0, total: 0 })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const plan = await buildPlan(config, runId, timestamp, mode, {
          onProgress: (next) => {
            if (!cancelled) setProgress(next)
          },
        })
        if (!cancelled) onDone(plan)
      } catch (error) {
        if (!cancelled) {
          console.error(error instanceof Error ? error.message : String(error))
          process.exitCode = 1
          onDone([])
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Text>
      Vyhľadávam na TMDb... ({progress.done}/{progress.total})
    </Text>
  )
}
```

Now wire it into `src/cli/main.ts`. Add an import near the other screen imports:

```ts
import { TmdbLookupProgress } from '../tui/screens/TmdbLookupProgress.tsx'
```

Add a new helper function, right after `runApply` and before `runPreviewOrApply`:

```ts
async function runTmdbLookup(config: ResolvedConfig, runId: string, timestamp: string, mode: RunMode): Promise<PlanRow[]> {
  return new Promise((resolve) => {
    const { unmount } = render(
      React.createElement(TmdbLookupProgress, {
        config,
        runId,
        timestamp,
        mode,
        onDone: (plan: PlanRow[]) => {
          unmount()
          resolve(plan)
        },
      }),
    )
  })
}
```

In `runPreviewOrApply`, change:

```ts
  const config = await loadConfig(configPath)
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const plan = await buildPlan(config, runId, timestamp, mode)
```

to:

```ts
  const config = await loadConfig(configPath)
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const plan =
    config.enableOnlineLookup && config.tmdbApiKey !== ''
      ? await runTmdbLookup(config, runId, timestamp, mode)
      : await buildPlan(config, runId, timestamp, mode)
```

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: clean.

Run: `bun test`
Expected: PASS — full suite unaffected.

Run: `bun run build`
Expected: `plexorg.exe` builds successfully.

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/TmdbLookupProgress.tsx src/cli/main.ts
git commit -m "feat: show TMDb lookup progress and wire it into the CLI"
```

---

### Task 12: Example config, README, .gitignore

**Files:**
- Modify: `organizer.config.json`
- Modify: `README.md`
- Modify: `.gitignore`

- [ ] **Step 1: Update the example config**

In `organizer.config.json`, after the `"removeEmptyFolders": false` line, add:

```json
  "removeEmptyFolders": false,
  "enableOnlineLookup": true,
  "tmdbApiKey": "",
  "tmdbCachePath": ".\\tmdb-cache.json"
```

(i.e. add the 3 new keys after `removeEmptyFolders`, keeping the file valid JSON — the existing `removeEmptyFolders` line loses its trailing comma-less position and gains one).

- [ ] **Step 2: Add cache file to .gitignore**

In `.gitignore`, add a new line near the `logs` entry:

```
tmdb-cache.json
```

- [ ] **Step 3: Document TMDb in the README**

In `README.md`, in the "Dôležité nastavenia" bullet list, add:

```markdown
- `enableOnlineLookup`: predvolene `true`; keď je zapnuté a `tmdbApiKey` je vyplnený,
  filmy/seriály bez roka alebo so slovenským/českým názvom sa doplnia z TMDb
  (anglický názov, rok, názov epizódy)
- `tmdbApiKey`: TMDb v3 API kľúč, zadarmo na https://www.themoviedb.org/settings/api;
  prázdny kľúč = žiadne online vyhľadávanie bez ohľadu na `enableOnlineLookup`
- `tmdbCachePath`: kam sa ukladajú výsledky vyhľadávania (30-dňová platnosť),
  predvolene `.\tmdb-cache.json`
```

Also add a short paragraph right after the existing "Bezpečnostný model" section (before "## Nastavenie"):

```markdown
## TMDb integrácia

Ak súbor nemá v názve rok vydania, alebo má slovenský/český názov, `plexorg`
sa (keď je `enableOnlineLookup` zapnuté a `tmdbApiKey` vyplnený) opýta
[TMDb](https://www.themoviedb.org/) na anglický názov, rok vydania a — pri
seriáloch — aj anglický názov epizódy. Bez kľúča alebo pri výpadku siete sa
nástroj spoľahlivo vráti k pôvodnému správaniu (lokálny parse z názvu
súboru), nič sa nezablokuje. Kľúč si zadáš pri prvom spustení cez
`plexorg config` (bezplatná registrácia na themoviedb.org).
```

- [ ] **Step 4: Verify**

Run: `bun test && bun run typecheck`
Expected: PASS, clean.

- [ ] **Step 5: Commit**

```bash
git add organizer.config.json .gitignore README.md
git commit -m "docs: document the TMDb integration"
```

---

## Final Verification

After all 12 tasks:

```bash
bun test
bun run typecheck
bun run build
```

Expected: full test suite green (74 original + all new tests from this plan), `tsc` clean, `plexorg.exe` builds. Per this project's established convention, the TUI screens themselves (`ConfigWizard`, `TmdbLookupProgress`, `PlanReview`) still need a manual smoke test on a real terminal with a real TMDb key — flag this to the user the same way prior TUI work was flagged, it is not covered by the automated suite.
