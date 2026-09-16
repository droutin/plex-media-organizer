# TMDb File Metadata Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Write full TMDb metadata next to/into every organized video: tags inside MKV/MP4 (visible in Windows Explorer → Properties → Details), Kodi `.nfo` sidecars, and poster/fanart images — during `plexorg apply` and via a new `plexorg tag` command for an already organized library.

**Architecture:** The TMDb lookup (`enrichment.ts`) additionally fetches movie/show/season details and turns them into a container-agnostic `MediaMetadata`. `computePlan` emits new plan rows (`WriteTags`, `WriteNfo`, `SaveArtwork`) after moves, each carrying a precomputed `payload` (Matroska tags XML, Windows property values, NFO text, image URL). `applyPlanRow` executes them through a `MetadataWriter` (mkvpropedit for MKV, a long-lived PowerShell Windows Property System session for MP4, fs + fetch for NFO/images). Undo deletes created NFO/image files.

**Tech Stack:** TypeScript, Bun 1.4 (`bun:test`, `Bun.spawn`, text imports), zod 4, Ink/React, MKVToolNix (`mkvpropedit`/`mkvmerge`), Windows PowerShell 5.1 + C# `Add-Type`.

**Spec:** `docs/superpowers/specs/2026-09-16-tmdb-file-metadata-design.md` — read it before starting any task; it records the spike facts (which tags Explorer/Icaros show, which MP4 properties are writable).

## Global Constraints

- No new npm dependencies.
- TMDb requests always use `language=en-US`.
- Slovak user-facing strings (reasons, TUI text), matching `ConfigWizard.tsx`/`planBuilder.ts` tone.
- `computePlan` stays synchronous; everything injected (`destinationExists`, `metadataEnvironment`).
- Never overwrite a file plexorg did not create. Video tags are the only in-place modification.
- Matroska: cover attachment and tags are written in **two separate** `mkvpropedit` calls (one combined call hides all tags from Icaros).
- Matroska: every Explorer-visible field is **one** SimpleTag; multiple values joined with `; ` (Icaros shows only the last of repeated tags). `RATING` is an integer 1–5.
- MP4: `System.Music.Genre` and `System.Music.Artist` are single strings; `System.Copyright` and `System.ParentalRatingReason` are never written.
- Windows `System.Rating` by stars: 1→1, 2→25, 3→50, 4→75, 5→99.
- Code style: follow every rule in `~/.claude/skills/token-economy/code-style-contract.md`.
- Commits: subject only, Karma format (`feat: …`, `test: …`), no body, no trailers.
- Verification commands: `bun test` and `bun run typecheck` must pass at the end of every task. Baseline before Task 1: 134 tests pass.
- Test fixtures source (already generated, copy them in Task 2): `C:\Users\rvase\AppData\Local\Temp\claude\C--Projects-oss-plex-media-organizer\eeceb1d7-1a7f-4147-9412-33c3a711c2c7\scratchpad\fixtures\` containing `tmdb-movie-603.json`, `tmdb-tv-1399.json`, `tmdb-season-1399-1.json`, `clip.mkv`, `clip.mp4`, `cover.jpg`.
- Tools installed on the dev machine: MKVToolNix at `C:\Program Files\MKVToolNix`, Icaros property handler active for `.mkv`.

## File Map

| File | Responsibility |
|---|---|
| `src/core/config.ts` | new config keys, `metadataOutputsEnabled` |
| `src/core/testing/baseConfig.ts` | shared `ResolvedConfig` for tests |
| `src/core/testing/tmdbFakes.ts` | shared fake TMDb client/cache + season builder |
| `src/core/testing/metadataFakes.ts` | shared fake `MetadataEnvironment` + fixture metadata |
| `src/core/tmdbSchemas.ts` | zod schemas for TMDb details/season responses, `realEpisodeName` |
| `src/core/tmdbClient.ts` | `getMovieDetails`, `getTvDetails`, `getSeason` |
| `src/core/enrichment.ts` | `matchFilesOnTmdb` → `Map<fileKey, TmdbMatch>` with metadata |
| `src/core/types.ts` | new actions/status/mode, `TmdbMatch`, `MetadataPayload`, `PlanScope` |
| `src/core/planBuilder.ts` | metadata rows, `scope`, `buildTagPlan` |
| `src/core/applyPlan.ts` | metadata row dispatch |
| `src/core/undoPlan.ts` | delete rows for created files |
| `src/core/metadata/mediaMetadata.ts` | `MediaMetadata` model + builders from TMDb |
| `src/core/metadata/explorerFields.ts` | metadata → Explorer Details fields |
| `src/core/metadata/xml.ts` | XML escaping/rendering |
| `src/core/metadata/matroskaTags.ts` | Matroska tags XML |
| `src/core/metadata/tmdbImages.ts` | TMDb image URLs |
| `src/core/metadata/kodiNfo.ts` | NFO builders, plexorg marker |
| `src/core/metadata/mp4Layout.ts` | MP4 top-level atom order |
| `src/core/metadata/windowsPropertyStore.ts` + `.ps1` | property values + PowerShell session |
| `src/core/metadata/runProcess.ts` | spawn helper |
| `src/core/metadata/mkvToolNix.ts` | mkvpropedit/mkvmerge commands |
| `src/core/metadata/artwork.ts` | artwork targets, download, hide |
| `src/core/metadata/metadataEnvironment.ts` | plan-time tool/handler detection |
| `src/core/metadata/metadataRows.ts` | metadata plan rows |
| `src/core/metadata/metadataWriter.ts` | apply-time writers |
| `src/core/metadata/fixtures/` | test fixtures + `fixturePath` |
| `src/types/ps1.d.ts` | `*.ps1` text module declaration |
| `src/cli/main.ts`, `src/tui/**` | `tag` command, mode `Tag`, writer wiring |

---

### Task 1: Config keys and shared test config

**Files:**
- Modify: `src/core/config.ts`
- Create: `src/core/testing/baseConfig.ts`
- Modify: `src/core/config.test.ts`, `src/core/enrichment.test.ts`, `src/core/planBuilder.test.ts`, `src/core/videoFiles.test.ts`
- Modify: `src/tui/screens/ConfigWizard.tsx`

**Interfaces:**
- Produces: `ResolvedConfig` gains `writeFileTags: boolean`, `writeNfo: boolean`, `downloadArtwork: boolean`, `embedCoverArt: boolean`, `mkvToolNixPath: string`; `metadataOutputsEnabled(config: ResolvedConfig): boolean`; `baseConfig(overrides?: Partial<ResolvedConfig>): ResolvedConfig` from `src/core/testing/baseConfig.ts` (metadata outputs all `false`, `enableOnlineLookup: false`, `tmdbApiKey: ''`).

- [ ] **Step 1: Write failing config tests** — append inside the existing `describe` in `src/core/config.test.ts` (reuse its `writeConfig`/`dir` helpers) and add a new `describe`:

```ts
  test('applies metadata output defaults when omitted', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.writeFileTags).toBe(true)
    expect(config.writeNfo).toBe(true)
    expect(config.downloadArtwork).toBe(true)
    expect(config.embedCoverArt).toBe(true)
    expect(config.mkvToolNixPath).toBe('C:\\Program Files\\MKVToolNix')
  })

  test('resolves a relative mkvToolNixPath against the config directory', async () => {
    const configPath = await writeConfig({ mkvToolNixPath: '.\\tools\\mkv' })
    const config = await loadConfig(configPath)
    expect(config.mkvToolNixPath).toBe(join(dir, 'tools', 'mkv'))
  })
```

```ts
describe('metadataOutputsEnabled', () => {
  const online = { enableOnlineLookup: true, tmdbApiKey: 'key' }

  test('is true when online lookup works and one output is on', () => {
    expect(metadataOutputsEnabled(baseConfig({ ...online, writeNfo: true }))).toBe(true)
  })

  test('is false when every output is off', () => {
    expect(metadataOutputsEnabled(baseConfig(online))).toBe(false)
  })

  test('is false without an API key even when outputs are on', () => {
    expect(metadataOutputsEnabled(baseConfig({ enableOnlineLookup: true, tmdbApiKey: '', writeFileTags: true }))).toBe(false)
  })

  test('is false when online lookup is disabled', () => {
    expect(metadataOutputsEnabled(baseConfig({ enableOnlineLookup: false, tmdbApiKey: 'key', downloadArtwork: true }))).toBe(false)
  })

  test('ignores embedCoverArt alone', () => {
    expect(metadataOutputsEnabled(baseConfig({ ...online, embedCoverArt: true }))).toBe(false)
  })
})
```

Imports to add: `metadataOutputsEnabled` from `./config.ts`, `baseConfig` from `./testing/baseConfig.ts`.

- [ ] **Step 2: Run** `bun test src/core/config.test.ts` — Expected: FAIL (`baseConfig` module missing, new fields undefined).

- [ ] **Step 3: Implement config** — in `src/core/config.ts`:

Add to `ConfigSchema` after `tmdbCachePath`:

```ts
  writeFileTags: z.boolean().optional().default(true),
  writeNfo: z.boolean().optional().default(true),
  downloadArtwork: z.boolean().optional().default(true),
  embedCoverArt: z.boolean().optional().default(true),
  // install directory of the MKVToolNix installer / winget package MoritzBunkus.MKVToolNix
  mkvToolNixPath: z.string().optional().default('C:\\Program Files\\MKVToolNix'),
```

Add the five fields to `ResolvedConfig` (same names/types) and to `resolved`:

```ts
    writeFileTags: parsed.writeFileTags,
    writeNfo: parsed.writeNfo,
    downloadArtwork: parsed.downloadArtwork,
    embedCoverArt: parsed.embedCoverArt,
    mkvToolNixPath: resolveConfiguredPath(parsed.mkvToolNixPath, configDirectory),
```

Add:

```ts
export function metadataOutputsEnabled(config: ResolvedConfig): boolean {
  return (
    config.enableOnlineLookup &&
    config.tmdbApiKey !== '' &&
    (config.writeFileTags || config.writeNfo || config.downloadArtwork)
  )
}
```

- [ ] **Step 4: Create `src/core/testing/baseConfig.ts`**

```ts
import type { ResolvedConfig } from '../config.ts'

export function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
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
    writeFileTags: false,
    writeNfo: false,
    downloadArtwork: false,
    embedCoverArt: false,
    mkvToolNixPath: 'C:\\Program Files\\MKVToolNix',
    ...overrides,
  }
}
```

- [ ] **Step 5: Replace the local `baseConfig` copies**
  - `src/core/planBuilder.test.ts` and `src/core/videoFiles.test.ts`: delete the local `function baseConfig`, import from `./testing/baseConfig.ts`. Check `videoFiles.test.ts`'s local copy for values that differ from the shared one and pass those as overrides at its call sites.
  - `src/core/enrichment.test.ts`: delete the local `function baseConfig`, import the shared one as `sharedBaseConfig`, and add
    ```ts
    function baseConfig(overrides: Partial<ResolvedConfig> = {}): ResolvedConfig {
      return sharedBaseConfig({ enableOnlineLookup: true, tmdbApiKey: 'test-key', ...overrides })
    }
    ```

- [ ] **Step 6: Config wizard** — in `src/tui/screens/ConfigWizard.tsx`:
  - `ConfigDraft`: add `writeFileTags: boolean`, `writeNfo: boolean`, `downloadArtwork: boolean`, `embedCoverArt: boolean`, `mkvToolNixPath: string`.
  - `DEFAULT_DRAFT`: add `writeFileTags: true, writeNfo: true, downloadArtwork: true, embedCoverArt: true, mkvToolNixPath: 'C:\\Program Files\\MKVToolNix'`.
  - `TextFieldKey` += `'mkvToolNixPath'`; `BooleanFieldKey` += `'writeFileTags' | 'writeNfo' | 'downloadArtwork' | 'embedCoverArt'`.
  - Append to `STEPS` after the `tmdbApiKey` step:
    ```ts
      { kind: 'boolean', key: 'writeFileTags', label: 'Zapisovať metadáta z TMDb priamo do MKV/MP4 (Windows Details)?' },
      { kind: 'boolean', key: 'embedCoverArt', label: 'Vložiť do MKV aj obal (cover)?' },
      { kind: 'text', key: 'mkvToolNixPath', label: 'Priečinok MKVToolNix (mkvpropedit.exe, mkvmerge.exe)' },
      { kind: 'boolean', key: 'writeNfo', label: 'Vytvárať .nfo súbory (Kodi, Jellyfin, Plex NFO agent)?' },
      { kind: 'boolean', key: 'downloadArtwork', label: 'Sťahovať poster.jpg, fanart.jpg a postery sezón?' },
    ```

- [ ] **Step 7: Run** `bun test` and `bun run typecheck` — Expected: all pass (134 + 7 new).

- [ ] **Step 8: Commit**

```bash
git add src/core/config.ts src/core/config.test.ts src/core/testing/baseConfig.ts src/core/enrichment.test.ts src/core/planBuilder.test.ts src/core/videoFiles.test.ts src/tui/screens/ConfigWizard.tsx
git commit -m "feat: add metadata output config keys"
```

---

### Task 2: TMDb detail schemas and client methods

**Files:**
- Create: `src/core/tmdbSchemas.ts`, `src/core/testing/tmdbFakes.ts`, `src/core/metadata/fixtures/fixtures.ts`
- Copy into `src/core/metadata/fixtures/`: all six fixture files listed in Global Constraints
- Modify: `src/core/tmdbClient.ts`, `src/core/tmdbClient.test.ts`, `src/core/enrichment.ts`, `src/core/enrichment.test.ts`, `src/core/planBuilder.test.ts`

**Interfaces:**
- Produces: `TmdbMovieDetailsSchema`, `TmdbTvDetailsSchema`, `TmdbSeasonSchema`; types `TmdbMovieDetails`, `TmdbTvDetails`, `TmdbSeason`, `TmdbCastMember`, `TmdbCrewMember`; `realEpisodeName(name: string): string | undefined`.
- Produces: `TmdbClient` = `{ searchMovie; searchTv; getMovieDetails(movieId: number): Promise<TmdbMovieDetails | null>; getTvDetails(showId: number): Promise<TmdbTvDetails | null>; getSeason(showId: number, season: number): Promise<TmdbSeason | null> }` (`getSeasonEpisodeNames` removed). `null` = HTTP 404. Malformed body → `TmdbNetworkError`.
- Produces: `fixturePath(name: string): string`, `loadJsonFixture(name: string): unknown` (`fixtures/fixtures.ts`).
- Produces (`testing/tmdbFakes.ts`): `fakeTmdbClient(overrides?: Partial<TmdbClient>): TmdbClient`, `fakeTmdbCache(): TmdbCache`, `seasonWithEpisodeNames(seasonNumber: number, names: Record<number, string>): TmdbSeason`.

- [ ] **Step 1: Copy fixtures**

```bash
mkdir -p src/core/metadata/fixtures
cp "/c/Users/rvase/AppData/Local/Temp/claude/C--Projects-oss-plex-media-organizer/eeceb1d7-1a7f-4147-9412-33c3a711c2c7/scratchpad/fixtures/"{tmdb-movie-603.json,tmdb-tv-1399.json,tmdb-season-1399-1.json,clip.mkv,clip.mp4,cover.jpg} src/core/metadata/fixtures/
```

Create `src/core/metadata/fixtures/fixtures.ts`:

```ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function fixturePath(name: string): string {
  return join(import.meta.dir, name)
}

export function loadJsonFixture(name: string): unknown {
  return JSON.parse(readFileSync(fixturePath(name), 'utf8'))
}
```

- [ ] **Step 2: Write failing client tests** — in `src/core/tmdbClient.test.ts` delete the whole `describe('getSeasonEpisodeNames', …)` block and add (reuse the file's `mockFetchOnce`/`mockFetchCapture` helpers; import `loadJsonFixture` from `./metadata/fixtures/fixtures.ts`):

```ts
  describe('getMovieDetails', () => {
    test('requests credits, release dates, keywords and external ids in one call', async () => {
      const captured = mockFetchCapture(200, loadJsonFixture('tmdb-movie-603.json'))
      const client = createTmdbClient('test-key')
      await client.getMovieDetails(603)
      const url = new URL(captured.calls[0]![0])
      expect(url.pathname).toBe('/3/movie/603')
      expect(url.searchParams.get('append_to_response')).toBe('credits,release_dates,keywords,external_ids')
      expect(url.searchParams.get('language')).toBe('en-US')
    })

    test('parses the details response', async () => {
      mockFetchOnce(200, loadJsonFixture('tmdb-movie-603.json'))
      const details = await createTmdbClient('test-key').getMovieDetails(603)
      expect(details?.title).toBe('The Matrix')
      expect(details?.credits.cast).toHaveLength(3)
      expect(details?.release_dates.find((entry) => entry.iso_3166_1 === 'US')?.release_dates).toHaveLength(2)
      expect(details?.keywords.map((keyword) => keyword.name)).toContain('dystopia')
      expect(details?.belongs_to_collection?.name).toBe('The Matrix Collection')
    })

    test('fills missing optional fields with empty values', async () => {
      mockFetchOnce(200, { id: 1, title: 'Bare', tagline: null, release_date: '' })
      const details = await createTmdbClient('test-key').getMovieDetails(1)
      expect(details?.tagline).toBe('')
      expect(details?.release_date).toBeNull()
      expect(details?.credits).toEqual({ cast: [], crew: [] })
      expect(details?.keywords).toEqual([])
      expect(details?.external_ids.imdb_id).toBeNull()
    })

    test('returns null on 404', async () => {
      mockFetchOnce(404, { status_message: 'not found' })
      expect(await createTmdbClient('test-key').getMovieDetails(1)).toBeNull()
    })

    test('throws TmdbNetworkError on a malformed body', async () => {
      mockFetchOnce(200, { id: 'not-a-number' })
      await expect(createTmdbClient('test-key').getMovieDetails(1)).rejects.toBeInstanceOf(TmdbNetworkError)
    })
  })

  describe('getTvDetails', () => {
    test('requests content ratings and external ids and parses them', async () => {
      const captured = mockFetchCapture(200, loadJsonFixture('tmdb-tv-1399.json'))
      const details = await createTmdbClient('test-key').getTvDetails(1399)
      const url = new URL(captured.calls[0]![0])
      expect(url.pathname).toBe('/3/tv/1399')
      expect(url.searchParams.get('append_to_response')).toBe('credits,content_ratings,keywords,external_ids')
      expect(details?.external_ids.tvdb_id).toBe(121361)
      expect(details?.content_ratings.find((entry) => entry.iso_3166_1 === 'US')?.rating).toBe('TV-MA')
      expect(details?.seasons.map((season) => season.poster_path)).toEqual([
        '/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg',
        '/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
        null,
      ])
    })
  })

  describe('getSeason', () => {
    test('parses episodes and coerces null counts and text', async () => {
      mockFetchOnce(200, loadJsonFixture('tmdb-season-1399-1.json'))
      const season = await createTmdbClient('test-key').getSeason(1399, 1)
      expect(season?.episodes).toHaveLength(3)
      expect(season?.episodes[0]?.crew.map((member) => member.job)).toContain('Director')
      expect(season?.episodes[2]?.overview).toBe('')
      expect(season?.episodes[2]?.vote_count).toBe(0)
      expect(season?.episodes[2]?.crew).toEqual([])
    })

    test('returns null on 404', async () => {
      mockFetchOnce(404, {})
      expect(await createTmdbClient('test-key').getSeason(1399, 99)).toBeNull()
    })
  })

  describe('realEpisodeName', () => {
    test('drops TMDb placeholder names and blanks', () => {
      expect(realEpisodeName('Episode 3')).toBeUndefined()
      expect(realEpisodeName('   ')).toBeUndefined()
      expect(realEpisodeName(' The Kingsroad ')).toBe('The Kingsroad')
    })
  })
```

`realEpisodeName` is imported from `./tmdbSchemas.ts`.

- [ ] **Step 3: Run** `bun test src/core/tmdbClient.test.ts` — Expected: FAIL (module/methods missing).

- [ ] **Step 4: Create `src/core/tmdbSchemas.ts`**

```ts
import { z } from 'zod'

const text = z.string().nullish().transform((value) => value ?? '')
const optionalText = z.string().nullish().transform((value) => (value ? value : null))
const optionalNumber = z.number().nullish().transform((value) => value ?? null)
const zeroIfMissing = z.number().nullish().transform((value) => value ?? 0)

function list<T extends z.ZodType>(item: T) {
  return z.array(item).nullish().transform((value) => value ?? [])
}

const NamedSchema = z.object({ name: z.string() })

const CastSchema = z.object({
  name: z.string(),
  character: text,
  order: zeroIfMissing,
  profile_path: optionalText,
})

const CrewSchema = z.object({
  name: z.string(),
  job: text,
  department: text,
})

const CreditsSchema = z
  .object({ cast: list(CastSchema), crew: list(CrewSchema) })
  .nullish()
  .transform((value) => value ?? { cast: [], crew: [] })

export const TmdbMovieDetailsSchema = z.object({
  id: z.number(),
  imdb_id: optionalText,
  title: z.string(),
  original_title: text,
  release_date: optionalText,
  tagline: text,
  overview: text,
  runtime: optionalNumber,
  genres: list(NamedSchema),
  production_companies: list(NamedSchema),
  production_countries: list(NamedSchema),
  vote_average: optionalNumber,
  vote_count: zeroIfMissing,
  poster_path: optionalText,
  backdrop_path: optionalText,
  belongs_to_collection: NamedSchema.nullish().transform((value) => value ?? null),
  credits: CreditsSchema,
  release_dates: z
    .object({
      results: list(
        z.object({
          iso_3166_1: z.string(),
          release_dates: list(z.object({ certification: text, type: optionalNumber })),
        }),
      ),
    })
    .nullish()
    .transform((value) => value?.results ?? []),
  keywords: z
    .object({ keywords: list(NamedSchema) })
    .nullish()
    .transform((value) => value?.keywords ?? []),
  external_ids: z
    .object({ imdb_id: optionalText })
    .nullish()
    .transform((value) => value ?? { imdb_id: null }),
})

export const TmdbTvDetailsSchema = z.object({
  id: z.number(),
  name: z.string(),
  original_name: text,
  first_air_date: optionalText,
  overview: text,
  tagline: text,
  genres: list(NamedSchema),
  networks: list(NamedSchema),
  created_by: list(NamedSchema),
  production_countries: list(NamedSchema),
  vote_average: optionalNumber,
  vote_count: zeroIfMissing,
  poster_path: optionalText,
  backdrop_path: optionalText,
  seasons: list(z.object({ season_number: z.number(), poster_path: optionalText })),
  credits: CreditsSchema,
  content_ratings: z
    .object({ results: list(z.object({ iso_3166_1: z.string(), rating: text })) })
    .nullish()
    .transform((value) => value?.results ?? []),
  keywords: z
    .object({ results: list(NamedSchema) })
    .nullish()
    .transform((value) => value?.results ?? []),
  external_ids: z
    .object({ imdb_id: optionalText, tvdb_id: optionalNumber })
    .nullish()
    .transform((value) => value ?? { imdb_id: null, tvdb_id: null }),
})

export const TmdbSeasonSchema = z.object({
  season_number: z.number(),
  poster_path: optionalText,
  episodes: list(
    z.object({
      id: z.number(),
      episode_number: z.number(),
      name: text,
      air_date: optionalText,
      overview: text,
      vote_average: optionalNumber,
      vote_count: zeroIfMissing,
      still_path: optionalText,
      crew: list(CrewSchema),
      guest_stars: list(CastSchema),
    }),
  ),
})

export type TmdbMovieDetails = z.output<typeof TmdbMovieDetailsSchema>
export type TmdbTvDetails = z.output<typeof TmdbTvDetailsSchema>
export type TmdbSeason = z.output<typeof TmdbSeasonSchema>
export type TmdbCastMember = z.output<typeof CastSchema>
export type TmdbCrewMember = z.output<typeof CrewSchema>

const EPISODE_PLACEHOLDER_PATTERN = /^Episode\s+\d+$/i

export function realEpisodeName(name: string): string | undefined {
  const trimmed = name.trim()
  return trimmed === '' || EPISODE_PLACEHOLDER_PATTERN.test(trimmed) ? undefined : trimmed
}
```

- [ ] **Step 5: Update `src/core/tmdbClient.ts`**
  - Remove `EPISODE_PLACEHOLDER_PATTERN` and `getSeasonEpisodeNames` (interface + implementation).
  - Import `z` from `zod` and the three schemas + types from `./tmdbSchemas.ts`.
  - Extend the interface:
    ```ts
      getMovieDetails(movieId: number): Promise<TmdbMovieDetails | null>
      getTvDetails(showId: number): Promise<TmdbTvDetails | null>
      getSeason(showId: number, season: number): Promise<TmdbSeason | null>
    ```
  - Add below `fetchJson`:
    ```ts
    async function fetchParsed<T extends z.ZodType>(
      url: string,
      headers: Record<string, string> | undefined,
      schema: T,
    ): Promise<z.output<T> | null> {
      const data = await fetchJson(url, headers)
      if (data === null) return null
      const parsed = schema.safeParse(data)
      if (!parsed.success) {
        throw new TmdbNetworkError(`TMDb vrátilo neočakávanú odpoveď: ${parsed.error.message}`)
      }
      return parsed.data
    }
    ```
  - Add to the returned object:
    ```ts
        getMovieDetails(movieId) {
          const params = buildParams({
            language: 'en-US',
            append_to_response: 'credits,release_dates,keywords,external_ids',
          })
          return fetchParsed(`${BASE_URL}/movie/${movieId}?${params}`, auth.headers, TmdbMovieDetailsSchema)
        },

        getTvDetails(showId) {
          const params = buildParams({
            language: 'en-US',
            append_to_response: 'credits,content_ratings,keywords,external_ids',
          })
          return fetchParsed(`${BASE_URL}/tv/${showId}?${params}`, auth.headers, TmdbTvDetailsSchema)
        },

        getSeason(showId, season) {
          const params = buildParams({ language: 'en-US' })
          return fetchParsed(`${BASE_URL}/tv/${showId}/season/${season}?${params}`, auth.headers, TmdbSeasonSchema)
        },
    ```

- [ ] **Step 6: Create `src/core/testing/tmdbFakes.ts`**

```ts
import type { TmdbCache } from '../tmdbCache.ts'
import type { TmdbClient } from '../tmdbClient.ts'
import type { TmdbSeason } from '../tmdbSchemas.ts'

export function fakeTmdbClient(overrides: Partial<TmdbClient> = {}): TmdbClient {
  return {
    searchMovie: async () => [],
    searchTv: async () => [],
    getMovieDetails: async () => null,
    getTvDetails: async () => null,
    getSeason: async () => null,
    ...overrides,
  }
}

export function fakeTmdbCache(): TmdbCache {
  const store = new Map<string, unknown>()
  return {
    get: (key) => store.get(key),
    set: (key, value) => {
      store.set(key, value)
    },
    save: async () => {},
  }
}

export function seasonWithEpisodeNames(seasonNumber: number, names: Record<number, string>): TmdbSeason {
  return {
    season_number: seasonNumber,
    poster_path: null,
    episodes: Object.entries(names).map(([episodeNumber, name]) => ({
      id: seasonNumber * 1000 + Number(episodeNumber),
      episode_number: Number(episodeNumber),
      name,
      air_date: null,
      overview: '',
      vote_average: null,
      vote_count: 0,
      still_path: null,
      crew: [],
      guest_stars: [],
    })),
  }
}
```

- [ ] **Step 7: Switch enrichment to `getSeason`** — in `src/core/enrichment.ts` replace the season loop and the episode title lookup:

```ts
    const seasonsNeeded = [...new Set([...show.episodes.values()].map((need) => need.season))]
    const seasons = new Map<number, TmdbSeason | null>()
    for (const season of seasonsNeeded) {
      const seasonCacheKey = `seasonDetails|${match.id}|${season}`
      let seasonData = cache.get(seasonCacheKey) as TmdbSeason | null | undefined
      if (seasonData === undefined) {
        const fetched = await withCircuitBreaker(() => client.getSeason(match.id, season))
        if (fetched === undefined) {
          seasonData = null
        } else {
          seasonData = fetched
          cache.set(seasonCacheKey, fetched)
        }
      }
      seasons.set(season, seasonData)
    }

    for (const episodeNeed of show.episodes.values()) {
      const episodeName = seasons
        .get(episodeNeed.season)
        ?.episodes.find((episode) => episode.episode_number === episodeNeed.episode)?.name
      const episodeTitle = episodeName === undefined ? undefined : realEpisodeName(episodeName)
      for (const fileKey of episodeNeed.fileKeys) {
        overrides.set(fileKey, { kind: 'tv', title: match.name, year: match.firstAirYear, episodeTitle })
      }
    }
```

Import `realEpisodeName` and `type TmdbSeason` from `./tmdbSchemas.ts`.

- [ ] **Step 8: Update test fakes**
  - `src/core/enrichment.test.ts`: delete local `fakeClient`/`fakeCache`; import `fakeTmdbClient as fakeClient`, `fakeTmdbCache as fakeCache`, `seasonWithEpisodeNames` from `./testing/tmdbFakes.ts`. Replace every `getSeasonEpisodeNames: async () => ({ 1: 'Winter Is Coming' })` with `getSeason: async () => seasonWithEpisodeNames(1, { 1: 'Winter Is Coming' })` (same pattern for the other two: `({})` → `seasonWithEpisodeNames(1, {})`, `{ 1: 'First Episode', 2: 'Second Episode' }` → `seasonWithEpisodeNames(1, { 1: 'First Episode', 2: 'Second Episode' })`).
  - Add test:
    ```ts
      test('ignores a TMDb placeholder episode name', async () => {
        const file = sourceFile({ fullPath: 'C:\\Inbox\\Show S01E03.mkv', baseName: 'Show S01E03' })
        const client = fakeClient({
          searchTv: async () => [{ id: 1, name: 'Show', firstAirYear: 2011 }],
          getSeason: async () => seasonWithEpisodeNames(1, { 3: 'Episode 3' }),
        })
        const overrides = await buildTitleOverrides([file], baseConfig(), client, fakeCache())
        expect(overrides.get('c:\\inbox|show s01e03')?.episodeTitle).toBeUndefined()
      })
    ```
  - `src/core/planBuilder.test.ts`: delete the local `fakeCache` inside `describe('buildPlan')`, use `fakeTmdbCache()`; build clients with `fakeTmdbClient({ … })`; the House of the Dragon client becomes `getSeason: async (_showId, season) => seasonWithEpisodeNames(season, season === 1 ? { 1: 'The Heirs of the Dragon' } : {})`.

- [ ] **Step 9: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 10: Commit**

```bash
git add src/core/tmdbSchemas.ts src/core/tmdbClient.ts src/core/tmdbClient.test.ts src/core/enrichment.ts src/core/enrichment.test.ts src/core/planBuilder.test.ts src/core/testing/tmdbFakes.ts src/core/metadata/fixtures
git commit -m "feat: fetch TMDb movie, show and season details"
```

---
### Task 3: MediaMetadata model

**Files:**
- Create: `src/core/metadata/mediaMetadata.ts`, `src/core/metadata/mediaMetadata.test.ts`

**Interfaces:**
- Consumes: `TmdbMovieDetails`, `TmdbTvDetails`, `TmdbSeason`, `TmdbCastMember`, `TmdbCrewMember`, `realEpisodeName`, the three schemas (tests), `loadJsonFixture`.
- Produces:
  ```ts
  interface CastMember { name: string; character: string; order: number; profilePath: string | null }
  interface MovieMetadata { kind: 'movie'; tmdbId: number; imdbId: string | null; title: string; originalTitle: string; releaseDate: string | null; tagline: string; overview: string; runtimeMinutes: number | null; genres: string[]; directors: string[]; writers: string[]; producers: string[]; composers: string[]; cast: CastMember[]; studios: string[]; countries: string[]; certification: string | null; voteAverage: number | null; voteCount: number; keywords: string[]; collection: string | null; posterPath: string | null; backdropPath: string | null }
  interface ShowMetadata { tmdbId: number; imdbId: string | null; tvdbId: number | null; title: string; originalTitle: string; firstAirDate: string | null; overview: string; tagline: string; genres: string[]; networks: string[]; creators: string[]; countries: string[]; certification: string | null; voteAverage: number | null; voteCount: number; keywords: string[]; cast: CastMember[]; posterPath: string | null; backdropPath: string | null; seasonPosterPaths: Record<number, string> }
  interface EpisodeDetails { tmdbId: number; number: number; title: string; airDate: string | null; overview: string; directors: string[]; writers: string[]; guestStars: CastMember[]; voteAverage: number | null; voteCount: number; stillPath: string | null }
  interface EpisodeMetadata { kind: 'episode'; show: ShowMetadata; season: number; episodes: EpisodeDetails[] }
  type MediaMetadata = MovieMetadata | EpisodeMetadata
  function movieMetadataFromTmdb(details: TmdbMovieDetails): MovieMetadata
  function showMetadataFromTmdb(details: TmdbTvDetails): ShowMetadata
  function episodeDetailsFromTmdb(season: TmdbSeason, episodeNumber: number): EpisodeDetails | null
  function episodeMetadataFromTmdb(show: ShowMetadata, season: TmdbSeason, firstEpisode: number, lastEpisode: number | null): EpisodeMetadata | null
  function yearFromDate(date: string | null): number | null
  ```

- [ ] **Step 1: Write the failing test** — `src/core/metadata/mediaMetadata.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from '../tmdbSchemas.ts'
import { loadJsonFixture } from './fixtures/fixtures.ts'
import {
  episodeDetailsFromTmdb,
  episodeMetadataFromTmdb,
  movieMetadataFromTmdb,
  showMetadataFromTmdb,
  yearFromDate,
} from './mediaMetadata.ts'

const movieDetails = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
const tvDetails = TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))

describe('movieMetadataFromTmdb', () => {
  const movie = movieMetadataFromTmdb(movieDetails)

  test('picks crew by job and writers by department, without duplicates', () => {
    expect(movie.directors).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
    expect(movie.writers).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
    expect(movie.producers).toEqual(['Joel Silver'])
    expect(movie.composers).toEqual(['Don Davis'])
  })

  test('orders cast by billing order', () => {
    expect(movie.cast.map((member) => member.name)).toEqual(['Keanu Reeves', 'Laurence Fishburne', 'Carrie-Anne Moss'])
    expect(movie.cast[0]).toEqual({
      name: 'Keanu Reeves',
      character: 'Thomas A. Anderson / Neo',
      order: 0,
      profilePath: '/4D0PpNI0kmP58hgrwGC3wCjxhnm.jpg',
    })
  })

  test('prefers the US theatrical certification over an empty one', () => {
    expect(movie.certification).toBe('R')
  })

  test('maps identity, text and artwork fields', () => {
    expect(movie).toMatchObject({
      kind: 'movie',
      tmdbId: 603,
      imdbId: 'tt0133093',
      releaseDate: '1999-03-31',
      runtimeMinutes: 136,
      genres: ['Action', 'Science Fiction'],
      studios: ['Warner Bros. Pictures', 'Village Roadshow Pictures'],
      countries: ['United States of America'],
      collection: 'The Matrix Collection',
      voteAverage: 8.2,
      voteCount: 26143,
      posterPath: '/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg',
    })
    expect(movie.keywords).toContain('dystopia')
  })

  test('handles a response with only the required fields', () => {
    const bare = movieMetadataFromTmdb(TmdbMovieDetailsSchema.parse({ id: 1, title: 'Bare' }))
    expect(bare).toMatchObject({ certification: null, cast: [], releaseDate: null, imdbId: null, collection: null })
  })

  test('falls back to external_ids for the IMDb id', () => {
    const details = TmdbMovieDetailsSchema.parse({ id: 1, title: 'X', external_ids: { imdb_id: 'tt1' } })
    expect(movieMetadataFromTmdb(details).imdbId).toBe('tt1')
  })
})

describe('showMetadataFromTmdb', () => {
  const show = showMetadataFromTmdb(tvDetails)

  test('maps ids, rating, creators and networks', () => {
    expect(show).toMatchObject({
      tmdbId: 1399,
      imdbId: 'tt0944947',
      tvdbId: 121361,
      title: 'Game of Thrones',
      firstAirDate: '2011-04-17',
      certification: 'TV-MA',
      creators: ['David Benioff', 'D. B. Weiss'],
      networks: ['HBO'],
      countries: ['United Kingdom', 'United States of America'],
    })
    expect(show.cast[0]?.name).toBe('Emilia Clarke')
  })

  test('keeps only seasons that have a poster', () => {
    expect(show.seasonPosterPaths).toEqual({
      0: '/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg',
      1: '/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
    })
  })

  test('has no certification when the US rating is missing', () => {
    const details = TmdbTvDetailsSchema.parse({
      id: 2,
      name: 'Y',
      content_ratings: { results: [{ iso_3166_1: 'DE', rating: '16' }] },
    })
    expect(showMetadataFromTmdb(details).certification).toBeNull()
  })
})

describe('episodeDetailsFromTmdb', () => {
  test('maps the episode crew and guest stars', () => {
    expect(episodeDetailsFromTmdb(season, 1)).toEqual({
      tmdbId: 63056,
      number: 1,
      title: 'Winter Is Coming',
      airDate: '2011-04-17',
      overview: 'Jon Arryn, the Hand of the King, is dead.',
      directors: ['Tim Van Patten'],
      writers: ['David Benioff', 'D. B. Weiss'],
      guestStars: [{ name: 'Jamie Sives', character: 'Jory Cassel', order: 500, profilePath: null }],
      voteAverage: 7.9,
      voteCount: 380,
      stillPath: '/9hGF3WUkBf7cSjMg0cdMDHJkByd.jpg',
    })
  })

  test('blanks a placeholder title', () => {
    expect(episodeDetailsFromTmdb(season, 3)?.title).toBe('')
  })

  test('returns null for an episode TMDb does not list', () => {
    expect(episodeDetailsFromTmdb(season, 9)).toBeNull()
  })
})

describe('episodeMetadataFromTmdb', () => {
  const show = showMetadataFromTmdb(tvDetails)

  test('covers every episode of a multi-episode file', () => {
    const metadata = episodeMetadataFromTmdb(show, season, 1, 2)
    expect(metadata?.kind).toBe('episode')
    expect(metadata?.season).toBe(1)
    expect(metadata?.episodes.map((episode) => episode.number)).toEqual([1, 2])
  })

  test('covers a single episode when there is no last episode', () => {
    expect(episodeMetadataFromTmdb(show, season, 2, null)?.episodes).toHaveLength(1)
  })

  test('returns null when any episode in the range is missing', () => {
    expect(episodeMetadataFromTmdb(show, season, 3, 5)).toBeNull()
  })
})

describe('yearFromDate', () => {
  test('reads the leading year', () => {
    expect(yearFromDate('1999-03-31')).toBe(1999)
    expect(yearFromDate('2022')).toBe(2022)
  })

  test('returns null for missing or malformed dates', () => {
    expect(yearFromDate(null)).toBeNull()
    expect(yearFromDate('')).toBeNull()
    expect(yearFromDate('03/31/1999')).toBeNull()
  })
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/mediaMetadata.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `src/core/metadata/mediaMetadata.ts`:

```ts
import {
  realEpisodeName,
  type TmdbCastMember,
  type TmdbCrewMember,
  type TmdbMovieDetails,
  type TmdbSeason,
  type TmdbTvDetails,
} from '../tmdbSchemas.ts'

export interface CastMember {
  name: string
  character: string
  order: number
  profilePath: string | null
}

export interface MovieMetadata {
  kind: 'movie'
  tmdbId: number
  imdbId: string | null
  title: string
  originalTitle: string
  releaseDate: string | null
  tagline: string
  overview: string
  runtimeMinutes: number | null
  genres: string[]
  directors: string[]
  writers: string[]
  producers: string[]
  composers: string[]
  cast: CastMember[]
  studios: string[]
  countries: string[]
  certification: string | null
  voteAverage: number | null
  voteCount: number
  keywords: string[]
  collection: string | null
  posterPath: string | null
  backdropPath: string | null
}

export interface ShowMetadata {
  tmdbId: number
  imdbId: string | null
  tvdbId: number | null
  title: string
  originalTitle: string
  firstAirDate: string | null
  overview: string
  tagline: string
  genres: string[]
  networks: string[]
  creators: string[]
  countries: string[]
  certification: string | null
  voteAverage: number | null
  voteCount: number
  keywords: string[]
  cast: CastMember[]
  posterPath: string | null
  backdropPath: string | null
  seasonPosterPaths: Record<number, string>
}

export interface EpisodeDetails {
  tmdbId: number
  number: number
  title: string
  airDate: string | null
  overview: string
  directors: string[]
  writers: string[]
  guestStars: CastMember[]
  voteAverage: number | null
  voteCount: number
  stillPath: string | null
}

export interface EpisodeMetadata {
  kind: 'episode'
  show: ShowMetadata
  season: number
  episodes: EpisodeDetails[]
}

export type MediaMetadata = MovieMetadata | EpisodeMetadata

const CERTIFICATION_COUNTRY = 'US'
const THEATRICAL_RELEASE_TYPE = 3
const WRITING_DEPARTMENT = 'Writing'
const DIRECTOR_JOBS: ReadonlySet<string> = new Set(['Director'])
const PRODUCER_JOBS: ReadonlySet<string> = new Set(['Producer'])
const COMPOSER_JOBS: ReadonlySet<string> = new Set(['Original Music Composer', 'Music'])
const LEADING_YEAR_PATTERN = /^(\d{4})/

export function yearFromDate(date: string | null): number | null {
  const match = date === null ? null : LEADING_YEAR_PATTERN.exec(date)
  return match ? Number(match[1]) : null
}

function uniqueNames(names: string[]): string[] {
  return [...new Set(names.map((name) => name.trim()).filter((name) => name !== ''))]
}

function namesOf(items: Array<{ name: string }>): string[] {
  return uniqueNames(items.map((item) => item.name))
}

function crewWithJob(crew: TmdbCrewMember[], jobs: ReadonlySet<string>): string[] {
  return uniqueNames(crew.filter((member) => jobs.has(member.job)).map((member) => member.name))
}

function crewInDepartment(crew: TmdbCrewMember[], department: string): string[] {
  return uniqueNames(crew.filter((member) => member.department === department).map((member) => member.name))
}

function castMembers(cast: TmdbCastMember[]): CastMember[] {
  return [...cast]
    .sort((a, b) => a.order - b.order)
    .map((member) => ({
      name: member.name,
      character: member.character,
      order: member.order,
      profilePath: member.profile_path,
    }))
}

function usMovieCertification(releaseDates: TmdbMovieDetails['release_dates']): string | null {
  const us = releaseDates.find((entry) => entry.iso_3166_1 === CERTIFICATION_COUNTRY)
  if (!us) return null
  const certified = us.release_dates.filter((release) => release.certification.trim() !== '')
  const preferred = certified.find((release) => release.type === THEATRICAL_RELEASE_TYPE) ?? certified[0]
  return preferred ? preferred.certification.trim() : null
}

export function movieMetadataFromTmdb(details: TmdbMovieDetails): MovieMetadata {
  const crew = details.credits.crew
  return {
    kind: 'movie',
    tmdbId: details.id,
    imdbId: details.imdb_id ?? details.external_ids.imdb_id,
    title: details.title,
    originalTitle: details.original_title,
    releaseDate: details.release_date,
    tagline: details.tagline,
    overview: details.overview,
    runtimeMinutes: details.runtime,
    genres: namesOf(details.genres),
    directors: crewWithJob(crew, DIRECTOR_JOBS),
    writers: crewInDepartment(crew, WRITING_DEPARTMENT),
    producers: crewWithJob(crew, PRODUCER_JOBS),
    composers: crewWithJob(crew, COMPOSER_JOBS),
    cast: castMembers(details.credits.cast),
    studios: namesOf(details.production_companies),
    countries: namesOf(details.production_countries),
    certification: usMovieCertification(details.release_dates),
    voteAverage: details.vote_average,
    voteCount: details.vote_count,
    keywords: namesOf(details.keywords),
    collection: details.belongs_to_collection?.name ?? null,
    posterPath: details.poster_path,
    backdropPath: details.backdrop_path,
  }
}

export function showMetadataFromTmdb(details: TmdbTvDetails): ShowMetadata {
  const seasonPosterPaths: Record<number, string> = {}
  for (const season of details.seasons) {
    if (season.poster_path !== null) seasonPosterPaths[season.season_number] = season.poster_path
  }
  const usRating = details.content_ratings
    .find((entry) => entry.iso_3166_1 === CERTIFICATION_COUNTRY)
    ?.rating.trim()
  return {
    tmdbId: details.id,
    imdbId: details.external_ids.imdb_id,
    tvdbId: details.external_ids.tvdb_id,
    title: details.name,
    originalTitle: details.original_name,
    firstAirDate: details.first_air_date,
    overview: details.overview,
    tagline: details.tagline,
    genres: namesOf(details.genres),
    networks: namesOf(details.networks),
    creators: namesOf(details.created_by),
    countries: namesOf(details.production_countries),
    certification: usRating ? usRating : null,
    voteAverage: details.vote_average,
    voteCount: details.vote_count,
    keywords: namesOf(details.keywords),
    cast: castMembers(details.credits.cast),
    posterPath: details.poster_path,
    backdropPath: details.backdrop_path,
    seasonPosterPaths,
  }
}

export function episodeDetailsFromTmdb(season: TmdbSeason, episodeNumber: number): EpisodeDetails | null {
  const episode = season.episodes.find((entry) => entry.episode_number === episodeNumber)
  if (!episode) return null
  return {
    tmdbId: episode.id,
    number: episode.episode_number,
    title: realEpisodeName(episode.name) ?? '',
    airDate: episode.air_date,
    overview: episode.overview,
    directors: crewWithJob(episode.crew, DIRECTOR_JOBS),
    writers: crewInDepartment(episode.crew, WRITING_DEPARTMENT),
    guestStars: castMembers(episode.guest_stars),
    voteAverage: episode.vote_average,
    voteCount: episode.vote_count,
    stillPath: episode.still_path,
  }
}

export function episodeMetadataFromTmdb(
  show: ShowMetadata,
  season: TmdbSeason,
  firstEpisode: number,
  lastEpisode: number | null,
): EpisodeMetadata | null {
  const episodes: EpisodeDetails[] = []
  const last = Math.max(firstEpisode, lastEpisode ?? firstEpisode)
  for (let episodeNumber = firstEpisode; episodeNumber <= last; episodeNumber += 1) {
    const details = episodeDetailsFromTmdb(season, episodeNumber)
    if (!details) return null
    episodes.push(details)
  }
  return { kind: 'episode', show, season: season.season_number, episodes }
}
```

- [ ] **Step 4: Run** `bun test src/core/metadata/mediaMetadata.test.ts` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/metadata/mediaMetadata.ts src/core/metadata/mediaMetadata.test.ts
git commit -m "feat: add container-agnostic media metadata model"
```

---

### Task 4: TMDb matches carry metadata

**Files:**
- Modify: `src/core/types.ts`, `src/core/enrichment.ts`, `src/core/enrichment.test.ts`, `src/core/planBuilder.ts`, `src/core/planBuilder.test.ts`

**Interfaces:**
- Consumes: `metadataOutputsEnabled`, `movieMetadataFromTmdb`, `showMetadataFromTmdb`, `episodeMetadataFromTmdb`, `MovieMetadata`, `EpisodeMetadata`, `realEpisodeName`, `fakeTmdbClient`, `fakeTmdbCache`.
- Produces (replacing `TitleOverride`, `buildTitleOverrides`, `ComputePlanInput.titleOverrides`):
  ```ts
  // types.ts
  type TmdbMatch =
    | { kind: 'movie'; title: string; year: number; metadata: MovieMetadata | null }
    | { kind: 'tv'; title: string; year: number | null; episodeTitle?: string; metadata: EpisodeMetadata | null }
  // enrichment.ts
  function matchFilesOnTmdb(files: SourceFile[], config: ResolvedConfig, client: TmdbClient, cache: TmdbCache, onProgress?: (progress: EnrichmentProgress) => void): Promise<Map<string, TmdbMatch>>
  // planBuilder.ts
  ComputePlanInput.tmdbMatches?: Map<string, TmdbMatch>
  ```
  Details are fetched only when `metadataOutputsEnabled(config)`. Cache keys: `movieDetails|{id}`, `tvDetails|{id}`, `seasonDetails|{id}|{n}`.

- [ ] **Step 1: Rename in existing tests**
  - `enrichment.test.ts`: `buildTitleOverrides` → `matchFilesOnTmdb` (import, calls, `describe` name), local variable `overrides` → `matches`. Each `toEqual` on a whole match gains `metadata: null`, e.g. `{ kind: 'movie', title: 'The Lion King', year: 1994, metadata: null }` and `{ kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming', metadata: null }`.
  - `planBuilder.test.ts`: `TitleOverride` → `TmdbMatch`, `titleOverrides` → `tmdbMatches`, both map values gain `metadata: null`.

- [ ] **Step 2: Add failing tests** to `enrichment.test.ts` (imports: `loadJsonFixture` from `./metadata/fixtures/fixtures.ts`; `TmdbMovieDetailsSchema`, `TmdbSeasonSchema`, `TmdbTvDetailsSchema` from `./tmdbSchemas.ts`):

```ts
describe('matchFilesOnTmdb metadata', () => {
  const movieDetails = TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json'))
  const tvDetails = TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json'))
  const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))
  const withMetadata = () => baseConfig({ writeNfo: true })
  const matrixFile = sourceFile({ fullPath: 'C:\\Inbox\\The.Matrix.1999.mkv', baseName: 'The.Matrix.1999' })
  const thronesFile = (baseName: string) => sourceFile({ fullPath: `C:\\Inbox\\${baseName}.mkv`, baseName })
  const matrixSearch = async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }]
  const thronesSearch = async () => [{ id: 1399, name: 'Game of Thrones', firstAirYear: 2011 }]

  test('attaches movie metadata when a metadata output is enabled', async () => {
    const requested: number[] = []
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async (movieId) => {
        requested.push(movieId)
        return movieDetails
      },
    })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache())
    const metadata = matches.get('c:\\inbox|the.matrix.1999')?.metadata
    expect(requested).toEqual([603])
    expect(metadata?.kind === 'movie' ? metadata.directors : null).toEqual(['Lana Wachowski', 'Lilly Wachowski'])
  })

  test('does not fetch details when every metadata output is disabled', async () => {
    let detailCalls = 0
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async () => {
        detailCalls += 1
        return movieDetails
      },
    })
    const matches = await matchFilesOnTmdb([matrixFile], baseConfig(), client, fakeCache())
    expect(detailCalls).toBe(0)
    expect(matches.get('c:\\inbox|the.matrix.1999')?.metadata).toBeNull()
  })

  test('keeps the title match with null metadata when details are missing', async () => {
    const client = fakeClient({ searchMovie: matrixSearch, getMovieDetails: async () => null })
    const matches = await matchFilesOnTmdb([matrixFile], withMetadata(), client, fakeCache())
    expect(matches.get('c:\\inbox|the.matrix.1999')).toEqual({
      kind: 'movie',
      title: 'The Matrix',
      year: 1999,
      metadata: null,
    })
  })

  test('reuses cached movie details on a second run', async () => {
    let detailCalls = 0
    const client = fakeClient({
      searchMovie: matrixSearch,
      getMovieDetails: async () => {
        detailCalls += 1
        return movieDetails
      },
    })
    const cache = fakeCache()
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache)
    await matchFilesOnTmdb([matrixFile], withMetadata(), client, cache)
    expect(detailCalls).toBe(1)
  })

  test('attaches episode metadata covering both episodes of a double-episode file', async () => {
    let showCalls = 0
    const client = fakeClient({
      searchTv: thronesSearch,
      getTvDetails: async () => {
        showCalls += 1
        return tvDetails
      },
      getSeason: async () => season,
    })
    const files = [thronesFile('Game.of.Thrones.S01E01E02'), thronesFile('Game.of.Thrones.S01E01')]
    const matches = await matchFilesOnTmdb(files, withMetadata(), client, fakeCache())
    const double = matches.get('c:\\inbox|game.of.thrones.s01e01e02')?.metadata
    const single = matches.get('c:\\inbox|game.of.thrones.s01e01')?.metadata
    expect(showCalls).toBe(1)
    expect(double?.kind === 'episode' ? double.episodes.map((episode) => episode.number) : null).toEqual([1, 2])
    expect(single?.kind === 'episode' ? single.episodes.length : null).toBe(1)
  })

  test('leaves episode metadata null when TMDb lacks the episode', async () => {
    const client = fakeClient({
      searchTv: thronesSearch,
      getTvDetails: async () => tvDetails,
      getSeason: async () => season,
    })
    const matches = await matchFilesOnTmdb([thronesFile('Game.of.Thrones.S01E09')], withMetadata(), client, fakeCache())
    const match = matches.get('c:\\inbox|game.of.thrones.s01e09')
    expect(match?.title).toBe('Game of Thrones')
    expect(match?.metadata).toBeNull()
  })
})
```

- [ ] **Step 3: Run** `bun test src/core/enrichment.test.ts` — Expected: FAIL (`matchFilesOnTmdb` not exported).

- [ ] **Step 4: `src/core/types.ts`** — add `import type { EpisodeMetadata, MovieMetadata } from './metadata/mediaMetadata.ts'` and replace `TitleOverride` with:

```ts
export type TmdbMatch =
  | { kind: 'movie'; title: string; year: number; metadata: MovieMetadata | null }
  | { kind: 'tv'; title: string; year: number | null; episodeTitle?: string; metadata: EpisodeMetadata | null }
```

- [ ] **Step 5: `src/core/enrichment.ts`**
  - `TvSeed` gains `episodeEnd: number | null` (set from `tv.episodeEnd` in `computeSeed`); `EpisodeNeed` gains `episodeEnd: number | null`; the episode map key becomes `` `S${seed.season}E${seed.episode}-${seed.episodeEnd ?? ''}` `` and new needs copy `episodeEnd`.
  - Rename export to `matchFilesOnTmdb`, return `Promise<Map<string, TmdbMatch>>`, rename `overrides` → `matches`.
  - After `withCircuitBreaker` add:
    ```ts
      const wantMetadata = metadataOutputsEnabled(config)

      async function cachedLookup<T>(key: string, fetchFn: () => Promise<T>): Promise<T | undefined> {
        const cached = cache.get(key) as T | undefined
        if (cached !== undefined) return cached
        const fetched = await withCircuitBreaker(fetchFn)
        if (fetched !== undefined) cache.set(key, fetched)
        return fetched
      }
    ```
  - Movie worker body becomes:
    ```ts
        const results =
          (await cachedLookup(`movie|${group.title.toLowerCase()}|${group.year ?? ''}`, () =>
            client.searchMovie(group.title, group.year),
          )) ?? []
        const match = pickMovieMatch(results, group.year)
        if (match && match.releaseYear !== null) {
          const details = wantMetadata
            ? await cachedLookup(`movieDetails|${match.id}`, () => client.getMovieDetails(match.id))
            : undefined
          const metadata = details ? movieMetadataFromTmdb(details) : null
          for (const fileKey of group.fileKeys) {
            matches.set(fileKey, { kind: 'movie', title: match.title, year: match.releaseYear, metadata })
          }
        }

        done += group.fileKeys.length
        onProgress?.({ done, total })
    ```
  - TV worker body becomes (replaces the Task 2 season loop):
    ```ts
        const results = (await cachedLookup(`tv|${show.title.toLowerCase()}`, () => client.searchTv(show.title))) ?? []
        const match = pickTvMatch(results, show.year)
        if (!match) {
          done += show.fileKeys.length
          onProgress?.({ done, total })
          return
        }

        const showDetails = wantMetadata
          ? await cachedLookup(`tvDetails|${match.id}`, () => client.getTvDetails(match.id))
          : undefined
        const showMetadata = showDetails ? showMetadataFromTmdb(showDetails) : null

        const seasons = new Map<number, TmdbSeason | null>()
        for (const need of show.episodes.values()) {
          if (seasons.has(need.season)) continue
          const season = await cachedLookup(`seasonDetails|${match.id}|${need.season}`, () =>
            client.getSeason(match.id, need.season),
          )
          seasons.set(need.season, season ?? null)
        }

        for (const need of show.episodes.values()) {
          const season = seasons.get(need.season) ?? null
          const episodeName = season?.episodes.find((episode) => episode.episode_number === need.episode)?.name
          const episodeTitle = episodeName === undefined ? undefined : realEpisodeName(episodeName)
          const metadata =
            showMetadata && season ? episodeMetadataFromTmdb(showMetadata, season, need.episode, need.episodeEnd) : null
          for (const fileKey of need.fileKeys) {
            matches.set(fileKey, { kind: 'tv', title: match.name, year: match.firstAirYear, episodeTitle, metadata })
          }
        }

        done += show.fileKeys.length
        onProgress?.({ done, total })
    ```
  - Imports: `metadataOutputsEnabled` (with `ResolvedConfig`) from `./config.ts`; `episodeMetadataFromTmdb`, `movieMetadataFromTmdb`, `showMetadataFromTmdb` from `./metadata/mediaMetadata.ts`; `TmdbMatch` instead of `TitleOverride` from `./types.ts`.

- [ ] **Step 6: `src/core/planBuilder.ts`**
  - `ComputePlanInput.titleOverrides` → `tmdbMatches?: Map<string, TmdbMatch>`; in `computePlan` rename `override` → `match`; parser overrides stay metadata-free:
    ```ts
        const match = tmdbMatches?.get(`${file.directoryName}|${file.baseName}`.toLowerCase())
        // …
          const tvOverride =
            match?.kind === 'tv' ? { title: match.title, year: match.year, episodeTitle: match.episodeTitle } : undefined
        // …
          const movieOverride = match?.kind === 'movie' ? { title: match.title, year: match.year } : undefined
    ```
  - `buildPlan`: call `matchFilesOnTmdb`, variable `tmdbMatches`.

- [ ] **Step 7: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/core/types.ts src/core/enrichment.ts src/core/enrichment.test.ts src/core/planBuilder.ts src/core/planBuilder.test.ts
git commit -m "feat: attach TMDb metadata to title matches"
```

---

### Task 5: Explorer Details fields

**Files:**
- Create: `src/core/metadata/explorerFields.ts`, `src/core/metadata/explorerFields.test.ts`, `src/core/testing/metadataFakes.ts`

**Interfaces:**
- Consumes: `MediaMetadata`, `yearFromDate`, builders + schemas + `loadJsonFixture`.
- Produces:
  ```ts
  type RatingStars = 1 | 2 | 3 | 4 | 5
  interface ExplorerFields { title: string; subtitle: string | null; comment: string | null; year: number | null; releaseDate: string | null; genre: string | null; directors: string[]; writers: string[]; producers: string[]; publisher: string | null; artists: string[]; composers: string[]; parentalRating: string | null; ratingStars: RatingStars | null; keywords: string[]; authorUrl: string; promotionUrl: string | null; season: number | null; episode: number | null }
  function ratingStarsFromVotes(voteAverage: number | null, voteCount: number): RatingStars | null
  function buildExplorerFields(metadata: MediaMetadata): ExplorerFields
  // testing/metadataFakes.ts
  function matrixMetadata(): MovieMetadata
  function thronesShowMetadata(): ShowMetadata
  function thronesEpisodeMetadata(firstEpisode?: number, lastEpisode?: number | null): EpisodeMetadata   // defaults 1, null
  ```

- [ ] **Step 1: Create `src/core/testing/metadataFakes.ts`** (Task 11 extends this file):

```ts
import { loadJsonFixture } from '../metadata/fixtures/fixtures.ts'
import {
  episodeMetadataFromTmdb,
  movieMetadataFromTmdb,
  showMetadataFromTmdb,
  type EpisodeMetadata,
  type MovieMetadata,
  type ShowMetadata,
} from '../metadata/mediaMetadata.ts'
import { TmdbMovieDetailsSchema, TmdbSeasonSchema, TmdbTvDetailsSchema } from '../tmdbSchemas.ts'

export function matrixMetadata(): MovieMetadata {
  return movieMetadataFromTmdb(TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')))
}

export function thronesShowMetadata(): ShowMetadata {
  return showMetadataFromTmdb(TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')))
}

export function thronesEpisodeMetadata(firstEpisode = 1, lastEpisode: number | null = null): EpisodeMetadata {
  const season = TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json'))
  const metadata = episodeMetadataFromTmdb(thronesShowMetadata(), season, firstEpisode, lastEpisode)
  if (!metadata) throw new Error(`fixture season has no episodes ${firstEpisode}-${lastEpisode}`)
  return metadata
}
```

- [ ] **Step 2: Write the failing test** — `src/core/metadata/explorerFields.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields, ratingStarsFromVotes } from './explorerFields.ts'

describe('ratingStarsFromVotes', () => {
  test('halves the ten-point score and rounds', () => {
    expect(ratingStarsFromVotes(8.2, 100)).toBe(4)
    expect(ratingStarsFromVotes(7.3, 100)).toBe(4)
    expect(ratingStarsFromVotes(6.9, 100)).toBe(3)
  })

  test('clamps to one and five stars', () => {
    expect(ratingStarsFromVotes(0, 10)).toBe(1)
    expect(ratingStarsFromVotes(-3, 10)).toBe(1)
    expect(ratingStarsFromVotes(10, 10)).toBe(5)
    expect(ratingStarsFromVotes(12, 10)).toBe(5)
  })

  test('has no rating without votes or a finite score', () => {
    expect(ratingStarsFromVotes(8, 0)).toBeNull()
    expect(ratingStarsFromVotes(8, -1)).toBeNull()
    expect(ratingStarsFromVotes(null, 10)).toBeNull()
    expect(ratingStarsFromVotes(Number.NaN, 10)).toBeNull()
    expect(ratingStarsFromVotes(Number.POSITIVE_INFINITY, 10)).toBeNull()
  })
})

describe('buildExplorerFields for a movie', () => {
  const fields = buildExplorerFields(matrixMetadata())

  test('maps the Details fields', () => {
    expect(fields).toEqual({
      title: 'The Matrix',
      subtitle: 'Welcome to the Real World.',
      comment: expect.stringContaining('computer hacker'),
      year: 1999,
      releaseDate: '1999-03-31',
      genre: 'Action / Science Fiction',
      directors: ['Lana Wachowski', 'Lilly Wachowski'],
      writers: ['Lana Wachowski', 'Lilly Wachowski'],
      producers: ['Joel Silver'],
      publisher: 'Warner Bros. Pictures, Village Roadshow Pictures',
      artists: ['Keanu Reeves', 'Laurence Fishburne', 'Carrie-Anne Moss'],
      composers: ['Don Davis'],
      parentalRating: 'R',
      ratingStars: 4,
      keywords: ['saving the world', 'artificial intelligence (a.i.)', 'dystopia', 'tmdb:603', 'imdb:tt0133093'],
      authorUrl: 'https://www.themoviedb.org/movie/603',
      promotionUrl: 'https://www.imdb.com/title/tt0133093/',
      season: null,
      episode: null,
    })
  })

  test('uses null instead of empty text', () => {
    const bare = buildExplorerFields({ ...matrixMetadata(), tagline: '', overview: '', genres: [], studios: [], imdbId: null })
    expect(bare.subtitle).toBeNull()
    expect(bare.comment).toBeNull()
    expect(bare.genre).toBeNull()
    expect(bare.publisher).toBeNull()
    expect(bare.promotionUrl).toBeNull()
    expect(bare.keywords).not.toContain('imdb:null')
  })

  test('keeps at most ten artists', () => {
    const cast = Array.from({ length: 12 }, (_, order) => ({ name: `Actor ${order}`, character: '', order, profilePath: null }))
    expect(buildExplorerFields({ ...matrixMetadata(), cast }).artists).toHaveLength(10)
  })
})

describe('buildExplorerFields for an episode', () => {
  test('uses the episode title and puts the show name into the subtitle', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(1))
    expect(fields).toMatchObject({
      title: 'Winter Is Coming',
      subtitle: 'Game of Thrones',
      comment: 'Jon Arryn, the Hand of the King, is dead.',
      year: 2011,
      releaseDate: '2011-04-17',
      genre: 'Sci-Fi & Fantasy / Drama',
      directors: ['Tim Van Patten'],
      writers: ['David Benioff', 'D. B. Weiss'],
      producers: ['David Benioff', 'D. B. Weiss'],
      publisher: 'HBO',
      artists: ['Emilia Clarke', 'Kit Harington'],
      composers: [],
      parentalRating: 'TV-MA',
      ratingStars: 4,
      authorUrl: 'https://www.themoviedb.org/tv/1399/season/1/episode/1',
      promotionUrl: 'https://www.imdb.com/title/tt0944947/',
      season: 1,
      episode: 1,
    })
    expect(fields.keywords).toEqual(['based on novel or book', 'kingdom', 'tmdb:1399', 'imdb:tt0944947'])
  })

  test('joins titles and overviews of a multi-episode file and merges crew', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(1, 2))
    expect(fields.title).toBe('Winter Is Coming / The Kingsroad')
    expect(fields.comment).toBe('Jon Arryn, the Hand of the King, is dead.')
    expect(fields.directors).toEqual(['Tim Van Patten'])
    expect(fields.episode).toBe(1)
  })

  test('falls back to show and episode number when TMDb has no episode title', () => {
    const fields = buildExplorerFields(thronesEpisodeMetadata(3))
    expect(fields.title).toBe('Game of Thrones S01E03')
    expect(fields.comment).toBeNull()
    expect(fields.releaseDate).toBeNull()
    expect(fields.ratingStars).toBeNull()
  })
})
```

- [ ] **Step 3: Run** `bun test src/core/metadata/explorerFields.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 4: Implement** `src/core/metadata/explorerFields.ts`:

```ts
import { yearFromDate, type EpisodeMetadata, type MediaMetadata, type MovieMetadata } from './mediaMetadata.ts'

export type RatingStars = 1 | 2 | 3 | 4 | 5

export interface ExplorerFields {
  title: string
  subtitle: string | null
  comment: string | null
  year: number | null
  releaseDate: string | null
  genre: string | null
  directors: string[]
  writers: string[]
  producers: string[]
  publisher: string | null
  artists: string[]
  composers: string[]
  parentalRating: string | null
  ratingStars: RatingStars | null
  keywords: string[]
  authorUrl: string
  promotionUrl: string | null
  season: number | null
  episode: number | null
}

const MAX_ARTISTS = 10
const GENRE_SEPARATOR = ' / '
const PUBLISHER_SEPARATOR = ', '
const TITLE_SEPARATOR = ' / '
const OVERVIEW_SEPARATOR = '\n\n'
const TMDB_WEB_URL = 'https://www.themoviedb.org'
const IMDB_TITLE_URL = 'https://www.imdb.com/title'

export function ratingStarsFromVotes(voteAverage: number | null, voteCount: number): RatingStars | null {
  if (voteAverage === null || !Number.isFinite(voteAverage) || voteCount <= 0) return null
  return Math.min(5, Math.max(1, Math.round(voteAverage / 2))) as RatingStars
}

function textOrNull(text: string): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : trimmed
}

function joinOrNull(values: string[], separator: string): string | null {
  return values.length === 0 ? null : values.join(separator)
}

function idKeywords(tmdbId: number, imdbId: string | null): string[] {
  return imdbId === null ? [`tmdb:${tmdbId}`] : [`tmdb:${tmdbId}`, `imdb:${imdbId}`]
}

function imdbUrl(imdbId: string | null): string | null {
  return imdbId === null ? null : `${IMDB_TITLE_URL}/${imdbId}/`
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

function uniqueValues(values: string[]): string[] {
  return [...new Set(values)]
}

function movieFields(movie: MovieMetadata): ExplorerFields {
  return {
    title: movie.title,
    subtitle: textOrNull(movie.tagline),
    comment: textOrNull(movie.overview),
    year: yearFromDate(movie.releaseDate),
    releaseDate: movie.releaseDate,
    genre: joinOrNull(movie.genres, GENRE_SEPARATOR),
    directors: movie.directors,
    writers: movie.writers,
    producers: movie.producers,
    publisher: joinOrNull(movie.studios, PUBLISHER_SEPARATOR),
    artists: movie.cast.slice(0, MAX_ARTISTS).map((member) => member.name),
    composers: movie.composers,
    parentalRating: movie.certification,
    ratingStars: ratingStarsFromVotes(movie.voteAverage, movie.voteCount),
    keywords: [...movie.keywords, ...idKeywords(movie.tmdbId, movie.imdbId)],
    authorUrl: `${TMDB_WEB_URL}/movie/${movie.tmdbId}`,
    promotionUrl: imdbUrl(movie.imdbId),
    season: null,
    episode: null,
  }
}

function episodeFields(metadata: EpisodeMetadata): ExplorerFields {
  const { show, season, episodes } = metadata
  const first = episodes[0]
  if (!first) throw new Error('EpisodeMetadata bez epizód')
  const titles = episodes.map((episode) => episode.title).filter((title) => title !== '')
  const overviews = episodes.map((episode) => episode.overview.trim()).filter((overview) => overview !== '')
  return {
    title: titles.length > 0 ? titles.join(TITLE_SEPARATOR) : `${show.title} S${pad2(season)}E${pad2(first.number)}`,
    subtitle: show.title,
    comment: joinOrNull(overviews, OVERVIEW_SEPARATOR),
    year: yearFromDate(show.firstAirDate),
    releaseDate: first.airDate,
    genre: joinOrNull(show.genres, GENRE_SEPARATOR),
    directors: uniqueValues(episodes.flatMap((episode) => episode.directors)),
    writers: uniqueValues(episodes.flatMap((episode) => episode.writers)),
    producers: show.creators,
    publisher: joinOrNull(show.networks, PUBLISHER_SEPARATOR),
    artists: show.cast.slice(0, MAX_ARTISTS).map((member) => member.name),
    composers: [],
    parentalRating: show.certification,
    ratingStars: ratingStarsFromVotes(first.voteAverage, first.voteCount),
    keywords: [...show.keywords, ...idKeywords(show.tmdbId, show.imdbId)],
    authorUrl: `${TMDB_WEB_URL}/tv/${show.tmdbId}/season/${season}/episode/${first.number}`,
    promotionUrl: imdbUrl(show.imdbId),
    season,
    episode: first.number,
  }
}

export function buildExplorerFields(metadata: MediaMetadata): ExplorerFields {
  return metadata.kind === 'movie' ? movieFields(metadata) : episodeFields(metadata)
}
```

`episodeMetadataFromTmdb` never returns an empty `episodes` array, so the throw documents an impossible state rather than handling a real case.

- [ ] **Step 5: Run** `bun test src/core/metadata/explorerFields.test.ts` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/metadata/explorerFields.ts src/core/metadata/explorerFields.test.ts src/core/testing/metadataFakes.ts
git commit -m "feat: map media metadata to Explorer Details fields"
```

---

### Task 6: Matroska tags XML

**Files:**
- Create: `src/core/metadata/xml.ts`, `src/core/metadata/xml.test.ts`, `src/core/metadata/matroskaTags.ts`, `src/core/metadata/matroskaTags.test.ts`

**Interfaces:**
- Consumes: `ExplorerFields`, `buildExplorerFields`, `MediaMetadata`, `CastMember`, `matrixMetadata`, `thronesEpisodeMetadata`.
- Produces:
  ```ts
  // xml.ts
  const XML_DECLARATION: string   // '<?xml version="1.0" encoding="UTF-8"?>'
  type XmlAttributes = Record<string, string | number>
  interface XmlElement { name: string; attributes?: XmlAttributes; text?: string; children?: XmlElement[] }
  function escapeXml(text: string): string
  function renderXmlElement(element: XmlElement, indent?: number): string
  // matroskaTags.ts
  function buildMatroskaTagsXml(metadata: MediaMetadata, fields: ExplorerFields): string
  ```

- [ ] **Step 1: Write the failing XML test** — `src/core/metadata/xml.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { escapeXml, renderXmlElement } from './xml.ts'

describe('escapeXml', () => {
  test('escapes the five XML special characters', () => {
    expect(escapeXml(`Tom & "Jerry" <'s>`)).toBe('Tom &amp; &quot;Jerry&quot; &lt;&apos;s&gt;')
  })

  test('drops control characters XML 1.0 cannot carry but keeps tabs and newlines', () => {
    expect(escapeXml('a\u0000b\u001Fc\td\ne')).toBe('abc\td\ne')
  })

  test('keeps non-ASCII text', () => {
    expect(escapeXml('Čučoriedka')).toBe('Čučoriedka')
  })
})

describe('renderXmlElement', () => {
  test('renders a text element with escaped attributes', () => {
    expect(renderXmlElement({ name: 'uniqueid', attributes: { type: 'a"b', order: 1 }, text: 'x&y' })).toBe(
      '<uniqueid type="a&quot;b" order="1">x&amp;y</uniqueid>',
    )
  })

  test('renders nested children with two-space indentation', () => {
    const xml = renderXmlElement({ name: 'a', children: [{ name: 'b', text: '1' }, { name: 'c', children: [{ name: 'd', text: '2' }] }] })
    expect(xml).toBe('<a>\n  <b>1</b>\n  <c>\n    <d>2</d>\n  </c>\n</a>')
  })

  test('renders an element without text or children as an empty pair', () => {
    expect(renderXmlElement({ name: 'empty' })).toBe('<empty></empty>')
  })
})
```

- [ ] **Step 2: Implement** `src/core/metadata/xml.ts`:

```ts
export const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>'

export type XmlAttributes = Record<string, string | number>

export interface XmlElement {
  name: string
  attributes?: XmlAttributes
  text?: string
  children?: XmlElement[]
}

const INVALID_XML_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g
const INDENT = '  '

export function escapeXml(text: string): string {
  return text
    .replace(INVALID_XML_CHARACTERS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function renderXmlElement(element: XmlElement, indent = 0): string {
  const padding = INDENT.repeat(indent)
  const attributes = Object.entries(element.attributes ?? {})
    .map(([key, value]) => ` ${key}="${escapeXml(String(value))}"`)
    .join('')
  const open = `<${element.name}${attributes}>`
  const close = `</${element.name}>`
  const children = element.children ?? []
  const text = escapeXml(element.text ?? '')
  if (children.length === 0) return `${padding}${open}${text}${close}`
  const inner = children.map((child) => renderXmlElement(child, indent + 1)).join('\n')
  return `${padding}${open}${text}\n${inner}\n${padding}${close}`
}
```

- [ ] **Step 3: Write the failing Matroska test** — `src/core/metadata/matroskaTags.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields } from './explorerFields.ts'
import type { MediaMetadata } from './mediaMetadata.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'

function xmlFor(metadata: MediaMetadata): string {
  return buildMatroskaTagsXml(metadata, buildExplorerFields(metadata))
}

function tagGroups(xml: string): Array<{ level: string; body: string }> {
  return xml
    .split('<Tag>')
    .slice(1)
    .map((body) => ({ level: /<TargetTypeValue>(\d+)<\/TargetTypeValue>/.exec(body)?.[1] ?? '', body }))
}

function simple(name: string, value: string): string {
  return `<Name>${name}</Name>\n      <String>${value}</String>`
}

describe('buildMatroskaTagsXml for a movie', () => {
  const xml = xmlFor(matrixMetadata())

  test('starts with the XML declaration and one level-50 tag', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Tags>')).toBe(true)
    expect(tagGroups(xml).map((group) => group.level)).toEqual(['50'])
  })

  test('writes each Explorer field once, joining multiple values with "; "', () => {
    expect(xml).toContain(simple('TITLE', 'The Matrix'))
    expect(xml).toContain(simple('SUBTITLE', 'Welcome to the Real World.'))
    expect(xml).toContain(simple('DATE_RELEASED', '1999-03-31'))
    expect(xml).toContain(simple('GENRE', 'Action / Science Fiction'))
    expect(xml).toContain(simple('DIRECTOR', 'Lana Wachowski; Lilly Wachowski'))
    expect(xml).toContain(simple('WRITTEN_BY', 'Lana Wachowski; Lilly Wachowski'))
    expect(xml).toContain(simple('ARTIST', 'Keanu Reeves; Laurence Fishburne; Carrie-Anne Moss'))
    expect(xml).toContain(simple('LAW_RATING', 'R'))
    expect(xml).toContain(simple('RATING', '4'))
    expect(xml).toContain(simple('URL', 'https://www.themoviedb.org/movie/603'))
    expect(xml.match(/<Name>DIRECTOR<\/Name>/g)).toHaveLength(1)
  })

  test('adds actors with nested characters and external ids', () => {
    expect(xml).toContain(
      '<Name>ACTOR</Name>\n      <String>Keanu Reeves</String>\n      <Simple>\n        <Name>CHARACTER</Name>\n        <String>Thomas A. Anderson / Neo</String>\n      </Simple>',
    )
    expect(xml).toContain(simple('IMDB', 'tt0133093'))
    expect(xml).toContain(simple('TMDB', 'movie/603'))
    expect(xml).toContain(simple('PRODUCTION_STUDIO', 'Warner Bros. Pictures'))
    expect(xml).toContain(simple('SUMMARY', matrixMetadata().overview))
  })

  test('omits empty values and an original title equal to the title', () => {
    const bare = xmlFor({ ...matrixMetadata(), tagline: '', imdbId: null, cast: [] })
    expect(bare).not.toContain('<Name>SUBTITLE</Name>')
    expect(bare).not.toContain('<Name>IMDB</Name>')
    expect(bare).not.toContain('<Name>ACTOR</Name>')
    expect(bare).not.toContain('<Name>ORIGINAL_TITLE</Name>')
    expect(bare).not.toContain('<String></String>')
  })

  test('writes a differing original title and escapes special characters', () => {
    const escaped = xmlFor({ ...matrixMetadata(), title: 'Tom & Jerry', originalTitle: 'Tom <und> Jerry' })
    expect(escaped).toContain(simple('TITLE', 'Tom &amp; Jerry'))
    expect(escaped).toContain(simple('ORIGINAL_TITLE', 'Tom &lt;und&gt; Jerry'))
  })
})

describe('buildMatroskaTagsXml for an episode', () => {
  const groups = tagGroups(xmlFor(thronesEpisodeMetadata(1)))

  test('writes show, season and episode levels in that order', () => {
    expect(groups.map((group) => group.level)).toEqual(['70', '60', '50'])
  })

  test('puts show data on level 70', () => {
    const show = groups[0]!.body
    expect(show).toContain(simple('TITLE', 'Game of Thrones'))
    expect(show).toContain(simple('DATE_RELEASED', '2011'))
    expect(show).toContain(simple('TMDB', 'tv/1399'))
    expect(show).toContain(simple('TVDB2', 'series/121361'))
    expect(show).toContain(simple('IMDB', 'tt0944947'))
    expect(show).toContain('<String>Emilia Clarke</String>')
  })

  test('puts the season number on level 60', () => {
    expect(groups[1]!.body).toContain(simple('PART_NUMBER', '1'))
  })

  test('puts the Explorer fields and guest stars on level 50', () => {
    const episode = groups[2]!.body
    expect(episode).toContain(simple('TITLE', 'Winter Is Coming'))
    expect(episode).toContain(simple('SUBTITLE', 'Game of Thrones'))
    expect(episode).toContain(simple('PART_NUMBER', '1'))
    expect(episode).toContain(simple('DATE_RELEASED', '2011-04-17'))
    expect(episode).toContain('<String>Jamie Sives</String>')
  })

  test('falls back to the show year on level 50 when the air date is unknown', () => {
    const episode = tagGroups(xmlFor(thronesEpisodeMetadata(3)))[2]!.body
    expect(episode).toContain(simple('DATE_RELEASED', '2011'))
  })
})
```

- [ ] **Step 4: Run** `bun test src/core/metadata/xml.test.ts src/core/metadata/matroskaTags.test.ts` — Expected: xml PASS, matroskaTags FAIL (module missing).

- [ ] **Step 5: Implement** `src/core/metadata/matroskaTags.ts`:

```ts
import type { ExplorerFields } from './explorerFields.ts'
import type { CastMember, MediaMetadata } from './mediaMetadata.ts'
import { renderXmlElement, XML_DECLARATION, type XmlElement } from './xml.ts'

type MatroskaTargetLevel = 70 | 60 | 50

interface SimpleTag {
  name: string
  value: string
  nested: SimpleTag[]
}

interface TagGroup {
  level: MatroskaTargetLevel
  tags: SimpleTag[]
}

// Icaros shows only the last of repeated tags, so Explorer-visible lists go into one value.
const EXPLORER_LIST_SEPARATOR = '; '

function tag(name: string, value: string | number | null): SimpleTag[] {
  if (value === null) return []
  const text = String(value).trim()
  return text === '' ? [] : [{ name, value: text, nested: [] }]
}

function listTag(name: string, values: string[]): SimpleTag[] {
  return tag(name, values.join(EXPLORER_LIST_SEPARATOR))
}

function eachTag(name: string, values: string[]): SimpleTag[] {
  return values.flatMap((value) => tag(name, value))
}

function originalTitleTag(title: string, originalTitle: string): SimpleTag[] {
  return originalTitle === title ? [] : tag('ORIGINAL_TITLE', originalTitle)
}

function actorTags(cast: CastMember[]): SimpleTag[] {
  return cast.flatMap((member) =>
    tag('ACTOR', member.name).map((actor) => ({ ...actor, nested: tag('CHARACTER', member.character) })),
  )
}

function explorerTags(fields: ExplorerFields): SimpleTag[] {
  return [
    ...tag('TITLE', fields.title),
    ...tag('SUBTITLE', fields.subtitle),
    ...tag('COMMENT', fields.comment),
    ...tag('DATE_RELEASED', fields.releaseDate ?? fields.year),
    ...tag('GENRE', fields.genre),
    ...listTag('DIRECTOR', fields.directors),
    ...listTag('WRITTEN_BY', fields.writers),
    ...listTag('PRODUCER', fields.producers),
    ...tag('PUBLISHER', fields.publisher),
    ...listTag('ARTIST', fields.artists),
    ...listTag('COMPOSER', fields.composers),
    ...tag('LAW_RATING', fields.parentalRating),
    ...tag('RATING', fields.ratingStars),
    ...listTag('KEYWORDS', fields.keywords),
    ...tag('URL', fields.authorUrl),
  ]
}

function tagGroups(metadata: MediaMetadata, fields: ExplorerFields): TagGroup[] {
  if (metadata.kind === 'movie') {
    return [
      {
        level: 50,
        tags: [
          ...explorerTags(fields),
          ...originalTitleTag(metadata.title, metadata.originalTitle),
          ...tag('SUMMARY', metadata.overview),
          ...actorTags(metadata.cast),
          ...eachTag('PRODUCTION_STUDIO', metadata.studios),
          ...eachTag('COUNTRY', metadata.countries),
          ...tag('IMDB', metadata.imdbId),
          ...tag('TMDB', `movie/${metadata.tmdbId}`),
        ],
      },
    ]
  }

  const { show } = metadata
  return [
    {
      level: 70,
      tags: [
        ...tag('TITLE', show.title),
        ...originalTitleTag(show.title, show.originalTitle),
        ...tag('DATE_RELEASED', fields.year),
        ...tag('GENRE', fields.genre),
        ...tag('SUMMARY', show.overview),
        ...actorTags(show.cast),
        ...tag('IMDB', show.imdbId),
        ...tag('TMDB', `tv/${show.tmdbId}`),
        ...tag('TVDB2', show.tvdbId === null ? null : `series/${show.tvdbId}`),
        ...tag('LAW_RATING', fields.parentalRating),
        ...tag('PUBLISHER', fields.publisher),
      ],
    },
    { level: 60, tags: tag('PART_NUMBER', metadata.season) },
    {
      level: 50,
      tags: [
        ...explorerTags(fields),
        ...tag('PART_NUMBER', fields.episode),
        ...tag('SUMMARY', fields.comment),
        ...actorTags(metadata.episodes.flatMap((episode) => episode.guestStars)),
      ],
    },
  ]
}

function simpleElement(simple: SimpleTag): XmlElement {
  return {
    name: 'Simple',
    children: [
      { name: 'Name', text: simple.name },
      { name: 'String', text: simple.value },
      ...simple.nested.map(simpleElement),
    ],
  }
}

export function buildMatroskaTagsXml(metadata: MediaMetadata, fields: ExplorerFields): string {
  const tags: XmlElement = {
    name: 'Tags',
    children: tagGroups(metadata, fields).map((group) => ({
      name: 'Tag',
      children: [
        { name: 'Targets', children: [{ name: 'TargetTypeValue', text: String(group.level) }] },
        ...group.tags.map(simpleElement),
      ],
    })),
  }
  return `${XML_DECLARATION}\n${renderXmlElement(tags)}\n`
}
```

- [ ] **Step 6: Run** `bun test src/core/metadata` and `bun run typecheck` — Expected: PASS. If an indentation-sensitive `toContain` fails, fix the test's expected whitespace to match `renderXmlElement` (Tags=0, Tag=1, Simple=2, Name/String=3 → 6 spaces), not the renderer.

- [ ] **Step 7: Commit**

```bash
git add src/core/metadata/xml.ts src/core/metadata/xml.test.ts src/core/metadata/matroskaTags.ts src/core/metadata/matroskaTags.test.ts
git commit -m "feat: build Matroska tags XML from media metadata"
```

---

### Task 7: Kodi NFO documents

**Files:**
- Create: `src/core/metadata/tmdbImages.ts`, `src/core/metadata/kodiNfo.ts`, `src/core/metadata/kodiNfo.test.ts`

**Interfaces:**
- Consumes: `renderXmlElement`, `XmlElement`, `XmlAttributes`, metadata types, `yearFromDate`, fixture metadata fakes.
- Produces:
  ```ts
  // tmdbImages.ts
  type TmdbImageSize = 'original' | 'w500'
  function tmdbImageUrl(path: string, size: TmdbImageSize): string
  // kodiNfo.ts
  const PLEXORG_NFO_MARKER = '<!-- plexorg -->'
  const TVSHOW_NFO_FILE = 'tvshow.nfo'
  function isPlexorgNfoContent(content: string): boolean
  function isPlexorgNfoFile(path: string): boolean     // false when missing
  function buildMovieNfo(movie: MovieMetadata): string
  function buildEpisodeNfo(episode: EpisodeMetadata): string
  function buildTvShowNfo(show: ShowMetadata): string
  ```

- [ ] **Step 1: Write the failing test** — `src/core/metadata/kodiNfo.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matrixMetadata, thronesEpisodeMetadata, thronesShowMetadata } from '../testing/metadataFakes.ts'
import {
  buildEpisodeNfo,
  buildMovieNfo,
  buildTvShowNfo,
  isPlexorgNfoContent,
  isPlexorgNfoFile,
  PLEXORG_NFO_MARKER,
} from './kodiNfo.ts'

describe('buildMovieNfo', () => {
  const nfo = buildMovieNfo(matrixMetadata())

  test('starts with the declaration and the plexorg marker', () => {
    const [declaration, marker, root] = nfo.split('\n')
    expect(declaration).toBe('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
    expect(marker).toBe(PLEXORG_NFO_MARKER)
    expect(root).toBe('<movie>')
    expect(nfo.endsWith('</movie>\n')).toBe(true)
  })

  test('contains the Kodi movie fields', () => {
    for (const line of [
      '<title>The Matrix</title>',
      '<year>1999</year>',
      '<premiered>1999-03-31</premiered>',
      '<tagline>Welcome to the Real World.</tagline>',
      '<runtime>136</runtime>',
      '<mpaa>R</mpaa>',
      '<genre>Science Fiction</genre>',
      '<studio>Village Roadshow Pictures</studio>',
      '<country>United States of America</country>',
      '<director>Lilly Wachowski</director>',
      '<credits>Lana Wachowski</credits>',
      '<tag>dystopia</tag>',
      '<uniqueid type="tmdb" default="true">603</uniqueid>',
      '<uniqueid type="imdb">tt0133093</uniqueid>',
      '<thumb aspect="poster">https://image.tmdb.org/t/p/original/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg</thumb>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('nests collection, rating, fanart and actors', () => {
    expect(nfo).toContain('<set>\n    <name>The Matrix Collection</name>\n  </set>')
    expect(nfo).toContain('<rating name="themoviedb" max="10" default="true">\n      <value>8.2</value>\n      <votes>26143</votes>')
    expect(nfo).toContain('<fanart>\n    <thumb>https://image.tmdb.org/t/p/original/ncEsesgOJDNrTUED89hYbA117wo.jpg</thumb>\n  </fanart>')
    expect(nfo).toContain(
      '<actor>\n    <name>Keanu Reeves</name>\n    <role>Thomas A. Anderson / Neo</role>\n    <order>0</order>\n    <thumb>https://image.tmdb.org/t/p/original/4D0PpNI0kmP58hgrwGC3wCjxhnm.jpg</thumb>\n  </actor>',
    )
  })

  test('omits empty values, ratings without votes and a missing collection', () => {
    const bare = buildMovieNfo({ ...matrixMetadata(), tagline: '', voteCount: 0, collection: null, imdbId: null, cast: [] })
    expect(bare).not.toContain('<tagline>')
    expect(bare).not.toContain('<ratings>')
    expect(bare).not.toContain('<set>')
    expect(bare).not.toContain('type="imdb"')
    expect(bare).not.toContain('<actor>')
  })

  test('escapes text', () => {
    expect(buildMovieNfo({ ...matrixMetadata(), title: 'Fast & <Furious>' })).toContain(
      '<title>Fast &amp; &lt;Furious&gt;</title>',
    )
  })
})

describe('buildEpisodeNfo', () => {
  test('writes one episodedetails block per episode in the file', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(1, 2))
    expect(nfo.match(/<episodedetails>/g)).toHaveLength(2)
    expect(nfo.split('\n')[1]).toBe(PLEXORG_NFO_MARKER)
  })

  test('contains the Kodi episode fields', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(1))
    for (const line of [
      '<title>Winter Is Coming</title>',
      '<showtitle>Game of Thrones</showtitle>',
      '<season>1</season>',
      '<episode>1</episode>',
      '<aired>2011-04-17</aired>',
      '<director>Tim Van Patten</director>',
      '<credits>D. B. Weiss</credits>',
      '<mpaa>TV-MA</mpaa>',
      '<uniqueid type="tmdb" default="true">63056</uniqueid>',
      '<thumb>https://image.tmdb.org/t/p/original/9hGF3WUkBf7cSjMg0cdMDHJkByd.jpg</thumb>',
      '<name>Jamie Sives</name>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('omits the title of a placeholder episode', () => {
    const nfo = buildEpisodeNfo(thronesEpisodeMetadata(3))
    expect(nfo).not.toContain('<title>')
    expect(nfo).toContain('<episode>3</episode>')
    expect(nfo).not.toContain('<ratings>')
  })
})

describe('buildTvShowNfo', () => {
  const nfo = buildTvShowNfo(thronesShowMetadata())

  test('contains show ids, creators, networks and season posters', () => {
    for (const line of [
      '<tvshow>',
      '<title>Game of Thrones</title>',
      '<year>2011</year>',
      '<premiered>2011-04-17</premiered>',
      '<studio>HBO</studio>',
      '<credits>David Benioff</credits>',
      '<uniqueid type="tmdb" default="true">1399</uniqueid>',
      '<uniqueid type="imdb">tt0944947</uniqueid>',
      '<uniqueid type="tvdb">121361</uniqueid>',
      '<thumb aspect="poster" type="season" season="0">https://image.tmdb.org/t/p/original/kMTcwNRfFKCZ0O2OaBZGSgGNfnF.jpg</thumb>',
      '<thumb aspect="poster" type="season" season="1">https://image.tmdb.org/t/p/original/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg</thumb>',
      '<name>Emilia Clarke</name>',
    ]) {
      expect(nfo).toContain(line)
    }
  })

  test('omits a missing tvdb id', () => {
    expect(buildTvShowNfo({ ...thronesShowMetadata(), tvdbId: null })).not.toContain('type="tvdb"')
  })
})

describe('plexorg marker detection', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-nfo-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('recognizes generated content and rejects foreign content', () => {
    expect(isPlexorgNfoContent(buildMovieNfo(matrixMetadata()))).toBe(true)
    expect(isPlexorgNfoContent('https://www.imdb.com/title/tt0133093/')).toBe(false)
    expect(isPlexorgNfoContent(`${' '.repeat(300)}${PLEXORG_NFO_MARKER}`)).toBe(false)
  })

  test('reads the marker from disk', async () => {
    const ours = join(dir, 'ours.nfo')
    const foreign = join(dir, 'foreign.nfo')
    await writeFile(ours, buildMovieNfo(matrixMetadata()), 'utf8')
    await writeFile(foreign, 'RELEASE INFO\nhttps://www.imdb.com/title/tt0133093/', 'utf8')
    expect(isPlexorgNfoFile(ours)).toBe(true)
    expect(isPlexorgNfoFile(foreign)).toBe(false)
    expect(isPlexorgNfoFile(join(dir, 'missing.nfo'))).toBe(false)
  })
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/kodiNfo.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `src/core/metadata/tmdbImages.ts`:

```ts
export type TmdbImageSize = 'original' | 'w500'

const TMDB_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p'

export function tmdbImageUrl(path: string, size: TmdbImageSize): string {
  return `${TMDB_IMAGE_BASE_URL}/${size}${path}`
}
```

- [ ] **Step 4: Implement** `src/core/metadata/kodiNfo.ts`:

```ts
import { closeSync, existsSync, openSync, readSync } from 'node:fs'
import {
  yearFromDate,
  type CastMember,
  type EpisodeMetadata,
  type MovieMetadata,
  type ShowMetadata,
} from './mediaMetadata.ts'
import { tmdbImageUrl } from './tmdbImages.ts'
import { renderXmlElement, type XmlAttributes, type XmlElement } from './xml.ts'

export const PLEXORG_NFO_MARKER = '<!-- plexorg -->'
export const TVSHOW_NFO_FILE = 'tvshow.nfo'

const NFO_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const MARKER_SCAN_BYTES = 256
const TMDB_RATING_MAX = 10

export function isPlexorgNfoContent(content: string): boolean {
  return content.slice(0, MARKER_SCAN_BYTES).includes(PLEXORG_NFO_MARKER)
}

export function isPlexorgNfoFile(path: string): boolean {
  if (!existsSync(path)) return false
  const buffer = Buffer.alloc(MARKER_SCAN_BYTES)
  const descriptor = openSync(path, 'r')
  try {
    const bytesRead = readSync(descriptor, buffer, 0, MARKER_SCAN_BYTES, 0)
    return isPlexorgNfoContent(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    closeSync(descriptor)
  }
}

function text(name: string, value: string | number | null, attributes?: XmlAttributes): XmlElement[] {
  if (value === null) return []
  const content = String(value).trim()
  return content === '' ? [] : [{ name, attributes, text: content }]
}

function each(name: string, values: string[]): XmlElement[] {
  return values.flatMap((value) => text(name, value))
}

function image(name: string, path: string | null, attributes?: XmlAttributes): XmlElement[] {
  return path === null ? [] : text(name, tmdbImageUrl(path, 'original'), attributes)
}

function fanart(path: string | null): XmlElement[] {
  return path === null ? [] : [{ name: 'fanart', children: image('thumb', path) }]
}

function uniqueIds(ids: Array<{ type: string; value: string | number | null }>): XmlElement[] {
  const present = ids.filter((id) => id.value !== null)
  return present.flatMap((id, index) =>
    text('uniqueid', id.value, index === 0 ? { type: id.type, default: 'true' } : { type: id.type }),
  )
}

function ratings(voteAverage: number | null, voteCount: number): XmlElement[] {
  if (voteAverage === null || !Number.isFinite(voteAverage) || voteCount <= 0) return []
  return [
    {
      name: 'ratings',
      children: [
        {
          name: 'rating',
          attributes: { name: 'themoviedb', max: TMDB_RATING_MAX, default: 'true' },
          children: [...text('value', voteAverage), ...text('votes', voteCount)],
        },
      ],
    },
  ]
}

function actors(cast: CastMember[]): XmlElement[] {
  return cast.map((member) => ({
    name: 'actor',
    children: [
      ...text('name', member.name),
      ...text('role', member.character),
      ...text('order', member.order),
      ...image('thumb', member.profilePath),
    ],
  }))
}

function nfoDocument(roots: XmlElement[]): string {
  return [NFO_DECLARATION, PLEXORG_NFO_MARKER, ...roots.map((root) => renderXmlElement(root))].join('\n') + '\n'
}

export function buildMovieNfo(movie: MovieMetadata): string {
  return nfoDocument([
    {
      name: 'movie',
      children: [
        ...text('title', movie.title),
        ...text('originaltitle', movie.originalTitle),
        ...text('year', yearFromDate(movie.releaseDate)),
        ...text('premiered', movie.releaseDate),
        ...text('plot', movie.overview),
        ...text('tagline', movie.tagline),
        ...text('runtime', movie.runtimeMinutes),
        ...text('mpaa', movie.certification),
        ...each('genre', movie.genres),
        ...each('studio', movie.studios),
        ...each('country', movie.countries),
        ...each('director', movie.directors),
        ...each('credits', movie.writers),
        ...each('tag', movie.keywords),
        ...(movie.collection === null ? [] : [{ name: 'set', children: text('name', movie.collection) }]),
        ...uniqueIds([
          { type: 'tmdb', value: movie.tmdbId },
          { type: 'imdb', value: movie.imdbId },
        ]),
        ...ratings(movie.voteAverage, movie.voteCount),
        ...image('thumb', movie.posterPath, { aspect: 'poster' }),
        ...fanart(movie.backdropPath),
        ...actors(movie.cast),
      ],
    },
  ])
}

export function buildEpisodeNfo(episode: EpisodeMetadata): string {
  return nfoDocument(
    episode.episodes.map((details) => ({
      name: 'episodedetails',
      children: [
        ...text('title', details.title),
        ...text('showtitle', episode.show.title),
        ...text('season', episode.season),
        ...text('episode', details.number),
        ...text('aired', details.airDate),
        ...text('premiered', details.airDate),
        ...text('plot', details.overview),
        ...each('director', details.directors),
        ...each('credits', details.writers),
        ...text('mpaa', episode.show.certification),
        ...uniqueIds([{ type: 'tmdb', value: details.tmdbId }]),
        ...ratings(details.voteAverage, details.voteCount),
        ...image('thumb', details.stillPath),
        ...actors(details.guestStars),
      ],
    })),
  )
}

export function buildTvShowNfo(show: ShowMetadata): string {
  const seasonPosters = Object.entries(show.seasonPosterPaths).flatMap(([season, path]) =>
    image('thumb', path, { aspect: 'poster', type: 'season', season: Number(season) }),
  )
  return nfoDocument([
    {
      name: 'tvshow',
      children: [
        ...text('title', show.title),
        ...text('originaltitle', show.originalTitle),
        ...text('year', yearFromDate(show.firstAirDate)),
        ...text('premiered', show.firstAirDate),
        ...text('plot', show.overview),
        ...text('tagline', show.tagline),
        ...text('mpaa', show.certification),
        ...each('genre', show.genres),
        ...each('studio', show.networks),
        ...each('country', show.countries),
        ...each('credits', show.creators),
        ...each('tag', show.keywords),
        ...uniqueIds([
          { type: 'tmdb', value: show.tmdbId },
          { type: 'imdb', value: show.imdbId },
          { type: 'tvdb', value: show.tvdbId },
        ]),
        ...ratings(show.voteAverage, show.voteCount),
        ...image('thumb', show.posterPath, { aspect: 'poster' }),
        ...seasonPosters,
        ...fanart(show.backdropPath),
        ...actors(show.cast),
      ],
    },
  ])
}
```

- [ ] **Step 5: Run** `bun test src/core/metadata/kodiNfo.test.ts` and `bun run typecheck` — Expected: PASS. Indentation in the nested expectations: root=0, children=2 spaces, grandchildren=4, great-grandchildren=6.

- [ ] **Step 6: Commit**

```bash
git add src/core/metadata/tmdbImages.ts src/core/metadata/kodiNfo.ts src/core/metadata/kodiNfo.test.ts
git commit -m "feat: build Kodi NFO documents with a plexorg marker"
```

---

### Task 8: MP4 atom order and Windows Property System session

**Files:**
- Create: `src/types/ps1.d.ts`, `src/core/metadata/mp4Layout.ts`, `src/core/metadata/mp4Layout.test.ts`, `src/core/metadata/windowsPropertyStore.ps1`, `src/core/metadata/windowsPropertyStore.ts`, `src/core/metadata/windowsPropertyStore.test.ts`, `src/core/metadata/windowsPropertyStore.integration.test.ts`

**Interfaces:**
- Consumes: `ExplorerFields`, `RatingStars`, `buildExplorerFields`, `fixturePath`, metadata fakes.
- Produces:
  ```ts
  // mp4Layout.ts
  type Mp4AtomOrder = 'moovFirst' | 'mdatFirst' | 'unknown'
  type ByteReader = (offset: number, length: number) => Buffer
  function mp4AtomOrder(read: ByteReader, fileSize: number): Mp4AtomOrder
  function readMp4AtomOrder(path: string): Mp4AtomOrder
  // windowsPropertyStore.ts
  type WindowsPropertyName = 'System.Title' | 'System.Media.SubTitle' | 'System.Rating' | 'System.Keywords' | 'System.Comment' | 'System.Music.Artist' | 'System.Media.Year' | 'System.Music.Genre' | 'System.Video.Director' | 'System.Media.Producer' | 'System.Media.Writer' | 'System.Media.Publisher' | 'System.Media.ContentDistributor' | 'System.Media.AuthorUrl' | 'System.Media.PromotionUrl' | 'System.ParentalRating' | 'System.Music.Composer'
  type WindowsPropertyValue = string | string[] | number
  type WindowsPropertyValues = Partial<Record<WindowsPropertyName, WindowsPropertyValue>>
  const WINDOWS_RATING_BY_STARS: Record<RatingStars, number>
  function mp4PropertyValues(fields: ExplorerFields): WindowsPropertyValues
  class WindowsPropertyError extends Error {}
  interface WindowsPropertySession {
    write(path: string, values: WindowsPropertyValues): Promise<void>
    read(path: string, names: WindowsPropertyName[]): Promise<Partial<Record<WindowsPropertyName, string>>>
    close(): Promise<void>
  }
  function openWindowsPropertySession(workDirectory: string): Promise<WindowsPropertySession>
  ```

- [ ] **Step 1: Module declaration** — `src/types/ps1.d.ts`:

```ts
declare module '*.ps1' {
  const content: string
  export default content
}
```

- [ ] **Step 2: Write the failing layout test** — `src/core/metadata/mp4Layout.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { fixturePath } from './fixtures/fixtures.ts'
import { mp4AtomOrder, readMp4AtomOrder, type ByteReader } from './mp4Layout.ts'

function box(type: string, totalSize: number): Buffer {
  const buffer = Buffer.alloc(totalSize)
  buffer.writeUInt32BE(totalSize, 0)
  buffer.write(type, 4, 'latin1')
  return buffer
}

function largeBox(type: string, totalSize: number): Buffer {
  const buffer = Buffer.alloc(totalSize)
  buffer.writeUInt32BE(1, 0)
  buffer.write(type, 4, 'latin1')
  buffer.writeBigUInt64BE(BigInt(totalSize), 8)
  return buffer
}

function orderOf(...boxes: Buffer[]) {
  const file = Buffer.concat(boxes)
  const read: ByteReader = (offset, length) => file.subarray(offset, offset + length)
  return mp4AtomOrder(read, file.length)
}

describe('mp4AtomOrder', () => {
  test('detects moov before mdat (faststart)', () => {
    expect(orderOf(box('ftyp', 24), box('moov', 40), box('mdat', 100))).toBe('moovFirst')
  })

  test('detects mdat before moov', () => {
    expect(orderOf(box('ftyp', 24), box('mdat', 100), box('moov', 40))).toBe('mdatFirst')
  })

  test('walks past a box with a 64-bit size', () => {
    expect(orderOf(box('ftyp', 24), largeBox('free', 32), box('moov', 16))).toBe('moovFirst')
    expect(orderOf(box('ftyp', 24), largeBox('mdat', 32), box('moov', 16))).toBe('mdatFirst')
  })

  test('is unknown for a box running to the end of the file before moov or mdat', () => {
    const toEnd = box('free', 16)
    toEnd.writeUInt32BE(0, 0)
    expect(orderOf(box('ftyp', 24), toEnd)).toBe('unknown')
  })

  test('is unknown for an invalid box size', () => {
    const broken = box('free', 16)
    broken.writeUInt32BE(4, 0)
    expect(orderOf(box('ftyp', 24), broken)).toBe('unknown')
  })

  test('is unknown for a truncated file', () => {
    expect(orderOf(box('ftyp', 24), Buffer.from([0, 0]))).toBe('unknown')
    expect(orderOf()).toBe('unknown')
  })

  test('reads the fixture clip, which ffmpeg wrote with mdat first', () => {
    expect(readMp4AtomOrder(fixturePath('clip.mp4'))).toBe('mdatFirst')
  })
})
```

- [ ] **Step 3: Implement** `src/core/metadata/mp4Layout.ts`:

```ts
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'

export type Mp4AtomOrder = 'moovFirst' | 'mdatFirst' | 'unknown'
export type ByteReader = (offset: number, length: number) => Buffer

const BOX_HEADER_BYTES = 8
const LARGE_BOX_HEADER_BYTES = 16
const LARGE_SIZE_MARKER = 1
const TO_END_OF_FILE_MARKER = 0
const MAX_TOP_LEVEL_BOXES = 64

export function mp4AtomOrder(read: ByteReader, fileSize: number): Mp4AtomOrder {
  let offset = 0
  for (let index = 0; index < MAX_TOP_LEVEL_BOXES && offset + BOX_HEADER_BYTES <= fileSize; index += 1) {
    const header = read(offset, LARGE_BOX_HEADER_BYTES)
    if (header.length < BOX_HEADER_BYTES) return 'unknown'
    const type = header.toString('latin1', 4, 8)
    if (type === 'moov') return 'moovFirst'
    if (type === 'mdat') return 'mdatFirst'
    let size = header.readUInt32BE(0)
    if (size === TO_END_OF_FILE_MARKER) return 'unknown'
    if (size === LARGE_SIZE_MARKER) {
      if (header.length < LARGE_BOX_HEADER_BYTES) return 'unknown'
      size = Number(header.readBigUInt64BE(8))
    }
    if (size < BOX_HEADER_BYTES) return 'unknown'
    offset += size
  }
  return 'unknown'
}

export function readMp4AtomOrder(path: string): Mp4AtomOrder {
  const descriptor = openSync(path, 'r')
  try {
    const read: ByteReader = (offset, length) => {
      const buffer = Buffer.alloc(length)
      const bytesRead = readSync(descriptor, buffer, 0, length, offset)
      return buffer.subarray(0, bytesRead)
    }
    return mp4AtomOrder(read, fstatSync(descriptor).size)
  } finally {
    closeSync(descriptor)
  }
}
```

- [ ] **Step 4: Run** `bun test src/core/metadata/mp4Layout.test.ts` — Expected: PASS.

- [ ] **Step 5: Write the failing property-values test** — `src/core/metadata/windowsPropertyStore.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { mp4PropertyValues, WINDOWS_RATING_BY_STARS } from './windowsPropertyStore.ts'

describe('mp4PropertyValues', () => {
  test('maps every writable Details field of a movie', () => {
    expect(mp4PropertyValues(buildExplorerFields(matrixMetadata()))).toEqual({
      'System.Title': 'The Matrix',
      'System.Media.SubTitle': 'Welcome to the Real World.',
      'System.Comment': expect.stringContaining('computer hacker'),
      'System.Media.Year': 1999,
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Media.Writer': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Media.Producer': ['Joel Silver'],
      'System.Media.Publisher': 'Warner Bros. Pictures, Village Roadshow Pictures',
      'System.Music.Artist': 'Keanu Reeves; Laurence Fishburne; Carrie-Anne Moss',
      'System.Music.Composer': ['Don Davis'],
      'System.ParentalRating': 'R',
      'System.Rating': 75,
      'System.Keywords': ['saving the world', 'artificial intelligence (a.i.)', 'dystopia', 'tmdb:603', 'imdb:tt0133093'],
      'System.Media.AuthorUrl': 'https://www.themoviedb.org/movie/603',
      'System.Media.PromotionUrl': 'https://www.imdb.com/title/tt0133093/',
      'System.Media.ContentDistributor': 'TMDb',
    })
  }, POWERSHELL_TIMEOUT_MS)

  test('omits empty values instead of writing blanks', () => {
    const values = mp4PropertyValues(buildExplorerFields(thronesEpisodeMetadata(3)))
    expect(values['System.Comment']).toBeUndefined()
    expect(values['System.Rating']).toBeUndefined()
    expect(values['System.Music.Composer']).toBeUndefined()
    expect(values['System.Title']).toBe('Game of Thrones S01E03')
  })

  test('maps stars to the Windows rating scale', () => {
    expect(WINDOWS_RATING_BY_STARS).toEqual({ 1: 1, 2: 25, 3: 50, 4: 75, 5: 99 })
  })
})
```

- [ ] **Step 6: Write the PowerShell helper** — `src/core/metadata/windowsPropertyStore.ps1` (ASCII only; Windows PowerShell 5.1 reads BOM-less scripts as ANSI):

```powershell
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[StructLayout(LayoutKind.Sequential, Pack = 4)]
public struct PlexorgPropertyKey { public Guid fmtid; public uint pid; }

[StructLayout(LayoutKind.Explicit)]
public struct PlexorgPropVariant {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr pointer;
    [FieldOffset(8)] public uint uintValue;
    [FieldOffset(16)] public IntPtr pointer2;
}

[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IPlexorgPropertyStore {
    void GetCount(out uint count);
    void GetAt(uint index, out PlexorgPropertyKey key);
    void GetValue(ref PlexorgPropertyKey key, out PlexorgPropVariant value);
    void SetValue(ref PlexorgPropertyKey key, ref PlexorgPropVariant value);
    void Commit();
}

public static class PlexorgPropertyBridge {
    const int GPS_DEFAULT = 0;
    const int GPS_READWRITE = 2;
    const ushort VT_EMPTY = 0;
    const ushort VT_UI4 = 19;
    const ushort VT_LPWSTR = 31;
    static Guid PropertyStoreId = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHGetPropertyStoreFromParsingName(string path, IntPtr bindContext, int flags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPlexorgPropertyStore store);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void PSGetPropertyKeyFromName(string name, out PlexorgPropertyKey key);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void PropVariantToStringAlloc(ref PlexorgPropVariant value, [MarshalAs(UnmanagedType.LPWStr)] out string text);
    [DllImport("propsys.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void InitPropVariantFromStringAsVector(string text, out PlexorgPropVariant value);
    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PlexorgPropVariant value);

    static PlexorgPropVariant ToPropVariant(object value) {
        var variant = new PlexorgPropVariant();
        var text = value as string;
        if (text != null) {
            variant.vt = VT_LPWSTR;
            variant.pointer = Marshal.StringToCoTaskMemUni(text);
            return variant;
        }
        var items = value as string[];
        if (items != null) {
            var cleaned = new List<string>();
            foreach (var item in items) cleaned.Add(item.Replace(";", ","));
            InitPropVariantFromStringAsVector(string.Join(";", cleaned), out variant);
            return variant;
        }
        variant.vt = VT_UI4;
        variant.uintValue = Convert.ToUInt32(value);
        return variant;
    }

    public static void Write(string path, Dictionary<string, object> values) {
        IPlexorgPropertyStore store;
        SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, GPS_READWRITE, ref PropertyStoreId, out store);
        try {
            foreach (var entry in values) {
                PlexorgPropertyKey key;
                PSGetPropertyKeyFromName(entry.Key, out key);
                var variant = ToPropVariant(entry.Value);
                try { store.SetValue(ref key, ref variant); }
                finally { PropVariantClear(ref variant); }
            }
            store.Commit();
        } finally {
            Marshal.ReleaseComObject(store);
        }
    }

    public static Dictionary<string, string> Read(string path, string[] names) {
        var result = new Dictionary<string, string>();
        IPlexorgPropertyStore store;
        SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, GPS_DEFAULT, ref PropertyStoreId, out store);
        try {
            foreach (var name in names) {
                PlexorgPropertyKey key;
                PSGetPropertyKeyFromName(name, out key);
                PlexorgPropVariant variant;
                store.GetValue(ref key, out variant);
                try {
                    if (variant.vt != VT_EMPTY) {
                        string text;
                        PropVariantToStringAlloc(ref variant, out text);
                        result[name] = text;
                    }
                } finally {
                    PropVariantClear(ref variant);
                }
            }
        } finally {
            Marshal.ReleaseComObject(store);
        }
        return result;
    }
}
'@

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    try {
        $request = $line | ConvertFrom-Json
        if ($request.op -eq 'write') {
            $values = New-Object 'System.Collections.Generic.Dictionary[string,object]'
            foreach ($property in $request.values.PSObject.Properties) {
                $value = $property.Value
                if ($value -is [string]) { $values[$property.Name] = [string]$value }
                elseif ($value -is [System.Array]) { $values[$property.Name] = [string[]]$value }
                else { $values[$property.Name] = [uint32]$value }
            }
            [PlexorgPropertyBridge]::Write([string]$request.path, $values)
            $response = @{ ok = $true }
        }
        elseif ($request.op -eq 'read') {
            $read = [PlexorgPropertyBridge]::Read([string]$request.path, [string[]]$request.names)
            $response = @{ ok = $true; values = $read }
        }
        else {
            $response = @{ ok = $false; error = "unknown op: $($request.op)" }
        }
    }
    catch {
        $response = @{ ok = $false; error = $_.Exception.Message }
    }
    [Console]::Out.WriteLine(($response | ConvertTo-Json -Compress -Depth 5))
    [Console]::Out.Flush()
}
```

- [ ] **Step 7: Implement** `src/core/metadata/windowsPropertyStore.ts`:

```ts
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
  setText('System.Title', fields.title)
  setText('System.Media.SubTitle', fields.subtitle)
  setText('System.Comment', fields.comment)
  if (fields.year !== null) values['System.Media.Year'] = fields.year
  setText('System.Music.Genre', fields.genre)
  setList('System.Video.Director', fields.directors)
  setList('System.Media.Writer', fields.writers)
  setList('System.Media.Producer', fields.producers)
  setText('System.Media.Publisher', fields.publisher)
  setText('System.Music.Artist', fields.artists.join(ARTIST_SEPARATOR))
  setList('System.Music.Composer', fields.composers)
  setText('System.ParentalRating', fields.parentalRating)
  if (fields.ratingStars !== null) values['System.Rating'] = WINDOWS_RATING_BY_STARS[fields.ratingStars]
  setList('System.Keywords', fields.keywords)
  setText('System.Media.AuthorUrl', fields.authorUrl)
  setText('System.Media.PromotionUrl', fields.promotionUrl)
  values['System.Media.ContentDistributor'] = CONTENT_DISTRIBUTOR
  return values
}

export class WindowsPropertyError extends Error {}

export interface WindowsPropertySession {
  write(path: string, values: WindowsPropertyValues): Promise<void>
  read(path: string, names: WindowsPropertyName[]): Promise<Partial<Record<WindowsPropertyName, string>>>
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
    { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
  )
  const lines = readLines(child.stdout)
  let queue: Promise<unknown> = Promise.resolve()
  let closed = false

  async function send(request: SessionRequest): Promise<Partial<Record<WindowsPropertyName, string>>> {
    if (closed) throw new WindowsPropertyError('PowerShell session je ukončená.')
    child.stdin.write(`${JSON.stringify(request)}\n`)
    await child.stdin.flush()
    const next = await lines.next()
    if (next.done) {
      closed = true
      const stderr = (await new Response(child.stderr).text()).trim()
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
    read: (path, names) => enqueue(() => send({ op: 'read', path, names })),
    close: async () => {
      if (!closed) {
        closed = true
        child.stdin.end()
      }
      await child.exited
    },
  }
}
```

- [ ] **Step 8: Write the Windows integration test** — `src/core/metadata/windowsPropertyStore.integration.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixturePath } from './fixtures/fixtures.ts'
import {
  openWindowsPropertySession,
  WindowsPropertyError,
  type WindowsPropertySession,
} from './windowsPropertyStore.ts'

// PowerShell compiles the C# helper on start; that alone can exceed the 5 s default
const POWERSHELL_TIMEOUT_MS = 60_000

describe.skipIf(process.platform !== 'win32')('Windows Property System session', () => {
  let dir: string
  let session: WindowsPropertySession

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-propstore-'))
    session = await openWindowsPropertySession(dir)
  }, POWERSHELL_TIMEOUT_MS)

  afterAll(async () => {
    await session.close()
    await rm(dir, { recursive: true, force: true })
  })

  test('writes MP4 properties and reads them back', async () => {
    const clip = join(dir, 'clip.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    await session.write(clip, {
      'System.Title': 'Čučoriedka & "Test"',
      'System.Media.Year': 1999,
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Rating': 75,
      'System.Media.ContentDistributor': 'TMDb',
    })
    const values = await session.read(clip, [
      'System.Title',
      'System.Media.Year',
      'System.Music.Genre',
      'System.Video.Director',
      'System.Rating',
      'System.Media.ContentDistributor',
    ])
    expect(values).toEqual({
      'System.Title': 'Čučoriedka & "Test"',
      'System.Media.Year': '1999',
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Rating': '75',
      'System.Media.ContentDistributor': 'TMDb',
    })
  })

  test('reports a failed write without ending the session', async () => {
    await expect(session.write(join(dir, 'missing.mp4'), { 'System.Title': 'x' })).rejects.toBeInstanceOf(
      WindowsPropertyError,
    )
    const clip = join(dir, 'again.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    await session.write(clip, { 'System.Title': 'Still alive' })
    expect(await session.read(clip, ['System.Title'])).toEqual({ 'System.Title': 'Still alive' })
  }, POWERSHELL_TIMEOUT_MS)

  test('omits properties the file does not have', async () => {
    const clip = join(dir, 'untagged.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    expect(await session.read(clip, ['System.Media.Producer'])).toEqual({})
  }, POWERSHELL_TIMEOUT_MS)
})
```

If the read of a numeric property comes back in a different string form (e.g. `System.Rating` → `'75'` vs a localized text), adjust the expectation to what `PropVariantToStringAlloc` returns — do not change the writer.

- [ ] **Step 9: Run** `bun test src/core/metadata` and `bun run typecheck` — Expected: PASS (integration test runs on this Windows machine; it takes a few seconds for `Add-Type`).

- [ ] **Step 10: Commit**

```bash
git add src/types/ps1.d.ts src/core/metadata/mp4Layout.ts src/core/metadata/mp4Layout.test.ts src/core/metadata/windowsPropertyStore.ps1 src/core/metadata/windowsPropertyStore.ts src/core/metadata/windowsPropertyStore.test.ts src/core/metadata/windowsPropertyStore.integration.test.ts
git commit -m "feat: write MP4 properties through the Windows Property System"
```

---

### Task 9: Process runner and MKVToolNix commands

**Files:**
- Create: `src/core/metadata/runProcess.ts`, `src/core/metadata/mkvToolNix.ts`, `src/core/metadata/mkvToolNix.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // runProcess.ts
  interface ProcessResult { exitCode: number; stdout: string; stderr: string }
  function runProcess(command: string, args: string[]): Promise<ProcessResult>   // rejects when the executable cannot start
  // mkvToolNix.ts
  const MKV_COVER_ATTACHMENT_NAME = 'cover.jpg'
  interface MkvToolNixPaths { mkvpropedit: string; mkvmerge: string }
  type MkvToolOutcome = { ok: true; warning: string } | { ok: false; error: string }
  function mkvToolNixPaths(directory: string): MkvToolNixPaths
  function isMkvToolNixAvailable(paths: MkvToolNixPaths): boolean
  function attachmentNamesFromIdentify(json: string): string[]
  function coverAttachmentArgs(videoPath: string, coverPath: string, replaceExisting: boolean): string[]
  function tagsArgs(videoPath: string, segmentTitle: string, tagsXmlPath: string): string[]
  function mkvPropeditOutcome(result: ProcessResult): MkvToolOutcome
  function embedCover(paths: MkvToolNixPaths, videoPath: string, coverPath: string): Promise<MkvToolOutcome>
  function writeTags(paths: MkvToolNixPaths, videoPath: string, segmentTitle: string, tagsXmlPath: string): Promise<MkvToolOutcome>
  ```

- [ ] **Step 1: Write the failing test** — `src/core/metadata/mkvToolNix.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import {
  attachmentNamesFromIdentify,
  coverAttachmentArgs,
  isMkvToolNixAvailable,
  mkvPropeditOutcome,
  mkvToolNixPaths,
  tagsArgs,
} from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'

describe('mkvToolNixPaths', () => {
  test('points at both executables in the configured directory', () => {
    expect(mkvToolNixPaths('D:\\Tools\\MKVToolNix')).toEqual({
      mkvpropedit: 'D:\\Tools\\MKVToolNix\\mkvpropedit.exe',
      mkvmerge: 'D:\\Tools\\MKVToolNix\\mkvmerge.exe',
    })
  })

  test('is unavailable when the executables are missing', () => {
    expect(isMkvToolNixAvailable(mkvToolNixPaths('C:\\definitely\\not\\here'))).toBe(false)
  })
})

describe('command arguments', () => {
  test('adds a cover attachment', () => {
    expect(coverAttachmentArgs('C:\\m.mkv', 'C:\\t\\c.jpg', false)).toEqual([
      'C:\\m.mkv',
      '--attachment-name',
      'cover.jpg',
      '--attachment-mime-type',
      'image/jpeg',
      '--add-attachment',
      'C:\\t\\c.jpg',
    ])
  })

  test('deletes the previous cover before adding the new one', () => {
    expect(coverAttachmentArgs('C:\\m.mkv', 'C:\\t\\c.jpg', true).slice(0, 3)).toEqual([
      'C:\\m.mkv',
      '--delete-attachment',
      'name:cover.jpg',
    ])
  })

  test('sets the segment title and replaces global tags', () => {
    expect(tagsArgs('C:\\m.mkv', 'A = B', 'C:\\t\\tags.xml')).toEqual([
      'C:\\m.mkv',
      '--edit',
      'info',
      '--set',
      'title=A = B',
      '--tags',
      'global:C:\\t\\tags.xml',
    ])
  })
})

describe('attachmentNamesFromIdentify', () => {
  test('lists attachment file names', () => {
    const json = JSON.stringify({ attachments: [{ id: 1, file_name: 'cover.jpg' }, { id: 2, file_name: 'font.ttf' }] })
    expect(attachmentNamesFromIdentify(json)).toEqual(['cover.jpg', 'font.ttf'])
  })

  test('returns an empty list when the file has no attachments', () => {
    expect(attachmentNamesFromIdentify(JSON.stringify({ container: {} }))).toEqual([])
  })
})

describe('mkvPropeditOutcome', () => {
  test('treats exit code 0 as success', () => {
    expect(mkvPropeditOutcome({ exitCode: 0, stdout: 'Done.\n', stderr: '' })).toEqual({ ok: true, warning: '' })
  })

  test('treats exit code 1 as success with the warning line', () => {
    const stdout = 'The file is being analyzed.\nWarning: something odd\nDone.\n'
    expect(mkvPropeditOutcome({ exitCode: 1, stdout, stderr: '' })).toEqual({
      ok: true,
      warning: 'mkvpropedit varovanie: Warning: something odd',
    })
  })

  test('treats exit code 2 as failure with the error line', () => {
    const stdout = 'The file is being analyzed.\nError: The file could not be opened.\n'
    expect(mkvPropeditOutcome({ exitCode: 2, stdout, stderr: '' })).toEqual({
      ok: false,
      error: 'mkvpropedit zlyhal (kód 2): Error: The file could not be opened.',
    })
  })
})

describe.skipIf(process.platform !== 'win32')('runProcess', () => {
  test('captures output and exit code', async () => {
    const result = await runProcess('cmd.exe', ['/c', 'echo hello& exit 3'])
    expect(result.exitCode).toBe(3)
    expect(result.stdout.trim()).toBe('hello')
  })

  test('rejects when the executable does not exist', async () => {
    await expect(runProcess('C:\\definitely\\not\\here.exe', [])).rejects.toThrow()
  })
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/mkvToolNix.test.ts` — Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** `src/core/metadata/runProcess.ts`:

```ts
export interface ProcessResult {
  exitCode: number
  stdout: string
  stderr: string
}

export async function runProcess(command: string, args: string[]): Promise<ProcessResult> {
  const child = Bun.spawn([command, ...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { exitCode, stdout, stderr }
}
```

If `Bun.spawn` does not throw for a missing executable on this Bun version, make `runProcess` check `existsSync(command)` only when `command` is an absolute path and throw `new Error(\`Program sa nenašiel: ${command}\`)` — the test above defines the required behaviour.

- [ ] **Step 4: Implement** `src/core/metadata/mkvToolNix.ts`:

```ts
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { runProcess, type ProcessResult } from './runProcess.ts'

export const MKV_COVER_ATTACHMENT_NAME = 'cover.jpg'

export interface MkvToolNixPaths {
  mkvpropedit: string
  mkvmerge: string
}

export type MkvToolOutcome = { ok: true; warning: string } | { ok: false; error: string }

const MKVPROPEDIT_SUCCESS = 0
const MKVPROPEDIT_WARNING = 1
// mkvmerge -J: 0 = identified, 1 = identified with warnings
const MKVMERGE_IDENTIFIED_CODES = new Set([0, 1])
const DIAGNOSTIC_LINE_PATTERN = /^(Error|Warning):/

const IdentifySchema = z.object({
  attachments: z
    .array(z.object({ file_name: z.string() }))
    .nullish()
    .transform((value) => value ?? []),
})

export function mkvToolNixPaths(directory: string): MkvToolNixPaths {
  return { mkvpropedit: join(directory, 'mkvpropedit.exe'), mkvmerge: join(directory, 'mkvmerge.exe') }
}

export function isMkvToolNixAvailable(paths: MkvToolNixPaths): boolean {
  return existsSync(paths.mkvpropedit) && existsSync(paths.mkvmerge)
}

export function attachmentNamesFromIdentify(json: string): string[] {
  return IdentifySchema.parse(JSON.parse(json)).attachments.map((attachment) => attachment.file_name)
}

export function coverAttachmentArgs(videoPath: string, coverPath: string, replaceExisting: boolean): string[] {
  return [
    videoPath,
    ...(replaceExisting ? ['--delete-attachment', `name:${MKV_COVER_ATTACHMENT_NAME}`] : []),
    '--attachment-name',
    MKV_COVER_ATTACHMENT_NAME,
    '--attachment-mime-type',
    'image/jpeg',
    '--add-attachment',
    coverPath,
  ]
}

export function tagsArgs(videoPath: string, segmentTitle: string, tagsXmlPath: string): string[] {
  return [videoPath, '--edit', 'info', '--set', `title=${segmentTitle}`, '--tags', `global:${tagsXmlPath}`]
}

function diagnosticLine(result: ProcessResult): string {
  const lines = `${result.stdout}\n${result.stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
  return lines.find((line) => DIAGNOSTIC_LINE_PATTERN.test(line)) ?? lines[lines.length - 1] ?? ''
}

export function mkvPropeditOutcome(result: ProcessResult): MkvToolOutcome {
  if (result.exitCode === MKVPROPEDIT_SUCCESS) return { ok: true, warning: '' }
  if (result.exitCode === MKVPROPEDIT_WARNING) {
    return { ok: true, warning: `mkvpropedit varovanie: ${diagnosticLine(result)}` }
  }
  return { ok: false, error: `mkvpropedit zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}` }
}

async function listAttachmentNames(paths: MkvToolNixPaths, videoPath: string): Promise<string[]> {
  const result = await runProcess(paths.mkvmerge, ['-J', videoPath])
  if (!MKVMERGE_IDENTIFIED_CODES.has(result.exitCode)) {
    throw new Error(`mkvmerge -J zlyhal (kód ${result.exitCode}): ${diagnosticLine(result)}`)
  }
  return attachmentNamesFromIdentify(result.stdout)
}

export async function embedCover(paths: MkvToolNixPaths, videoPath: string, coverPath: string): Promise<MkvToolOutcome> {
  const replaceExisting = (await listAttachmentNames(paths, videoPath)).includes(MKV_COVER_ATTACHMENT_NAME)
  return mkvPropeditOutcome(
    await runProcess(paths.mkvpropedit, coverAttachmentArgs(videoPath, coverPath, replaceExisting)),
  )
}

export async function writeTags(
  paths: MkvToolNixPaths,
  videoPath: string,
  segmentTitle: string,
  tagsXmlPath: string,
): Promise<MkvToolOutcome> {
  return mkvPropeditOutcome(await runProcess(paths.mkvpropedit, tagsArgs(videoPath, segmentTitle, tagsXmlPath)))
}
```

- [ ] **Step 5: Run** `bun test src/core/metadata/mkvToolNix.test.ts` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/metadata/runProcess.ts src/core/metadata/mkvToolNix.ts src/core/metadata/mkvToolNix.test.ts
git commit -m "feat: add mkvpropedit and mkvmerge command helpers"
```

---

### Task 10: Artwork targets and downloads

**Files:**
- Create: `src/core/metadata/artwork.ts`, `src/core/metadata/artwork.test.ts`

**Interfaces:**
- Consumes: `tmdbImageUrl`, `MediaMetadata`, `MovieMetadata`, `ShowMetadata`, `runProcess`, metadata fakes.
- Produces:
  ```ts
  interface ArtworkTarget { fileName: string; url: string; hidden: boolean }
  function movieArtworkTargets(movie: MovieMetadata): ArtworkTarget[]
  function showArtworkTargets(show: ShowMetadata, seasons: number[]): ArtworkTarget[]
  function seasonPosterFileName(season: number): string
  function coverImageUrl(metadata: MediaMetadata): string | null
  class ArtworkExistsError extends Error {}
  function downloadImage(url: string): Promise<Uint8Array>
  function saveNewFile(destination: string, bytes: Uint8Array): Promise<void>   // throws ArtworkExistsError, never overwrites
  function hideFile(path: string): Promise<void>
  ```

- [ ] **Step 1: Write the failing test** — `src/core/metadata/artwork.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { matrixMetadata, thronesEpisodeMetadata, thronesShowMetadata } from '../testing/metadataFakes.ts'
import {
  ArtworkExistsError,
  coverImageUrl,
  downloadImage,
  hideFile,
  movieArtworkTargets,
  saveNewFile,
  seasonPosterFileName,
  showArtworkTargets,
} from './artwork.ts'
import { runProcess } from './runProcess.ts'

const originalFetch = globalThis.fetch
const ORIGINAL = 'https://image.tmdb.org/t/p/original'

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('artwork targets', () => {
  test('gives a movie folder a poster, a hidden folder image and fanart', () => {
    expect(movieArtworkTargets(matrixMetadata())).toEqual([
      { fileName: 'poster.jpg', url: `${ORIGINAL}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, hidden: false },
      { fileName: 'folder.jpg', url: `${ORIGINAL}/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg`, hidden: true },
      { fileName: 'fanart.jpg', url: `${ORIGINAL}/ncEsesgOJDNrTUED89hYbA117wo.jpg`, hidden: false },
    ])
  })

  test('skips images TMDb does not have', () => {
    expect(movieArtworkTargets({ ...matrixMetadata(), posterPath: null, backdropPath: null })).toEqual([])
  })

  test('adds season posters for the seasons present, once each, in order', () => {
    const names = showArtworkTargets(thronesShowMetadata(), [1, 2, 1, 0]).map((target) => target.fileName)
    expect(names).toEqual(['poster.jpg', 'folder.jpg', 'fanart.jpg', 'season-specials-poster.jpg', 'season01-poster.jpg'])
  })

  test('names season posters Plex and Kodi understand', () => {
    expect(seasonPosterFileName(0)).toBe('season-specials-poster.jpg')
    expect(seasonPosterFileName(3)).toBe('season03-poster.jpg')
    expect(seasonPosterFileName(12)).toBe('season12-poster.jpg')
  })
})

describe('coverImageUrl', () => {
  test('uses the w500 movie poster', () => {
    expect(coverImageUrl(matrixMetadata())).toBe('https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg')
  })

  test('prefers the season poster for an episode', () => {
    expect(coverImageUrl(thronesEpisodeMetadata(1))).toBe(
      'https://image.tmdb.org/t/p/w500/wgfKiqzuMrFIkU1M68DDDY8kGC1.jpg',
    )
  })

  test('falls back to the show poster, then to nothing', () => {
    const episode = thronesEpisodeMetadata(1)
    const noSeasonPoster = { ...episode, show: { ...episode.show, seasonPosterPaths: {} } }
    expect(coverImageUrl(noSeasonPoster)).toBe('https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg')
    expect(coverImageUrl({ ...noSeasonPoster, show: { ...noSeasonPoster.show, posterPath: null } })).toBeNull()
  })
})

describe('file operations', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-artwork-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('downloads image bytes', async () => {
    globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch
    expect([...(await downloadImage(`${ORIGINAL}/x.jpg`))]).toEqual([1, 2, 3])
  })

  test('reports a failed download with the HTTP status', async () => {
    globalThis.fetch = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch
    await expect(downloadImage(`${ORIGINAL}/x.jpg`)).rejects.toThrow('HTTP 404')
  })

  test('reports a network failure', async () => {
    globalThis.fetch = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await expect(downloadImage(`${ORIGINAL}/x.jpg`)).rejects.toThrow('offline')
  })

  test('saves a new file and leaves no temporary file behind', async () => {
    const target = join(dir, 'poster.jpg')
    await saveNewFile(target, new Uint8Array([9]))
    expect([...(await readFile(target))]).toEqual([9])
    expect(await readdir(dir)).toEqual(['poster.jpg'])
  })

  test('never overwrites an existing file', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'original')
    await expect(saveNewFile(target, new Uint8Array([9]))).rejects.toBeInstanceOf(ArtworkExistsError)
    expect(await readFile(target, 'utf8')).toBe('original')
    expect(await readdir(dir)).toEqual(['poster.jpg'])
  })

  test.skipIf(process.platform !== 'win32')('hides a file', async () => {
    const target = join(dir, 'folder.jpg')
    await writeFile(target, 'x')
    await hideFile(target)
    const listing = await runProcess('attrib', [target])
    expect(listing.stdout.slice(0, listing.stdout.indexOf(target))).toContain('H')
    expect(existsSync(target)).toBe(true)
  })
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/artwork.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `src/core/metadata/artwork.ts`:

```ts
import { existsSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import type { MediaMetadata, MovieMetadata, ShowMetadata } from './mediaMetadata.ts'
import { runProcess } from './runProcess.ts'
import { tmdbImageUrl } from './tmdbImages.ts'

export interface ArtworkTarget {
  fileName: string
  url: string
  hidden: boolean
}

const POSTER_FILE = 'poster.jpg'
const FANART_FILE = 'fanart.jpg'
// Windows Explorer uses folder.jpg as the folder thumbnail; hidden so the folder listing stays clean
const FOLDER_FILE = 'folder.jpg'
const SPECIALS_SEASON = 0
const TEMPORARY_SUFFIX = '.plexorg-tmp'

export class ArtworkExistsError extends Error {}

function folderArtwork(posterPath: string | null, backdropPath: string | null): ArtworkTarget[] {
  const targets: ArtworkTarget[] = []
  if (posterPath !== null) {
    const url = tmdbImageUrl(posterPath, 'original')
    targets.push({ fileName: POSTER_FILE, url, hidden: false }, { fileName: FOLDER_FILE, url, hidden: true })
  }
  if (backdropPath !== null) {
    targets.push({ fileName: FANART_FILE, url: tmdbImageUrl(backdropPath, 'original'), hidden: false })
  }
  return targets
}

export function seasonPosterFileName(season: number): string {
  return season === SPECIALS_SEASON
    ? 'season-specials-poster.jpg'
    : `season${String(season).padStart(2, '0')}-poster.jpg`
}

export function movieArtworkTargets(movie: MovieMetadata): ArtworkTarget[] {
  return folderArtwork(movie.posterPath, movie.backdropPath)
}

export function showArtworkTargets(show: ShowMetadata, seasons: number[]): ArtworkTarget[] {
  const seasonTargets = [...new Set(seasons)]
    .sort((a, b) => a - b)
    .flatMap((season) => {
      const path = show.seasonPosterPaths[season]
      return path === undefined
        ? []
        : [{ fileName: seasonPosterFileName(season), url: tmdbImageUrl(path, 'original'), hidden: false }]
    })
  return [...folderArtwork(show.posterPath, show.backdropPath), ...seasonTargets]
}

export function coverImageUrl(metadata: MediaMetadata): string | null {
  const path =
    metadata.kind === 'movie'
      ? metadata.posterPath
      : (metadata.show.seasonPosterPaths[metadata.season] ?? metadata.show.posterPath)
  return path === null ? null : tmdbImageUrl(path, 'w500')
}

export async function downloadImage(url: string): Promise<Uint8Array> {
  let response: Response
  try {
    response = await fetch(url)
  } catch (error) {
    throw new Error(`Sťahovanie ${url} zlyhalo: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`Sťahovanie ${url} zlyhalo: HTTP ${response.status}`)
  return new Uint8Array(await response.arrayBuffer())
}

export async function saveNewFile(destination: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${destination}${TEMPORARY_SUFFIX}`
  await writeFile(temporary, bytes)
  if (existsSync(destination)) {
    await rm(temporary, { force: true })
    throw new ArtworkExistsError(`Cieľ už existuje: ${destination}`)
  }
  await rename(temporary, destination)
}

export async function hideFile(path: string): Promise<void> {
  const result = await runProcess('attrib', ['+h', path])
  if (result.exitCode !== 0) {
    throw new Error(`attrib +h zlyhal: ${(result.stdout || result.stderr).trim()}`)
  }
}
```

- [ ] **Step 4: Run** `bun test src/core/metadata/artwork.test.ts` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/metadata/artwork.ts src/core/metadata/artwork.test.ts
git commit -m "feat: resolve and download TMDb artwork targets"
```

---

### Task 11: Metadata plan rows

**Files:**
- Modify: `src/core/types.ts`, `src/tui/components/StatusBadge.tsx`, `src/core/testing/metadataFakes.ts`
- Create: `src/core/metadata/metadataEnvironment.ts`, `src/core/metadata/metadataEnvironment.test.ts`, `src/core/metadata/metadataRows.ts`, `src/core/metadata/metadataRows.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 5–10, `SourceFile`, `ResolvedConfig`, `baseConfig`.
- Produces:
  ```ts
  // types.ts
  PlanAction += 'WriteTags' | 'WriteNfo' | 'SaveArtwork'
  PlanStatus += 'Written'
  RunMode = 'Preview' | 'Apply' | 'Tag'
  type PlanScope = 'organize' | 'tagInPlace'
  interface MatroskaTagsPayload { kind: 'matroskaTags'; segmentTitle: string; tagsXml: string; coverUrl: string | null }
  interface Mp4PropertiesPayload { kind: 'mp4Properties'; values: WindowsPropertyValues; expectedTitle: string }
  interface NfoPayload { kind: 'nfo'; content: string; videoPath: string | null }
  interface ArtworkPayload { kind: 'artwork'; url: string; hidden: boolean }
  type MetadataPayload = MatroskaTagsPayload | Mp4PropertiesPayload | NfoPayload | ArtworkPayload
  PlanRow.payload?: MetadataPayload
  // metadataEnvironment.ts
  type MkvPropertyHandler = 'icaros' | 'other'
  interface MetadataEnvironment { mkvToolNixAvailable: boolean; mkvPropertyHandler: MkvPropertyHandler; isPlexorgNfo(path: string): boolean; isMoovBeforeMdat(path: string): boolean }
  const ICAROS_PROPERTY_HANDLER_CLSID = '{0C08E3BB-D10B-4CC9-B1B3-701F5BE9D6EC}'
  function mkvPropertyHandlerFromRegQuery(output: string): MkvPropertyHandler
  function detectMetadataEnvironment(config: ResolvedConfig): Promise<MetadataEnvironment>
  // metadataRows.ts
  interface MetadataVideo { source: SourceFile; targetPath: string; showDirectory: string | null; mediaType: 'Movie' | 'TV'; confidence: 'High' | 'Medium'; metadata: MediaMetadata }
  interface MetadataRowsInput { videos: MetadataVideo[]; config: ResolvedConfig; context: { runId: string; timestamp: string; mode: RunMode }; environment: MetadataEnvironment; destinationExists: (path: string) => boolean; plannedTargets: Set<string> }
  function buildMetadataRows(input: MetadataRowsInput): PlanRow[]   // adds its Planned destinations (lower-case) to plannedTargets
  // testing/metadataFakes.ts
  function fakeMetadataEnvironment(overrides?: Partial<MetadataEnvironment>): MetadataEnvironment   // tools present, Icaros, no nfo is ours, no faststart
  ```
  Row order: all `WriteTags`, then per-video `WriteNfo`, then `tvshow.nfo` rows, then `SaveArtwork`.

- [ ] **Step 1: Types** — in `src/core/types.ts`:
  - `PlanAction` add `| 'WriteTags' | 'WriteNfo' | 'SaveArtwork'`; `PlanStatus` add `| 'Written'`; `RunMode` becomes `'Preview' | 'Apply' | 'Tag'`.
  - Add `import type { WindowsPropertyValues } from './metadata/windowsPropertyStore.ts'` and:
    ```ts
    export type PlanScope = 'organize' | 'tagInPlace'

    export interface MatroskaTagsPayload {
      kind: 'matroskaTags'
      segmentTitle: string
      tagsXml: string
      coverUrl: string | null
    }

    export interface Mp4PropertiesPayload {
      kind: 'mp4Properties'
      values: WindowsPropertyValues
      expectedTitle: string
    }

    export interface NfoPayload {
      kind: 'nfo'
      content: string
      videoPath: string | null
    }

    export interface ArtworkPayload {
      kind: 'artwork'
      url: string
      hidden: boolean
    }

    export type MetadataPayload = MatroskaTagsPayload | Mp4PropertiesPayload | NfoPayload | ArtworkPayload
    ```
  - `PlanRow` gains `payload?: MetadataPayload` (not written to CSV).
  - `src/tui/components/StatusBadge.tsx`: add `Written: 'green'` to `STATUS_COLORS`.

- [ ] **Step 2: Write the failing environment test** — `src/core/metadata/metadataEnvironment.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import { baseConfig } from '../testing/baseConfig.ts'
import { detectMetadataEnvironment, mkvPropertyHandlerFromRegQuery } from './metadataEnvironment.ts'

describe('mkvPropertyHandlerFromRegQuery', () => {
  test('recognizes the Icaros CLSID in any letter case', () => {
    const output =
      '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\...\\.mkv\r\n    (Default)    REG_SZ    {0c08e3bb-d10b-4cc9-b1b3-701f5be9d6ec}\r\n'
    expect(mkvPropertyHandlerFromRegQuery(output)).toBe('icaros')
  })

  test('treats any other handler as other', () => {
    expect(mkvPropertyHandlerFromRegQuery('(Default) REG_SZ {C591F150-4106-4141-B5C1-30B2101453BD}')).toBe('other')
  })
})

describe('detectMetadataEnvironment', () => {
  test('reports missing MKVToolNix for a wrong directory', async () => {
    const environment = await detectMetadataEnvironment(baseConfig({ mkvToolNixPath: 'C:\\definitely\\not\\here' }))
    expect(environment.mkvToolNixAvailable).toBe(false)
    expect(environment.isMoovBeforeMdat('C:\\definitely\\not\\here.mp4')).toBe(false)
    expect(environment.isPlexorgNfo('C:\\definitely\\not\\here.nfo')).toBe(false)
  })
})
```

- [ ] **Step 3: Implement** `src/core/metadata/metadataEnvironment.ts`:

```ts
import type { ResolvedConfig } from '../config.ts'
import { isPlexorgNfoFile } from './kodiNfo.ts'
import { isMkvToolNixAvailable, mkvToolNixPaths } from './mkvToolNix.ts'
import { readMp4AtomOrder } from './mp4Layout.ts'
import { runProcess } from './runProcess.ts'

export type MkvPropertyHandler = 'icaros' | 'other'

export interface MetadataEnvironment {
  mkvToolNixAvailable: boolean
  mkvPropertyHandler: MkvPropertyHandler
  isPlexorgNfo(path: string): boolean
  isMoovBeforeMdat(path: string): boolean
}

export const ICAROS_PROPERTY_HANDLER_CLSID = '{0C08E3BB-D10B-4CC9-B1B3-701F5BE9D6EC}'
const MKV_PROPERTY_HANDLER_KEY =
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\PropertySystem\\PropertyHandlers\\.mkv'

export function mkvPropertyHandlerFromRegQuery(output: string): MkvPropertyHandler {
  return output.toUpperCase().includes(ICAROS_PROPERTY_HANDLER_CLSID) ? 'icaros' : 'other'
}

async function detectMkvPropertyHandler(): Promise<MkvPropertyHandler> {
  try {
    const result = await runProcess('reg', ['query', MKV_PROPERTY_HANDLER_KEY, '/ve'])
    return result.exitCode === 0 ? mkvPropertyHandlerFromRegQuery(result.stdout) : 'other'
  } catch {
    // no reg.exe (non-Windows): the plan row then carries the "install Icaros" note
    return 'other'
  }
}

function isMoovBeforeMdat(path: string): boolean {
  try {
    return readMp4AtomOrder(path) === 'moovFirst'
  } catch {
    // unreadable here means the write itself fails at apply time with its own reason
    return false
  }
}

export async function detectMetadataEnvironment(config: ResolvedConfig): Promise<MetadataEnvironment> {
  return {
    mkvToolNixAvailable: isMkvToolNixAvailable(mkvToolNixPaths(config.mkvToolNixPath)),
    mkvPropertyHandler: await detectMkvPropertyHandler(),
    isPlexorgNfo: isPlexorgNfoFile,
    isMoovBeforeMdat,
  }
}
```

- [ ] **Step 4: Extend `src/core/testing/metadataFakes.ts`**:

```ts
import type { MetadataEnvironment } from '../metadata/metadataEnvironment.ts'

export function fakeMetadataEnvironment(overrides: Partial<MetadataEnvironment> = {}): MetadataEnvironment {
  return {
    mkvToolNixAvailable: true,
    mkvPropertyHandler: 'icaros',
    isPlexorgNfo: () => false,
    isMoovBeforeMdat: () => false,
    ...overrides,
  }
}
```

- [ ] **Step 5: Write the failing rows test** — `src/core/metadata/metadataRows.test.ts`:

```ts
import { describe, expect, test } from 'bun:test'
import type { ResolvedConfig } from '../config.ts'
import { baseConfig } from '../testing/baseConfig.ts'
import {
  fakeMetadataEnvironment,
  matrixMetadata,
  thronesEpisodeMetadata,
} from '../testing/metadataFakes.ts'
import type { MetadataEnvironment } from './metadataEnvironment.ts'
import { buildMetadataRows, type MetadataVideo } from './metadataRows.ts'

const allOutputs: Partial<ResolvedConfig> = {
  enableOnlineLookup: true,
  tmdbApiKey: 'key',
  writeFileTags: true,
  writeNfo: true,
  downloadArtwork: true,
  embedCoverArt: true,
}
const movieFolder = 'C:\\Library\\Movies\\The Matrix (1999)'
const showFolder = 'C:\\Library\\TV Shows\\Game of Thrones (2011)'

function movieVideo(extension = '.mkv', sizeBytes = 2 * 1024 ** 3): MetadataVideo {
  return {
    source: {
      fullPath: `C:\\Inbox\\The.Matrix.1999${extension}`,
      directoryName: 'C:\\Inbox',
      baseName: 'The.Matrix.1999',
      extension,
      sizeBytes,
    },
    targetPath: `${movieFolder}\\The Matrix (1999)${extension}`,
    showDirectory: null,
    mediaType: 'Movie',
    confidence: 'High',
    metadata: matrixMetadata(),
  }
}

function episodeVideo(season: number, episode: number): MetadataVideo {
  const code = `S0${season}E0${episode}`
  const metadata = thronesEpisodeMetadata(1)
  return {
    source: {
      fullPath: `C:\\Inbox\\GoT.${code}.mkv`,
      directoryName: 'C:\\Inbox',
      baseName: `GoT.${code}`,
      extension: '.mkv',
      sizeBytes: 1,
    },
    targetPath: `${showFolder}\\Season 0${season}\\Game of Thrones (2011) - ${code}.mkv`,
    showDirectory: showFolder,
    mediaType: 'TV',
    confidence: 'High',
    metadata: { ...metadata, season },
  }
}

function build(
  videos: MetadataVideo[],
  options: {
    config?: Partial<ResolvedConfig>
    environment?: Partial<MetadataEnvironment>
    existing?: string[]
    planned?: string[]
  } = {},
) {
  const existing = new Set((options.existing ?? []).map((path) => path.toLowerCase()))
  const plannedTargets = new Set((options.planned ?? []).map((path) => path.toLowerCase()))
  const rows = buildMetadataRows({
    videos,
    config: baseConfig({ ...allOutputs, ...options.config }),
    context: { runId: 'r1', timestamp: 't1', mode: 'Apply' },
    environment: fakeMetadataEnvironment(options.environment),
    destinationExists: (path) => existing.has(path.toLowerCase()),
    plannedTargets,
  })
  return { rows, plannedTargets }
}

describe('buildMetadataRows for a movie', () => {
  test('plans tags, NFO and artwork in that order', () => {
    const { rows } = build([movieVideo()])
    expect(rows.map((row) => [row.action, row.status, row.destination])).toEqual([
      ['WriteTags', 'Planned', `${movieFolder}\\The Matrix (1999).mkv`],
      ['WriteNfo', 'Planned', `${movieFolder}\\The Matrix (1999).nfo`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\poster.jpg`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\folder.jpg`],
      ['SaveArtwork', 'Planned', `${movieFolder}\\fanart.jpg`],
    ])
    expect(rows.every((row) => row.runId === 'r1' && row.mode === 'Apply' && row.mediaType === 'Movie')).toBe(true)
  })

  test('uses the video source for tags and NFO so excluding the video excludes them', () => {
    const { rows } = build([movieVideo()])
    expect(rows[0]?.source).toBe('C:\\Inbox\\The.Matrix.1999.mkv')
    expect(rows[1]?.source).toBe('C:\\Inbox\\The.Matrix.1999.mkv')
    expect(rows[2]?.source).toBe(movieFolder)
  })

  test('carries a Matroska payload with a w500 cover', () => {
    const payload = build([movieVideo()]).rows[0]?.payload
    expect(payload?.kind).toBe('matroskaTags')
    if (payload?.kind !== 'matroskaTags') return
    expect(payload.segmentTitle).toBe('The Matrix')
    expect(payload.tagsXml).toContain('<Name>DIRECTOR</Name>')
    expect(payload.coverUrl).toBe('https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg')
  })

  test('leaves the cover out when embedCoverArt is off', () => {
    const payload = build([movieVideo()], { config: { embedCoverArt: false } }).rows[0]?.payload
    expect(payload?.kind === 'matroskaTags' && payload.coverUrl).toBeNull()
  })

  test('needs review when MKVToolNix is missing', () => {
    const row = build([movieVideo()], { environment: { mkvToolNixAvailable: false } }).rows[0]
    expect(row?.status).toBe('NeedsReview')
    expect(row?.reason).toContain('winget install MoritzBunkus.MKVToolNix')
  })

  test('warns that Explorer shows only the title without Icaros', () => {
    const row = build([movieVideo()], { environment: { mkvPropertyHandler: 'other' } }).rows[0]
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Icaros')
  })

  test('carries MP4 property values and warns about a full rewrite of a faststart file', () => {
    const row = build([movieVideo('.mp4')], { environment: { isMoovBeforeMdat: () => true } }).rows[0]
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Windows prepíše celý súbor (2.0 GB)')
    expect(row?.payload?.kind === 'mp4Properties' && row.payload.values['System.Title']).toBe('The Matrix')
    expect(row?.payload?.kind === 'mp4Properties' && row.payload.expectedTitle).toBe('The Matrix')
  })

  test('does not mention a rewrite for an MP4 with mdat first', () => {
    expect(build([movieVideo('.m4v')]).rows[0]?.reason).not.toContain('prepíše')
  })

  test('writes no tags into formats without tag support but still writes the NFO', () => {
    const actions = build([movieVideo('.avi')]).rows.map((row) => row.action)
    expect(actions).not.toContain('WriteTags')
    expect(actions).toContain('WriteNfo')
  })

  test('skips each output that is switched off', () => {
    expect(build([movieVideo()], { config: { writeFileTags: false } }).rows.map((row) => row.action)).not.toContain('WriteTags')
    expect(build([movieVideo()], { config: { writeNfo: false } }).rows.map((row) => row.action)).not.toContain('WriteNfo')
    expect(build([movieVideo()], { config: { downloadArtwork: false } }).rows.map((row) => row.action)).not.toContain('SaveArtwork')
    expect(build([movieVideo()], { config: { writeFileTags: false, writeNfo: false, downloadArtwork: false } }).rows).toEqual([])
  })
})

describe('buildMetadataRows NFO and artwork safety', () => {
  const nfoPath = `${movieFolder}\\The Matrix (1999).nfo`

  test('conflicts with an NFO another row already plans', () => {
    const row = build([movieVideo()], { planned: [nfoPath] }).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.status).toBe('Conflict')
  })

  test('skips a foreign NFO', () => {
    const row = build([movieVideo()], { existing: [nfoPath] }).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.status).toBe('Skipped')
    expect(row?.reason).toContain('Cudzí')
  })

  test('refreshes an NFO plexorg wrote earlier', () => {
    const row = build([movieVideo()], { existing: [nfoPath], environment: { isPlexorgNfo: () => true } }).rows.find(
      (entry) => entry.action === 'WriteNfo',
    )
    expect(row?.status).toBe('Planned')
    expect(row?.reason).toContain('Obnoví')
  })

  test('skips artwork that already exists and records planned targets', () => {
    const { rows, plannedTargets } = build([movieVideo()], { existing: [`${movieFolder}\\poster.jpg`] })
    const poster = rows.find((row) => row.destination.endsWith('poster.jpg'))
    expect(poster?.status).toBe('Skipped')
    expect(plannedTargets.has(`${movieFolder}\\fanart.jpg`.toLowerCase())).toBe(true)
    expect(plannedTargets.has(nfoPath.toLowerCase())).toBe(true)
  })

  test('carries NFO content that points back at its video', () => {
    const row = build([movieVideo()]).rows.find((entry) => entry.action === 'WriteNfo')
    expect(row?.payload?.kind === 'nfo' && row.payload.videoPath).toBe(`${movieFolder}\\The Matrix (1999).mkv`)
    expect(row?.payload?.kind === 'nfo' && row.payload.content).toContain('<movie>')
  })
})

describe('buildMetadataRows for episodes', () => {
  const { rows } = build([episodeVideo(1, 1), episodeVideo(1, 2), episodeVideo(0, 1)])

  test('writes one tvshow.nfo per show with the show folder as source', () => {
    const showRows = rows.filter((row) => row.destination === `${showFolder}\\tvshow.nfo`)
    expect(showRows).toHaveLength(1)
    expect(showRows[0]?.source).toBe(showFolder)
    expect(showRows[0]?.payload?.kind === 'nfo' && showRows[0].payload.videoPath).toBeNull()
    expect(showRows[0]?.payload?.kind === 'nfo' && showRows[0].payload.content).toContain('<tvshow>')
  })

  test('writes one episode NFO per video', () => {
    expect(rows.filter((row) => row.action === 'WriteNfo' && row.destination.includes('Season'))).toHaveLength(3)
  })

  test('downloads show artwork once, with posters for the seasons present', () => {
    expect(rows.filter((row) => row.action === 'SaveArtwork').map((row) => row.destination)).toEqual([
      `${showFolder}\\poster.jpg`,
      `${showFolder}\\folder.jpg`,
      `${showFolder}\\fanart.jpg`,
      `${showFolder}\\season-specials-poster.jpg`,
      `${showFolder}\\season01-poster.jpg`,
    ])
  })

  test('orders tags before NFOs before artwork', () => {
    const actions = rows.map((row) => row.action)
    expect(actions.lastIndexOf('WriteTags')).toBeLessThan(actions.indexOf('WriteNfo'))
    expect(actions.lastIndexOf('WriteNfo')).toBeLessThan(actions.indexOf('SaveArtwork'))
  })

  test('writes no show-level rows when the show folder is unknown', () => {
    const video = { ...episodeVideo(1, 1), showDirectory: null }
    const destinations = build([video]).rows.map((row) => row.destination)
    expect(destinations.some((destination) => destination.endsWith('tvshow.nfo'))).toBe(false)
    expect(destinations.some((destination) => destination.endsWith('.jpg'))).toBe(false)
  })
})
```

- [ ] **Step 6: Run** `bun test src/core/metadata/metadataEnvironment.test.ts src/core/metadata/metadataRows.test.ts` — Expected: environment PASS after Step 3, rows FAIL (module missing).

- [ ] **Step 7: Implement** `src/core/metadata/metadataRows.ts`:

```ts
import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import type { SourceFile } from '../parseTvEpisode.ts'
import type { MetadataPayload, NfoPayload, PlanRow, RunMode } from '../types.ts'
import { coverImageUrl, movieArtworkTargets, showArtworkTargets, type ArtworkTarget } from './artwork.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { buildEpisodeNfo, buildMovieNfo, buildTvShowNfo, TVSHOW_NFO_FILE } from './kodiNfo.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'
import type { MediaMetadata, ShowMetadata } from './mediaMetadata.ts'
import type { MetadataEnvironment } from './metadataEnvironment.ts'
import { mp4PropertyValues } from './windowsPropertyStore.ts'

export interface MetadataVideo {
  source: SourceFile
  targetPath: string
  showDirectory: string | null
  mediaType: 'Movie' | 'TV'
  confidence: 'High' | 'Medium'
  metadata: MediaMetadata
}

export interface MetadataRowsInput {
  videos: MetadataVideo[]
  config: ResolvedConfig
  context: { runId: string; timestamp: string; mode: RunMode }
  environment: MetadataEnvironment
  destinationExists: (path: string) => boolean
  plannedTargets: Set<string>
}

type RowDraft = Omit<PlanRow, 'runId' | 'timestamp' | 'mode'> & { payload: MetadataPayload }

interface ArtworkFolder {
  directory: string
  video: MetadataVideo
  targets: ArtworkTarget[]
}

const MATROSKA_EXTENSIONS: ReadonlySet<string> = new Set(['.mkv'])
const MP4_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v'])
const BYTES_PER_GIGABYTE = 1024 ** 3

function tagRows(video: MetadataVideo, config: ResolvedConfig, environment: MetadataEnvironment): RowDraft[] {
  const extension = extname(video.targetPath).toLowerCase()
  const fields = buildExplorerFields(video.metadata)
  const base = {
    action: 'WriteTags' as const,
    mediaType: video.mediaType,
    source: video.source.fullPath,
    destination: video.targetPath,
    confidence: video.confidence,
  }

  if (MATROSKA_EXTENSIONS.has(extension)) {
    const payload: MetadataPayload = {
      kind: 'matroskaTags',
      segmentTitle: fields.title,
      tagsXml: buildMatroskaTagsXml(video.metadata, fields),
      coverUrl: config.embedCoverArt ? coverImageUrl(video.metadata) : null,
    }
    if (!environment.mkvToolNixAvailable) {
      return [
        {
          ...base,
          payload,
          status: 'NeedsReview',
          reason: `MKVToolNix sa nenašiel v ${config.mkvToolNixPath} (winget install MoritzBunkus.MKVToolNix).`,
        },
      ]
    }
    const icarosNote =
      environment.mkvPropertyHandler === 'icaros' ? '' : ' Explorer ukáže len Title — nainštaluj a aktivuj Icaros.'
    return [{ ...base, payload, status: 'Planned', reason: `Tagy do MKV: ${fields.title}.${icarosNote}` }]
  }

  if (MP4_EXTENSIONS.has(extension)) {
    const payload: MetadataPayload = {
      kind: 'mp4Properties',
      values: mp4PropertyValues(fields),
      expectedTitle: fields.title,
    }
    const rewriteNote = environment.isMoovBeforeMdat(video.source.fullPath)
      ? ` Windows prepíše celý súbor (${(video.source.sizeBytes / BYTES_PER_GIGABYTE).toFixed(1)} GB).`
      : ''
    return [{ ...base, payload, status: 'Planned', reason: `Tagy do MP4: ${fields.title}.${rewriteNote}` }]
  }

  return []
}

function nfoDraft(input: MetadataRowsInput, video: MetadataVideo, source: string, nfoPath: string, payload: NfoPayload): RowDraft {
  const base = {
    action: 'WriteNfo' as const,
    mediaType: video.mediaType,
    source,
    destination: nfoPath,
    confidence: video.confidence,
    payload,
  }
  const key = nfoPath.toLowerCase()
  if (input.plannedTargets.has(key)) {
    return { ...base, status: 'Conflict', reason: 'Cieľový .nfo plánuje iný riadok (napr. .nfo z release); nič sa neprepíše.' }
  }
  const exists = input.destinationExists(nfoPath)
  if (exists && !input.environment.isPlexorgNfo(nfoPath)) {
    return { ...base, status: 'Skipped', reason: 'Cudzí .nfo; neprepíše sa.' }
  }
  input.plannedTargets.add(key)
  return { ...base, status: 'Planned', reason: exists ? 'Obnoví .nfo od plexorg.' : 'Kodi/Plex NFO.' }
}

function nfoRows(input: MetadataRowsInput): RowDraft[] {
  const videoDrafts: RowDraft[] = []
  const shows = new Map<string, { directory: string; video: MetadataVideo; show: ShowMetadata }>()
  for (const video of input.videos) {
    const extension = extname(video.targetPath)
    const nfoPath = join(dirname(video.targetPath), `${basename(video.targetPath, extension)}.nfo`)
    const content = video.metadata.kind === 'movie' ? buildMovieNfo(video.metadata) : buildEpisodeNfo(video.metadata)
    videoDrafts.push(
      nfoDraft(input, video, video.source.fullPath, nfoPath, { kind: 'nfo', content, videoPath: video.targetPath }),
    )
    if (video.metadata.kind === 'episode' && video.showDirectory !== null) {
      const key = video.showDirectory.toLowerCase()
      if (!shows.has(key)) shows.set(key, { directory: video.showDirectory, video, show: video.metadata.show })
    }
  }
  const showDrafts = [...shows.values()].map(({ directory, video, show }) =>
    nfoDraft(input, video, directory, join(directory, TVSHOW_NFO_FILE), {
      kind: 'nfo',
      content: buildTvShowNfo(show),
      videoPath: null,
    }),
  )
  return [...videoDrafts, ...showDrafts]
}

function artworkFolders(videos: MetadataVideo[]): ArtworkFolder[] {
  const seasonsByShow = new Map<string, number[]>()
  for (const video of videos) {
    if (video.metadata.kind !== 'episode' || video.showDirectory === null) continue
    const key = video.showDirectory.toLowerCase()
    seasonsByShow.set(key, [...(seasonsByShow.get(key) ?? []), video.metadata.season])
  }

  const folders = new Map<string, ArtworkFolder>()
  for (const video of videos) {
    if (video.metadata.kind === 'movie') {
      const directory = dirname(video.targetPath)
      const key = directory.toLowerCase()
      if (!folders.has(key)) folders.set(key, { directory, video, targets: movieArtworkTargets(video.metadata) })
    } else if (video.showDirectory !== null) {
      const key = video.showDirectory.toLowerCase()
      if (!folders.has(key)) {
        const targets = showArtworkTargets(video.metadata.show, seasonsByShow.get(key) ?? [])
        folders.set(key, { directory: video.showDirectory, video, targets })
      }
    }
  }
  return [...folders.values()]
}

function artworkRows(input: MetadataRowsInput): RowDraft[] {
  return artworkFolders(input.videos).flatMap(({ directory, video, targets }) =>
    targets.map((target): RowDraft => {
      const destination = join(directory, target.fileName)
      const key = destination.toLowerCase()
      const base = {
        action: 'SaveArtwork' as const,
        mediaType: video.mediaType,
        source: directory,
        destination,
        confidence: video.confidence,
        payload: { kind: 'artwork' as const, url: target.url, hidden: target.hidden },
      }
      if (input.plannedTargets.has(key) || input.destinationExists(destination)) {
        return { ...base, status: 'Skipped', reason: 'Už existuje.' }
      }
      input.plannedTargets.add(key)
      return { ...base, status: 'Planned', reason: `Obrázok z TMDb: ${target.fileName}` }
    }),
  )
}

export function buildMetadataRows(input: MetadataRowsInput): PlanRow[] {
  const { videos, config, context, environment } = input
  const drafts: RowDraft[] = [
    ...(config.writeFileTags ? videos.flatMap((video) => tagRows(video, config, environment)) : []),
    ...(config.writeNfo ? nfoRows(input) : []),
    ...(config.downloadArtwork ? artworkRows(input) : []),
  ]
  return drafts.map((draft) => ({ ...context, ...draft }))
}
```

- [ ] **Step 8: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/core/types.ts src/tui/components/StatusBadge.tsx src/core/testing/metadataFakes.ts src/core/metadata/metadataEnvironment.ts src/core/metadata/metadataEnvironment.test.ts src/core/metadata/metadataRows.ts src/core/metadata/metadataRows.test.ts
git commit -m "feat: plan metadata tag, NFO and artwork rows"
```

---

### Task 12: Metadata rows in computePlan, tag scope and buildTagPlan

**Files:**
- Modify: `src/core/planBuilder.ts`, `src/core/planBuilder.test.ts`

**Interfaces:**
- Consumes: `buildMetadataRows`, `MetadataVideo`, `MetadataEnvironment`, `detectMetadataEnvironment`, `metadataOutputsEnabled`, `PlanScope`, `TmdbMatch`, `fakeMetadataEnvironment`, `matrixMetadata`, `thronesEpisodeMetadata`, `fakeTmdbClient`, `fakeTmdbCache`.
- Produces:
  ```ts
  interface ComputePlanInput {
    allFiles: SourceFile[]; config: ResolvedConfig; runId: string; timestamp: string; mode: RunMode
    destinationExists: (path: string) => boolean
    scope: PlanScope                                   // required: a wrong scope moves files
    tmdbMatches?: Map<string, TmdbMatch>
    metadataEnvironment?: MetadataEnvironment          // absent → no metadata rows
  }
  interface BuildPlanOptions { onProgress?: (progress: EnrichmentProgress) => void; client?: TmdbClient; cache?: TmdbCache; metadataEnvironment?: MetadataEnvironment }
  function buildPlan(config, runId, timestamp, mode, options?): Promise<PlanRow[]>             // scope 'organize'
  function buildTagPlan(config: ResolvedConfig, runId: string, timestamp: string, options?: BuildPlanOptions): Promise<PlanRow[]>   // mode 'Tag', scope 'tagInPlace'
  ```
  `tagInPlace` rules: no moves, no sidecars, `moveUnmatched` ignored; a parsed video whose organize target equals its path → `None`/`AlreadyCorrect`; otherwise → `Review`/`NeedsReview` with reason `Podľa Plex/TMDb by cieľ bol <path>; spusti apply.` and `destination` = organize target; metadata rows always use the current path; show folder = first path segment under `config.sourcePath`.

- [ ] **Step 1: Update the test helper** — in `planBuilder.test.ts` the `run` helper passes `scope: 'organize'` before `...input`.

- [ ] **Step 2: Write failing tests** — append to `planBuilder.test.ts` (imports: `fakeMetadataEnvironment`, `matrixMetadata`, `thronesEpisodeMetadata` from `./testing/metadataFakes.ts`; `buildTagPlan` from `./planBuilder.ts`; `loadJsonFixture`; the three schemas):

```ts
describe('computePlan metadata rows', () => {
  const metadataConfig = baseConfig({
    enableOnlineLookup: true,
    tmdbApiKey: 'key',
    writeFileTags: true,
    writeNfo: true,
    downloadArtwork: true,
  })
  const matrixFile = sourceFile({ fullPath: 'C:\\Inbox\\The.Matrix.1999.mkv', baseName: 'The.Matrix.1999' })
  const matrixMatch = (): Map<string, TmdbMatch> =>
    new Map([['c:\\inbox|the.matrix.1999', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]])

  test('adds metadata rows after the move, targeting the moved file', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.map((row) => row.action)).toEqual(['Move', 'WriteTags', 'WriteNfo', 'SaveArtwork', 'SaveArtwork', 'SaveArtwork'])
    expect(rows[1]?.destination).toBe(rows[0]?.destination)
    expect(rows[1]?.source).toBe(matrixFile.fullPath)
    expect(rows[2]?.destination).toBe('C:\\Library\\Movies\\The Matrix (1999)\\The Matrix (1999).nfo')
  })

  test('adds no metadata rows without a metadata environment', () => {
    const rows = run({ allFiles: [matrixFile], config: metadataConfig, tmdbMatches: matrixMatch() })
    expect(rows.map((row) => row.action)).toEqual(['Move'])
  })

  test('notes missing metadata on the move row', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: new Map([['c:\\inbox|the.matrix.1999', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: null }]]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.reason).toContain('Metadáta z TMDb nedostupné.')
  })

  test('writes nothing for a conflicting video', () => {
    const rows = run({
      allFiles: [matrixFile],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
      destinationExists: (path) => path.endsWith('.mkv'),
    })
    expect(rows.map((row) => row.action)).toEqual(['Move'])
    expect(rows[0]?.status).toBe('Conflict')
  })

  test('writes nothing for a movie extra', () => {
    const trailer = sourceFile({
      fullPath: 'C:\\Inbox\\The.Matrix.1999-trailer.mkv',
      baseName: 'The.Matrix.1999-trailer',
    })
    const rows = run({
      allFiles: [trailer],
      config: metadataConfig,
      tmdbMatches: new Map([['c:\\inbox|the.matrix.1999-trailer', { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.every((row) => row.action === 'Move')).toBe(true)
  })

  test('conflicts with a release NFO moved as a sidecar', () => {
    const releaseNfo = sourceFile({
      fullPath: 'C:\\Inbox\\The.Matrix.1999.nfo',
      baseName: 'The.Matrix.1999',
      extension: '.nfo',
    })
    const rows = run({
      allFiles: [matrixFile, releaseNfo],
      config: metadataConfig,
      tmdbMatches: matrixMatch(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.find((row) => row.action === 'MoveSidecar')?.status).toBe('Planned')
    expect(rows.find((row) => row.action === 'WriteNfo')?.status).toBe('Conflict')
  })
})

describe('computePlan tagInPlace scope', () => {
  const moviesRoot = 'C:\\Library\\Movies'
  const showsRoot = 'C:\\Library\\TV Shows'
  const tagConfig = (sourcePath: string, contentType: 'Movies' | 'TV') =>
    baseConfig({
      sourcePath,
      contentType,
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      moveUnmatched: true,
      unmatchedPath: 'C:\\Library\\_Review',
    })
  const organizedMovie = sourceFile({
    fullPath: `${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).mkv`,
    directoryName: `${moviesRoot}\\The Matrix (1999)`,
    baseName: 'The Matrix (1999)',
  })
  const movieMatch = (baseName: string, directory: string): Map<string, TmdbMatch> =>
    new Map([[`${directory}|${baseName}`.toLowerCase(), { kind: 'movie', title: 'The Matrix', year: 1999, metadata: matrixMetadata() }]])

  test('keeps an organized movie in place and writes metadata next to it', () => {
    const rows = run({
      allFiles: [organizedMovie],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
      mode: 'Tag',
      tmdbMatches: movieMatch(organizedMovie.baseName, organizedMovie.directoryName),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.map((row) => [row.action, row.status])).toEqual([
      ['None', 'AlreadyCorrect'],
      ['WriteNfo', 'Planned'],
    ])
    expect(rows[1]?.destination).toBe(`${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).nfo`)
    expect(rows[1]?.mode).toBe('Tag')
  })

  test('flags a misnamed file for review but still tags it where it is', () => {
    const misnamed = sourceFile({
      fullPath: `${moviesRoot}\\matrix\\The.Matrix.1999.mkv`,
      directoryName: `${moviesRoot}\\matrix`,
      baseName: 'The.Matrix.1999',
    })
    const rows = run({
      allFiles: [misnamed],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
      tmdbMatches: movieMatch(misnamed.baseName, misnamed.directoryName),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows[0]).toMatchObject({ action: 'Review', status: 'NeedsReview' })
    expect(rows[0]?.destination).toBe(`${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).mkv`)
    expect(rows[0]?.reason).toContain('spusti apply')
    expect(rows[1]?.destination).toBe(`${moviesRoot}\\matrix\\The.Matrix.1999.nfo`)
    expect(rows.some((row) => row.action === 'Move')).toBe(false)
  })

  test('plans no sidecars and does not move unmatched files', () => {
    const subtitle = sourceFile({
      fullPath: `${moviesRoot}\\The Matrix (1999)\\The Matrix (1999).en.srt`,
      directoryName: `${moviesRoot}\\The Matrix (1999)`,
      baseName: 'The Matrix (1999).en',
      extension: '.srt',
    })
    const unknown = sourceFile({
      fullPath: `${moviesRoot}\\random.mkv`,
      directoryName: moviesRoot,
      baseName: 'random',
    })
    const rows = run({
      allFiles: [organizedMovie, subtitle, unknown],
      config: tagConfig(moviesRoot, 'Movies'),
      scope: 'tagInPlace',
    })
    expect(rows.some((row) => row.action === 'MoveSidecar')).toBe(false)
    expect(rows.find((row) => row.source === unknown.fullPath)).toMatchObject({ action: 'Review', destination: '' })
  })

  test('finds the show folder under the TV library root', () => {
    const episodePath = `${showsRoot}\\Game of Thrones (2011)\\Season 01\\Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv`
    const episode = sourceFile({
      fullPath: episodePath,
      directoryName: `${showsRoot}\\Game of Thrones (2011)\\Season 01`,
      baseName: 'Game of Thrones (2011) - S01E01 - Winter Is Coming',
    })
    const rows = run({
      allFiles: [episode],
      config: tagConfig(showsRoot, 'TV'),
      scope: 'tagInPlace',
      tmdbMatches: new Map([
        [
          `${episode.directoryName}|${episode.baseName}`.toLowerCase(),
          { kind: 'tv', title: 'Game of Thrones', year: 2011, episodeTitle: 'Winter Is Coming', metadata: thronesEpisodeMetadata(1) },
        ],
      ]),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows[0]).toMatchObject({ action: 'None', status: 'AlreadyCorrect' })
    expect(rows.map((row) => row.destination)).toContain(`${showsRoot}\\Game of Thrones (2011)\\tvshow.nfo`)
  })
})

describe('buildTagPlan', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-tagplan-'))
    await mkdir(join(dir, 'Movies', 'The Matrix (1999)'), { recursive: true })
    await mkdir(join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01'), { recursive: true })
    await writeFile(join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).mkv'), '')
    await writeFile(
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.mkv'),
      '',
    )
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('tags both libraries in place', async () => {
    const config = baseConfig({
      sourcePath: join(dir, 'inbox-not-used'),
      moviesPath: join(dir, 'Movies'),
      tvShowsPath: join(dir, 'TV Shows'),
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      minimumVideoSizeMB: 0,
    })
    const client = fakeTmdbClient({
      searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
      searchTv: async () => [{ id: 1399, name: 'Game of Thrones', firstAirYear: 2011 }],
      getTvDetails: async () => TmdbTvDetailsSchema.parse(loadJsonFixture('tmdb-tv-1399.json')),
      getSeason: async () => TmdbSeasonSchema.parse(loadJsonFixture('tmdb-season-1399-1.json')),
    })
    const rows = await buildTagPlan(config, 'r1', 't1', {
      client,
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.every((row) => row.mode === 'Tag')).toBe(true)
    expect(rows.some((row) => row.action === 'Move')).toBe(false)
    const nfoTargets = rows.filter((row) => row.action === 'WriteNfo').map((row) => row.destination)
    expect(nfoTargets).toEqual([
      join(dir, 'Movies', 'The Matrix (1999)', 'The Matrix (1999).nfo'),
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'Season 01', 'Game of Thrones (2011) - S01E01 - Winter Is Coming.nfo'),
      join(dir, 'TV Shows', 'Game of Thrones (2011)', 'tvshow.nfo'),
    ])
  })

  test('skips a library folder that does not exist', async () => {
    const config = baseConfig({
      moviesPath: join(dir, 'Movies'),
      tvShowsPath: join(dir, 'Missing'),
      enableOnlineLookup: true,
      tmdbApiKey: 'key',
      writeNfo: true,
      minimumVideoSizeMB: 0,
    })
    const rows = await buildTagPlan(config, 'r1', 't1', {
      client: fakeTmdbClient(),
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.every((row) => row.source.startsWith(join(dir, 'Movies')))).toBe(true)
  })
})

describe('buildPlan metadata', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-buildplan-metadata-'))
    await writeFile(join(dir, 'The.Matrix.1999.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('plans metadata rows when an output is enabled', async () => {
    const config = baseConfig({ sourcePath: dir, enableOnlineLookup: true, tmdbApiKey: 'key', writeNfo: true, minimumVideoSizeMB: 0 })
    const client = fakeTmdbClient({
      searchMovie: async () => [{ id: 603, title: 'The Matrix', releaseYear: 1999 }],
      getMovieDetails: async () => TmdbMovieDetailsSchema.parse(loadJsonFixture('tmdb-movie-603.json')),
    })
    const rows = await buildPlan(config, 'r1', 't1', 'Apply', {
      client,
      cache: fakeTmdbCache(),
      metadataEnvironment: fakeMetadataEnvironment(),
    })
    expect(rows.map((row) => row.action)).toEqual(['Move', 'WriteNfo'])
  })
})
```

The `The Matrix (1999).mkv` in-place test depends on `parseMovie` producing exactly `The Matrix (1999)` for that file name; if the parser appends a quality tag or otherwise differs, keep the test and fix the fixture file name to one that round-trips (check with a quick `computePlan` in `organize` scope on the same name), not the parser.

- [ ] **Step 3: Run** `bun test src/core/planBuilder.test.ts` — Expected: FAIL (`scope`, `metadataEnvironment`, `buildTagPlan` missing).

- [ ] **Step 4: Implement in `src/core/planBuilder.ts`**
  - Imports: `isAbsolute`, `relative`, `sep` from `node:path`; `metadataOutputsEnabled` from `./config.ts`; `buildMetadataRows`, `type MetadataVideo` from `./metadata/metadataRows.ts`; `detectMetadataEnvironment`, `type MetadataEnvironment` from `./metadata/metadataEnvironment.ts`; `type MediaMetadata` from `./metadata/mediaMetadata.ts`; `type PlanScope` from `./types.ts`.
  - `MappingEntry` gains `metadata: MediaMetadata | null` and `showDirectory: string | null`.
  - `ComputePlanInput` gains `scope: PlanScope` and `metadataEnvironment?: MetadataEnvironment`.
  - Helpers:
    ```ts
    const METADATA_MISSING_NOTE = 'Metadáta z TMDb nedostupné.'

    function joinReason(...parts: string[]): string {
      return parts.filter((part) => part !== '').join(' ')
    }

    function showDirectoryInLibrary(file: SourceFile, libraryRoot: string): string | null {
      const relativeDirectory = relative(libraryRoot, file.directoryName)
      if (relativeDirectory === '' || relativeDirectory.startsWith('..') || isAbsolute(relativeDirectory)) return null
      const [first] = relativeDirectory.split(sep)
      return first ? join(libraryRoot, first) : null
    }
    ```
  - In the unparsed branch use `const moveUnmatched = scope === 'organize' && config.moveUnmatched` in place of `config.moveUnmatched`.
  - After `parsed` is known (before the existing `targetDirectory` logic), compute:
    ```ts
        const metadata = match?.metadata ?? null
        const metadataNote =
          metadataEnvironment !== undefined && parsed.mediaType !== 'MovieExtra' && metadata === null
            ? METADATA_MISSING_NOTE
            : ''
        const organizeShowDirectory = parsed.mediaType === 'TV' ? join(config.tvShowsPath, parsed.folderName) : null
    ```
    and right after `targetPath` is computed, the tag branch:
    ```ts
        if (scope === 'tagInPlace') {
          const inPlace = samePath(file.fullPath, targetPath)
          plan.push({
            runId, timestamp, mode,
            action: inPlace ? 'None' : 'Review',
            mediaType: parsed.mediaType,
            source: file.fullPath,
            destination: inPlace ? file.fullPath : targetPath,
            status: inPlace ? 'AlreadyCorrect' : 'NeedsReview',
            confidence: parsed.confidence,
            reason: inPlace
              ? joinReason(parsed.warning, metadataNote)
              : joinReason(`Podľa Plex/TMDb by cieľ bol ${targetPath}; spusti apply.`, metadataNote),
          })
          mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
            original: file,
            targetPath: file.fullPath,
            targetDirectory: file.directoryName,
            targetBaseName: file.baseName,
            mediaType: parsed.mediaType,
            confidence: parsed.confidence,
            metadata,
            showDirectory: parsed.mediaType === 'TV' ? showDirectoryInLibrary(file, config.sourcePath) : null,
          })
          continue
        }
    ```
  - In the existing `AlreadyCorrect` and `Planned` pushes use `reason: joinReason(parsed.warning, metadataNote)`; both `mapping.set` calls add `metadata, showDirectory: organizeShowDirectory`.
  - The sidecar block condition becomes `if (scope === 'organize' && config.includeSidecars)`.
  - Before `return plan`:
    ```ts
      if (metadataEnvironment) {
        const videos: MetadataVideo[] = []
        for (const media of mapping.values()) {
          if (media.metadata === null || media.mediaType === 'MovieExtra') continue
          videos.push({
            source: media.original,
            targetPath: media.targetPath,
            showDirectory: media.showDirectory,
            mediaType: media.mediaType,
            confidence: media.confidence,
            metadata: media.metadata,
          })
        }
        plan.push(
          ...buildMetadataRows({
            videos,
            config,
            context: { runId, timestamp, mode },
            environment: metadataEnvironment,
            destinationExists,
            plannedTargets,
          }),
        )
      }
    ```
  - Replace `BuildPlanOptions`, `buildPlan` and add `buildTagPlan`:
    ```ts
    export interface BuildPlanOptions {
      onProgress?: (progress: EnrichmentProgress) => void
      client?: TmdbClient
      cache?: TmdbCache
      metadataEnvironment?: MetadataEnvironment
    }

    interface TmdbLookup {
      match(files: SourceFile[], config: ResolvedConfig): Promise<Map<string, TmdbMatch>>
      finish(): Promise<void>
      metadataEnvironment: MetadataEnvironment | undefined
    }

    async function openTmdbLookup(config: ResolvedConfig, options: BuildPlanOptions): Promise<TmdbLookup | null> {
      if (!config.enableOnlineLookup || config.tmdbApiKey === '') return null
      const client = options.client ?? createTmdbClient(config.tmdbApiKey)
      const cache = options.cache ?? (await loadTmdbCache(config.tmdbCachePath))
      const metadataEnvironment = metadataOutputsEnabled(config)
        ? (options.metadataEnvironment ?? (await detectMetadataEnvironment(config)))
        : undefined
      return {
        match: (files, passConfig) => matchFilesOnTmdb(files, passConfig, client, cache, options.onProgress),
        finish: () => cache.save(),
        metadataEnvironment,
      }
    }

    export async function buildPlan(
      config: ResolvedConfig,
      runId: string,
      timestamp: string,
      mode: RunMode,
      options: BuildPlanOptions = {},
    ): Promise<PlanRow[]> {
      const allFiles = await scanSourceFiles(config.sourcePath)
      const lookup = await openTmdbLookup(config, options)
      const tmdbMatches = lookup ? await lookup.match(allFiles, config) : undefined
      await lookup?.finish()
      return computePlan({
        allFiles, config, runId, timestamp, mode,
        destinationExists: existsSync,
        scope: 'organize',
        tmdbMatches,
        metadataEnvironment: lookup?.metadataEnvironment,
      })
    }

    export async function buildTagPlan(
      config: ResolvedConfig,
      runId: string,
      timestamp: string,
      options: BuildPlanOptions = {},
    ): Promise<PlanRow[]> {
      const lookup = await openTmdbLookup(config, options)
      const passes: Array<{ sourcePath: string; contentType: ResolvedConfig['contentType'] }> = [
        { sourcePath: config.moviesPath, contentType: 'Movies' },
        { sourcePath: config.tvShowsPath, contentType: 'TV' },
      ]
      const rows: PlanRow[] = []
      for (const pass of passes) {
        if (!existsSync(pass.sourcePath)) continue
        const passConfig: ResolvedConfig = { ...config, ...pass }
        const allFiles = await scanSourceFiles(pass.sourcePath)
        const tmdbMatches = lookup ? await lookup.match(allFiles, passConfig) : undefined
        rows.push(
          ...computePlan({
            allFiles,
            config: passConfig,
            runId,
            timestamp,
            mode: 'Tag',
            destinationExists: existsSync,
            scope: 'tagInPlace',
            tmdbMatches,
            metadataEnvironment: lookup?.metadataEnvironment,
          }),
        )
      }
      await lookup?.finish()
      return rows
    }
    ```
  - `src/tui/screens/TmdbLookupProgress.tsx` still calls `buildPlan` — unchanged signature, nothing to do here.

- [ ] **Step 5: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/planBuilder.ts src/core/planBuilder.test.ts
git commit -m "feat: plan metadata rows and add in-place tag planning"
```

---

### Task 13: Metadata writer and apply dispatch

**Files:**
- Create: `src/core/metadata/metadataWriter.ts`, `src/core/metadata/metadataWriter.test.ts`
- Modify: `src/core/applyPlan.ts`, `src/core/applyPlan.test.ts`

**Interfaces:**
- Consumes: payload types, `embedCover`, `writeTags`, `mkvToolNixPaths`, `openWindowsPropertySession`, `downloadImage`, `saveNewFile`, `hideFile`, `ArtworkExistsError`, `isPlexorgNfoFile`, `pathExists`.
- Produces:
  ```ts
  interface WriteOutcome { status: Extract<PlanStatus, 'Written' | 'Failed' | 'Conflict'>; reason: string }
  interface MetadataWriter {
    writeMatroskaTags(videoPath: string, payload: MatroskaTagsPayload): Promise<WriteOutcome>
    writeMp4Properties(videoPath: string, payload: Mp4PropertiesPayload): Promise<WriteOutcome>
    writeNfo(nfoPath: string, content: string): Promise<WriteOutcome>
    saveArtwork(imagePath: string, payload: ArtworkPayload): Promise<WriteOutcome>
    dispose(): Promise<void>
  }
  function createMetadataWriter(config: ResolvedConfig): MetadataWriter   // lazy: no process, temp dir or download until first use
  // applyPlan.ts
  function applyPlanRow(row: PlanRow, writer: MetadataWriter): Promise<PlanRow>
  function applyPlan(plan: PlanRow[], writer: MetadataWriter): Promise<PlanRow[]>
  ```
  A successful write keeps the planned `reason` unless the writer reports a warning, which replaces it.

- [ ] **Step 1: Write the failing writer test** — `src/core/metadata/metadataWriter.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseConfig } from '../testing/baseConfig.ts'
import { matrixMetadata } from '../testing/metadataFakes.ts'
import { buildMovieNfo } from './kodiNfo.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'

const originalFetch = globalThis.fetch
let dir: string
let writer: MetadataWriter
let fetchedUrls: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-writer-'))
  writer = createMetadataWriter(baseConfig({ mkvToolNixPath: join(dir, 'no-mkvtoolnix') }))
  fetchedUrls = []
  globalThis.fetch = (async (url: string) => {
    fetchedUrls.push(String(url))
    return String(url).includes('broken')
      ? new Response('fail', { status: 500 })
      : new Response(new Uint8Array([7, 7, 7]), { status: 200 })
  }) as unknown as typeof fetch
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  await writer.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('writeNfo', () => {
  test('writes a new NFO', async () => {
    const target = join(dir, 'movie.nfo')
    expect(await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).toEqual({ status: 'Written', reason: '' })
    expect(await readFile(target, 'utf8')).toContain('<movie>')
  })

  test('replaces an NFO plexorg wrote earlier', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, buildMovieNfo({ ...matrixMetadata(), title: 'Old' }), 'utf8')
    expect((await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).status).toBe('Written')
    expect(await readFile(target, 'utf8')).toContain('<title>The Matrix</title>')
  })

  test('refuses to replace a foreign NFO', async () => {
    const target = join(dir, 'movie.nfo')
    await writeFile(target, 'scene release info', 'utf8')
    expect((await writer.writeNfo(target, buildMovieNfo(matrixMetadata()))).status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('scene release info')
  })

  test('fails when the folder is gone', async () => {
    const outcome = await writer.writeNfo(join(dir, 'missing', 'movie.nfo'), 'x')
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).not.toBe('')
  })
})

describe('saveArtwork', () => {
  test('downloads an image once per URL within a run', async () => {
    const url = 'https://image.tmdb.org/t/p/original/poster.jpg'
    expect((await writer.saveArtwork(join(dir, 'poster.jpg'), { kind: 'artwork', url, hidden: false })).status).toBe('Written')
    expect((await writer.saveArtwork(join(dir, 'other', 'poster.jpg'), { kind: 'artwork', url, hidden: false })).status).toBe('Failed')
    expect((await writer.saveArtwork(join(dir, 'fanart.jpg'), { kind: 'artwork', url, hidden: false })).status).toBe('Written')
    expect(fetchedUrls).toEqual([url])
    expect([...(await readFile(join(dir, 'fanart.jpg')))]).toEqual([7, 7, 7])
  })

  test('never overwrites an existing image', async () => {
    const target = join(dir, 'poster.jpg')
    await writeFile(target, 'mine')
    const outcome = await writer.saveArtwork(target, { kind: 'artwork', url: 'https://image.tmdb.org/t/p/original/a.jpg', hidden: false })
    expect(outcome.status).toBe('Conflict')
    expect(await readFile(target, 'utf8')).toBe('mine')
    expect(fetchedUrls).toEqual([])
  })

  test('reports a failed download and retries it on the next row', async () => {
    const url = 'https://image.tmdb.org/t/p/original/broken.jpg'
    expect((await writer.saveArtwork(join(dir, 'a.jpg'), { kind: 'artwork', url, hidden: false })).reason).toContain('HTTP 500')
    await writer.saveArtwork(join(dir, 'b.jpg'), { kind: 'artwork', url, hidden: false })
    expect(fetchedUrls).toEqual([url, url])
    expect(existsSync(join(dir, 'a.jpg'))).toBe(false)
  })

  test.skipIf(process.platform !== 'win32')('hides folder.jpg', async () => {
    const target = join(dir, 'folder.jpg')
    const outcome = await writer.saveArtwork(target, { kind: 'artwork', url: 'https://image.tmdb.org/t/p/original/p.jpg', hidden: true })
    expect(outcome.status).toBe('Written')
    expect(await readdir(dir)).toContain('folder.jpg')
  })
})

describe('writeMatroskaTags', () => {
  test('fails with a reason when MKVToolNix cannot run', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'not really a video')
    const outcome = await writer.writeMatroskaTags(video, {
      kind: 'matroskaTags',
      segmentTitle: 'The Matrix',
      tagsXml: '<Tags></Tags>',
      coverUrl: null,
    })
    expect(outcome.status).toBe('Failed')
    expect(outcome.reason).not.toBe('')
  })
})

describe('dispose', () => {
  test('is safe when nothing was written', async () => {
    const unused = createMetadataWriter(baseConfig())
    await expect(unused.dispose()).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/metadataWriter.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement** `src/core/metadata/metadataWriter.ts`:

```ts
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig } from '../config.ts'
import type { ArtworkPayload, MatroskaTagsPayload, Mp4PropertiesPayload, PlanStatus } from '../types.ts'
import { ArtworkExistsError, downloadImage, hideFile, saveNewFile } from './artwork.ts'
import { isPlexorgNfoFile } from './kodiNfo.ts'
import { embedCover, mkvToolNixPaths, writeTags } from './mkvToolNix.ts'
import { openWindowsPropertySession, type WindowsPropertySession } from './windowsPropertyStore.ts'

export interface WriteOutcome {
  status: Extract<PlanStatus, 'Written' | 'Failed' | 'Conflict'>
  reason: string
}

export interface MetadataWriter {
  writeMatroskaTags(videoPath: string, payload: MatroskaTagsPayload): Promise<WriteOutcome>
  writeMp4Properties(videoPath: string, payload: Mp4PropertiesPayload): Promise<WriteOutcome>
  writeNfo(nfoPath: string, content: string): Promise<WriteOutcome>
  saveArtwork(imagePath: string, payload: ArtworkPayload): Promise<WriteOutcome>
  dispose(): Promise<void>
}

const EXISTING_TARGET_REASON = 'Cieľ vznikol počas behu; nič sa neprepísalo.'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function written(...warnings: string[]): WriteOutcome {
  return { status: 'Written', reason: warnings.filter((warning) => warning !== '').join(' ') }
}

function failed(reason: string): WriteOutcome {
  return { status: 'Failed', reason }
}

export function createMetadataWriter(config: ResolvedConfig): MetadataWriter {
  const tools = mkvToolNixPaths(config.mkvToolNixPath)
  const downloads = new Map<string, Promise<string>>()
  let workDirectory: Promise<string> | null = null
  let session: Promise<WindowsPropertySession> | null = null
  let fileCounter = 0

  function getWorkDirectory(): Promise<string> {
    workDirectory ??= mkdtemp(join(tmpdir(), 'plexorg-metadata-'))
    return workDirectory
  }

  function getSession(): Promise<WindowsPropertySession> {
    session ??= getWorkDirectory().then(openWindowsPropertySession)
    return session
  }

  async function nextWorkFile(extension: string): Promise<string> {
    fileCounter += 1
    return join(await getWorkDirectory(), `file-${fileCounter}${extension}`)
  }

  function downloadOnce(url: string): Promise<string> {
    const existing = downloads.get(url)
    if (existing) return existing
    const pending = (async () => {
      const path = await nextWorkFile('.jpg')
      await writeFile(path, await downloadImage(url))
      return path
    })()
    downloads.set(url, pending)
    pending.catch(() => downloads.delete(url))
    return pending
  }

  async function verifyTitle(videoPath: string, expectedTitle: string): Promise<string> {
    try {
      const values = await (await getSession()).read(videoPath, ['System.Title'])
      const actual = values['System.Title'] ?? ''
      return actual === expectedTitle ? '' : `Explorer tagy nevidí (prečítané: "${actual}").`
    } catch (error) {
      return `Overenie cez Explorer zlyhalo: ${errorMessage(error)}`
    }
  }

  return {
    async writeMatroskaTags(videoPath, payload) {
      try {
        let coverWarning = ''
        if (payload.coverUrl !== null) {
          const cover = await embedCover(tools, videoPath, await downloadOnce(payload.coverUrl))
          if (!cover.ok) return failed(cover.error)
          coverWarning = cover.warning
        }
        const tagsPath = await nextWorkFile('.xml')
        await writeFile(tagsPath, payload.tagsXml, 'utf8')
        const tags = await writeTags(tools, videoPath, payload.segmentTitle, tagsPath)
        if (!tags.ok) return failed(tags.error)
        return written(coverWarning, tags.warning, await verifyTitle(videoPath, payload.segmentTitle))
      } catch (error) {
        return failed(`Zápis MKV tagov zlyhal: ${errorMessage(error)}`)
      }
    },

    async writeMp4Properties(videoPath, payload) {
      try {
        await (await getSession()).write(videoPath, payload.values)
      } catch (error) {
        return failed(`Zápis MP4 vlastností zlyhal: ${errorMessage(error)}`)
      }
      return written(await verifyTitle(videoPath, payload.expectedTitle))
    },

    async writeNfo(nfoPath, content) {
      if (existsSync(nfoPath) && !isPlexorgNfoFile(nfoPath)) {
        return { status: 'Conflict', reason: 'Cudzí .nfo vznikol počas behu; nič sa neprepísalo.' }
      }
      try {
        await writeFile(nfoPath, content, 'utf8')
        return written()
      } catch (error) {
        return failed(errorMessage(error))
      }
    },

    async saveArtwork(imagePath, payload) {
      if (existsSync(imagePath)) return { status: 'Conflict', reason: EXISTING_TARGET_REASON }
      try {
        const downloaded = await downloadOnce(payload.url)
        await saveNewFile(imagePath, new Uint8Array(await readFile(downloaded)))
        if (payload.hidden) await hideFile(imagePath)
        return written()
      } catch (error) {
        if (error instanceof ArtworkExistsError) return { status: 'Conflict', reason: EXISTING_TARGET_REASON }
        return failed(errorMessage(error))
      }
    },

    async dispose() {
      if (session) {
        const opened = await session.catch(() => null)
        await opened?.close()
      }
      if (workDirectory) {
        const directory = await workDirectory
        await rm(directory, { recursive: true, force: true })
      }
    },
  }
}
```

- [ ] **Step 4: Run** `bun test src/core/metadata/metadataWriter.test.ts` — Expected: PASS.

- [ ] **Step 5: Write failing apply tests** — in `src/core/applyPlan.test.ts`:
  - Import `createMetadataWriter`, `type MetadataWriter`, `type WriteOutcome` from `./metadata/metadataWriter.ts` and `baseConfig`.
  - Every existing `applyPlan([...])` call becomes `applyPlan([...], createMetadataWriter(baseConfig()))`.
  - Add:

```ts
function recordingWriter(outcome: WriteOutcome): MetadataWriter & { calls: string[] } {
  const calls: string[] = []
  const record = async (name: string, path: string) => {
    calls.push(`${name}:${path}`)
    return outcome
  }
  return {
    calls,
    writeMatroskaTags: (path) => record('mkv', path),
    writeMp4Properties: (path) => record('mp4', path),
    writeNfo: (path) => record('nfo', path),
    saveArtwork: (path) => record('artwork', path),
    dispose: async () => {},
  }
}

describe('applyPlan metadata rows', () => {
  test('writes tags to the moved video and keeps the planned reason', async () => {
    const video = join(dir, 'movie.mkv')
    await writeFile(video, 'x')
    const writer = recordingWriter({ status: 'Written', reason: '' })
    const [result] = await applyPlan(
      [
        row({
          action: 'WriteTags',
          destination: video,
          reason: 'Tagy do MKV: The Matrix.',
          payload: { kind: 'matroskaTags', segmentTitle: 'The Matrix', tagsXml: '<Tags/>', coverUrl: null },
        }),
      ],
      writer,
    )
    expect(result).toMatchObject({ status: 'Written', reason: 'Tagy do MKV: The Matrix.' })
    expect(writer.calls).toEqual([`mkv:${video}`])
  })

  test('replaces the reason with a writer warning', async () => {
    const video = join(dir, 'movie.mp4')
    await writeFile(video, 'x')
    const writer = recordingWriter({ status: 'Written', reason: 'Explorer tagy nevidí (prečítané: "").' })
    const [result] = await applyPlan(
      [row({ action: 'WriteTags', destination: video, payload: { kind: 'mp4Properties', values: {}, expectedTitle: 'X' } })],
      writer,
    )
    expect(result?.reason).toContain('Explorer tagy nevidí')
    expect(writer.calls).toEqual([`mp4:${video}`])
  })

  test('skips tags when the video was not moved', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '' })
    const [result] = await applyPlan(
      [
        row({
          action: 'WriteTags',
          destination: join(dir, 'missing.mkv'),
          payload: { kind: 'matroskaTags', segmentTitle: 'X', tagsXml: '', coverUrl: null },
        }),
      ],
      writer,
    )
    expect(result?.status).toBe('Skipped')
    expect(writer.calls).toEqual([])
  })

  test('skips a video NFO when its video is missing, but writes a show NFO into an existing folder', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '' })
    const results = await applyPlan(
      [
        row({
          action: 'WriteNfo',
          destination: join(dir, 'episode.nfo'),
          payload: { kind: 'nfo', content: '', videoPath: join(dir, 'episode.mkv') },
        }),
        row({
          action: 'WriteNfo',
          destination: join(dir, 'tvshow.nfo'),
          payload: { kind: 'nfo', content: '', videoPath: null },
        }),
      ],
      writer,
    )
    expect(results.map((result) => result?.status)).toEqual(['Skipped', 'Written'])
    expect(writer.calls).toEqual([`nfo:${join(dir, 'tvshow.nfo')}`])
  })

  test('skips artwork for a folder that does not exist', async () => {
    const writer = recordingWriter({ status: 'Written', reason: '' })
    const [result] = await applyPlan(
      [
        row({
          action: 'SaveArtwork',
          destination: join(dir, 'missing', 'poster.jpg'),
          payload: { kind: 'artwork', url: 'https://x/y.jpg', hidden: false },
        }),
      ],
      writer,
    )
    expect(result?.status).toBe('Skipped')
  })

  test('fails a metadata row without a payload', async () => {
    const [result] = await applyPlan(
      [row({ action: 'WriteNfo', destination: join(dir, 'x.nfo') })],
      recordingWriter({ status: 'Written', reason: '' }),
    )
    expect(result?.status).toBe('Failed')
  })

  test('passes a writer failure through', async () => {
    const [result] = await applyPlan(
      [
        row({
          action: 'SaveArtwork',
          destination: join(dir, 'poster.jpg'),
          payload: { kind: 'artwork', url: 'https://x/y.jpg', hidden: false },
        }),
      ],
      recordingWriter({ status: 'Failed', reason: 'HTTP 500' }),
    )
    expect(result).toMatchObject({ status: 'Failed', reason: 'HTTP 500' })
  })
})
```

- [ ] **Step 6: Implement in `src/core/applyPlan.ts`**:

```ts
import { dirname, join } from 'node:path'
import type { MetadataWriter } from './metadata/metadataWriter.ts'
import type { MetadataPayload, PlanAction, PlanRow, RunMode } from './types.ts'

const METADATA_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteTags', 'WriteNfo', 'SaveArtwork'])

function requiredPathFor(row: PlanRow, payload: MetadataPayload): string {
  switch (payload.kind) {
    case 'matroskaTags':
    case 'mp4Properties':
      return row.destination
    case 'nfo':
      return payload.videoPath ?? dirname(row.destination)
    case 'artwork':
      return dirname(row.destination)
  }
}

async function applyMetadataRow(row: PlanRow, writer: MetadataWriter): Promise<PlanRow> {
  const payload = row.payload
  if (!payload) return { ...row, status: 'Failed', reason: 'Chýbajú metadáta pre zápis.' }
  if (!(await pathExists(requiredPathFor(row, payload)))) {
    return { ...row, status: 'Skipped', reason: 'Video sa nepresunulo; metadáta sa nezapísali.' }
  }
  const outcome = await (() => {
    switch (payload.kind) {
      case 'matroskaTags':
        return writer.writeMatroskaTags(row.destination, payload)
      case 'mp4Properties':
        return writer.writeMp4Properties(row.destination, payload)
      case 'nfo':
        return writer.writeNfo(row.destination, payload.content)
      case 'artwork':
        return writer.saveArtwork(row.destination, payload)
    }
  })()
  return { ...row, status: outcome.status, reason: outcome.reason === '' ? row.reason : outcome.reason }
}

export async function applyPlanRow(row: PlanRow, writer: MetadataWriter): Promise<PlanRow> {
  if (row.status !== 'Planned') return row
  if (METADATA_ACTIONS.has(row.action)) return applyMetadataRow(row, writer)
  // … existing move body unchanged …
}

export async function applyPlan(plan: PlanRow[], writer: MetadataWriter): Promise<PlanRow[]> {
  const result: PlanRow[] = []
  for (const row of plan) {
    result.push(await applyPlanRow(row, writer))
  }
  return result
}
```

(Keep the existing imports of `mkdir`, `readdir`, `rename`, `rmdir`, `stat` and `pathExists`; the file already imports `join` for `removeEmptyFolders`.)

- [ ] **Step 7: Fix callers** — `src/tui/screens/ApplyProgress.tsx` now needs a writer: add prop `writer: MetadataWriter` to `ApplyProgressProps` and call `applyPlanRow(row, writer)`. In `src/cli/main.ts` `runApply` creates `const writer = createMetadataWriter(config)`, passes it as the `writer` prop, and calls `await writer.dispose()` in the existing `finally` before `unmount()`. (Task 15 reshapes `runApply` further; this step only keeps the build green.)

- [ ] **Step 8: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/core/metadata/metadataWriter.ts src/core/metadata/metadataWriter.test.ts src/core/applyPlan.ts src/core/applyPlan.test.ts src/tui/screens/ApplyProgress.tsx src/cli/main.ts
git commit -m "feat: apply metadata rows through a metadata writer"
```

---

### Task 14: Undo deletes created files

**Files:**
- Modify: `src/core/undoPlan.ts`, `src/core/undoPlan.test.ts`, `src/core/csvLog.test.ts`, `src/tui/screens/UndoPicker.tsx`

**Interfaces:**
- Consumes: `isPlexorgNfoFile`, `pathExists`.
- Produces:
  ```ts
  interface UndoRow { kind: 'move' | 'delete'; source: string; destination: string; status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Deleted' | 'Failed'; reason: string }
  function buildUndoPlan(logRows: PlanRow[]): UndoRow[]        // deletes (newest first), then moves (newest first)
  function countRetainedTagWrites(logRows: PlanRow[]): number  // WriteTags rows with status Written
  ```
  Delete rows: `source` = created file, `destination` = `''`.

- [ ] **Step 1: Write failing tests** — in `src/core/undoPlan.test.ts` add `kind: 'move'` to the two existing `toEqual` objects and every `UndoRow` literal the file builds, then add (import `buildMovieNfo`, `matrixMetadata`, `countRetainedTagWrites`, `mkdir` as needed):

```ts
describe('buildUndoPlan for metadata rows', () => {
  test('deletes created NFO and artwork files before undoing moves', () => {
    const rows = [
      row({ source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv' }),
      row({ action: 'WriteTags', status: 'Written', destination: 'C:\\Library\\a.mkv' }),
      row({ action: 'WriteNfo', status: 'Written', source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.nfo' }),
      row({ action: 'SaveArtwork', status: 'Written', source: 'C:\\Library', destination: 'C:\\Library\\poster.jpg' }),
      row({ action: 'SaveArtwork', status: 'Skipped', source: 'C:\\Library', destination: 'C:\\Library\\fanart.jpg' }),
    ]
    expect(buildUndoPlan(rows)).toEqual([
      { kind: 'delete', source: 'C:\\Library\\poster.jpg', destination: '', status: 'Pending', reason: '' },
      { kind: 'delete', source: 'C:\\Library\\a.nfo', destination: '', status: 'Pending', reason: '' },
      { kind: 'move', source: 'C:\\Library\\a.mkv', destination: 'C:\\Inbox\\a.mkv', status: 'Pending', reason: '' },
    ])
  })

  test('counts tag writes that undo keeps', () => {
    const rows = [
      row({ action: 'WriteTags', status: 'Written' }),
      row({ action: 'WriteTags', status: 'Failed' }),
      row({ action: 'WriteNfo', status: 'Written' }),
    ]
    expect(countRetainedTagWrites(rows)).toBe(1)
  })
})

describe('undo delete rows', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-undo-delete-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const deleteRow = (source: string) => ({ kind: 'delete' as const, source, destination: '', status: 'Pending' as const, reason: '' })

  test('skips a file that is already gone', async () => {
    expect((await checkUndoRow(deleteRow(join(dir, 'gone.jpg')))).status).toBe('Skipped')
  })

  test('refuses to delete an NFO plexorg did not write', async () => {
    const nfo = join(dir, 'movie.nfo')
    await writeFile(nfo, 'someone else')
    expect((await applyUndoRow(deleteRow(nfo))).status).toBe('Conflict')
    await expect(access(nfo)).resolves.toBeDefined()
  })

  test('deletes a plexorg NFO and an image', async () => {
    const nfo = join(dir, 'movie.nfo')
    const poster = join(dir, 'poster.jpg')
    await writeFile(nfo, buildMovieNfo(matrixMetadata()))
    await writeFile(poster, 'x')
    expect((await applyUndoRow(deleteRow(nfo))).status).toBe('Deleted')
    expect((await applyUndoRow(deleteRow(poster))).status).toBe('Deleted')
    await expect(access(nfo)).rejects.toThrow()
    await expect(access(poster)).rejects.toThrow()
  })
})
```

In `src/core/csvLog.test.ts` add:

```ts
  test('round-trips metadata actions, the Written status and the Tag mode', () => {
    const rows: PlanRow[] = [
      {
        runId: 'r1', timestamp: 't1', mode: 'Tag', action: 'WriteTags', mediaType: 'Movie',
        source: 'C:\\a.mkv', destination: 'C:\\a.mkv', status: 'Written', confidence: 'High',
        reason: 'Explorer tagy nevidí (prečítané: "x, y").',
      },
    ]
    expect(parseCsvLog(writeCsvLog(rows))).toEqual(rows)
  })
```

(Use the file's existing imports; add `PlanRow` if it is not imported.)

- [ ] **Step 2: Run** `bun test src/core/undoPlan.test.ts src/core/csvLog.test.ts` — Expected: undo FAIL, csv PASS (the CSV layer already passes strings through; the test guards it).

- [ ] **Step 3: Implement `src/core/undoPlan.ts`**:

```ts
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { isPlexorgNfoFile } from './metadata/kodiNfo.ts'
import { pathExists } from './paths.ts'
import type { PlanAction, PlanRow } from './types.ts'

export interface UndoRow {
  kind: 'move' | 'delete'
  source: string
  destination: string
  status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Deleted' | 'Failed'
  reason: string
}

const REVERSIBLE_ACTIONS: ReadonlySet<PlanAction> = new Set(['Move', 'MoveSidecar', 'MoveUnmatched'])
const CREATED_FILE_ACTIONS: ReadonlySet<PlanAction> = new Set(['WriteNfo', 'SaveArtwork'])
const NFO_EXTENSION = '.nfo'

export function buildUndoPlan(logRows: PlanRow[]): UndoRow[] {
  const deletes = logRows
    .filter((row) => row.status === 'Written' && CREATED_FILE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'delete', source: row.destination, destination: '', status: 'Pending', reason: '' }))
  const moves = logRows
    .filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
    .reverse()
    .map((row): UndoRow => ({ kind: 'move', source: row.destination, destination: row.source, status: 'Pending', reason: '' }))
  return [...deletes, ...moves]
}

export function countRetainedTagWrites(logRows: PlanRow[]): number {
  return logRows.filter((row) => row.action === 'WriteTags' && row.status === 'Written').length
}

export async function checkUndoRow(row: UndoRow): Promise<UndoRow> {
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Skipped', reason: row.kind === 'delete' ? 'Súbor už neexistuje.' : 'Cieľ už neexistuje.' }
  }
  if (row.kind === 'delete') {
    if (extname(row.source).toLowerCase() === NFO_EXTENSION && !isPlexorgNfoFile(row.source)) {
      return { ...row, status: 'Conflict', reason: 'Súbor nevytvoril plexorg; nezmaže sa.' }
    }
    return row
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Pôvodná cesta už existuje.' }
  }
  return row
}

export async function applyUndoRow(row: UndoRow): Promise<UndoRow> {
  const checked = await checkUndoRow(row)
  if (checked.status !== 'Pending') return checked
  try {
    if (checked.kind === 'delete') {
      await rm(checked.source)
      return { ...checked, status: 'Deleted' }
    }
    await mkdir(dirname(checked.destination), { recursive: true })
    await rename(checked.source, checked.destination)
    return { ...checked, status: 'Moved' }
  } catch (error) {
    return { ...checked, status: 'Failed', reason: error instanceof Error ? error.message : String(error) }
  }
}
```

`rm` without `force` deletes hidden files on Windows; a read-only file fails and the row reports `Failed`.

- [ ] **Step 4: Update `src/tui/screens/UndoPicker.tsx`**
  - `describeLogFile` regex: `/^plex-organizer-(\d{8}-\d{6})-(preview|apply|tag)\.csv$/i`.
  - Log filter: `logs.filter((path) => path.includes('-apply.csv') || path.includes('-tag.csv'))`; the "no logs" text becomes `V priečinku logov sa nenašiel žiadny apply ani tag log.`
  - `Stage` `preview` gains `retainedTagWrites: number`; `selectLog` sets it with `countRetainedTagWrites(rows)`.
  - Preview text:
    ```tsx
        const moves = stage.undoRows.filter((row) => row.kind === 'move').length
        const deletes = stage.undoRows.length - moves
        // …
        <Text>Na vrátenie: {moves} presunov, {deletes} vytvorených súborov na zmazanie.</Text>
        {stage.retainedTagWrites > 0 && (
          <Text color="yellow">{stage.retainedTagWrites} súborov má nové tagy — undo ich nevracia.</Text>
        )}
    ```
    and each listed row renders `row.kind === 'delete' ? \`zmazať ${row.source}\` : \`${row.source} -> ${row.destination}\``, key `` `${row.kind}:${row.source}` ``.
  - Done summary adds `const deleted = stage.undoRows.filter((row) => row.status === 'Deleted').length` and prints `Hotovo. Vrátených: {moved}, zmazaných: {deleted}, preskočených: {skipped}, konfliktov: {conflicts}.`

- [ ] **Step 5: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/core/undoPlan.ts src/core/undoPlan.test.ts src/core/csvLog.test.ts src/tui/screens/UndoPicker.tsx
git commit -m "feat: undo deletes NFO and artwork files plexorg created"
```

---

### Task 15: `plexorg tag` command and TUI wiring

**Files:**
- Modify: `src/cli/main.ts`, `src/tui/screens/TmdbLookupProgress.tsx`, `src/tui/screens/PlanReview.tsx`, `src/tui/screens/ApplyProgress.tsx`

**Interfaces:**
- Consumes: `buildPlan`, `buildTagPlan`, `metadataOutputsEnabled`, `createMetadataWriter`, `MetadataWriter`, `RunMode`, `EnrichmentProgress`.
- Produces:
  ```ts
  // TmdbLookupProgress.tsx
  interface TmdbLookupProgressProps { loadPlan: (onProgress: (progress: EnrichmentProgress) => void) => Promise<PlanRow[]>; onDone: (plan: PlanRow[]) => void }
  // PlanReview.tsx — mode: RunMode; applying is available for 'Apply' and 'Tag'; confirm word 'APPLY' / 'TAG'
  // ApplyProgress.tsx — props { rows; writer: MetadataWriter; onFinished }
  // CLI: `plexorg tag [--config <path>]`; run logs `plex-organizer-<runId>-<preview|apply|tag>.csv`
  ```

- [ ] **Step 1: `TmdbLookupProgress.tsx`** — replace the props and the effect body:

```tsx
import { useEffect, useState } from 'react'
import { Text } from 'ink'
import type { EnrichmentProgress, PlanRow } from '../../core/types.ts'

export interface TmdbLookupProgressProps {
  loadPlan: (onProgress: (progress: EnrichmentProgress) => void) => Promise<PlanRow[]>
  onDone: (plan: PlanRow[]) => void
}

export function TmdbLookupProgress({ loadPlan, onDone }: TmdbLookupProgressProps) {
  const [progress, setProgress] = useState<EnrichmentProgress>({ done: 0, total: 0 })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const plan = await loadPlan((next) => {
          if (!cancelled) setProgress(next)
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

- [ ] **Step 2: `PlanReview.tsx`**
  - Add near the top:
    ```tsx
    const TITLES: Record<RunMode, string> = {
      Preview: 'Preview — kontrola plánu',
      Apply: 'Apply — kontrola plánu',
      Tag: 'Tag — kontrola zápisu metadát',
    }
    const CONFIRM_WORDS: Record<Exclude<RunMode, 'Preview'>, string> = { Apply: 'APPLY', Tag: 'TAG' }
    ```
  - Inside the component: `const applyMode = mode === 'Preview' ? null : mode`.
  - `useInput`: `if (applyMode !== null && input === 'a' && onApply) setConfirming(true)`.
  - Title: `<Text bold>{TITLES[mode]}</Text>`; `onToggleExclude={applyMode !== null ? toggleExclude : undefined}`.
  - Hints: `{applyMode !== null && !confirming && <Text dimColor>a = spustiť zápis, medzerník = vylúčiť riadok, q = koniec</Text>}` and `{applyMode === null && <Text dimColor>q = koniec</Text>}`.
  - Confirm gate: `word={CONFIRM_WORDS[applyMode]}` inside `{confirming && applyMode !== null && (...)}`.

- [ ] **Step 3: `ApplyProgress.tsx`**
  - Props gain `writer: MetadataWriter` (import type from `../../core/metadata/metadataWriter.ts`); the loop calls `applyPlanRow(row, writer)`.
  - Heading text: `Prebieha zápis...`; counts: `({plannedCount} plánovaných operácií)`.
  - Replace the `doneCount` logic with `const finished = currentIndex >= rows.length` and render `{finished && <Text color="green">Hotovo.</Text>}` (the old check never became true when the plan contained skipped rows).

- [ ] **Step 4: `src/cli/main.ts`** — replace `runApply`, `runTmdbLookup`, `runPreviewOrApply` with:

```ts
async function runApply(
  config: ResolvedConfig,
  rowsToApply: PlanRow[],
  runId: string,
  timestamp: string,
  mode: RunMode,
): Promise<void> {
  const writer = createMetadataWriter(config)
  const { waitUntilExit, unmount } = render(
    React.createElement(ApplyProgress, {
      rows: rowsToApply,
      writer,
      onFinished: (finishedRows: PlanRow[]) => {
        void (async () => {
          try {
            let allRows = finishedRows
            if (mode === 'Apply' && config.removeEmptyFolders) {
              const removedRows = await removeEmptyFolders(config.sourcePath, { runId, timestamp, mode })
              allRows = [...finishedRows, ...removedRows]
            }
            await saveRunLog(config.logsPath, runLogName(runId, mode), allRows)
          } catch (error) {
            console.error(error instanceof Error ? error.message : String(error))
            process.exitCode = 1
          } finally {
            try {
              await writer.dispose()
            } catch (error) {
              console.error(`Upratanie dočasných súborov zlyhalo: ${error instanceof Error ? error.message : String(error)}`)
            }
            unmount()
          }
        })()
      },
    }),
  )
  await waitUntilExit()
}

function runLogName(runId: string, mode: RunMode): string {
  return `plex-organizer-${runId}-${mode.toLowerCase()}.csv`
}

type PlanLoader = (onProgress?: (progress: EnrichmentProgress) => void) => Promise<PlanRow[]>

async function runTmdbLookup(loadPlan: PlanLoader): Promise<PlanRow[]> {
  return new Promise((resolve) => {
    const { unmount } = render(
      React.createElement(TmdbLookupProgress, {
        loadPlan,
        onDone: (plan: PlanRow[]) => {
          unmount()
          resolve(plan)
        },
      }),
    )
  })
}

async function runPlanFlow(configPath: string, mode: RunMode): Promise<void> {
  if (!existsSync(configPath)) {
    await runConfigWizard(configPath)
  }
  const config = await loadConfig(configPath)
  if (mode === 'Tag' && !metadataOutputsEnabled(config)) {
    throw new Error(
      'plexorg tag potrebuje enableOnlineLookup, tmdbApiKey a aspoň jedno z writeFileTags/writeNfo/downloadArtwork (plexorg config).',
    )
  }
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const loadPlan: PlanLoader = (onProgress) =>
    mode === 'Tag'
      ? buildTagPlan(config, runId, timestamp, { onProgress })
      : buildPlan(config, runId, timestamp, mode, { onProgress })
  const plan = config.enableOnlineLookup && config.tmdbApiKey !== '' ? await runTmdbLookup(loadPlan) : await loadPlan()
  let alreadyLogged = false

  const { waitUntilExit, unmount } = render(
    React.createElement(PlanReview, {
      rows: plan,
      mode,
      onApply:
        mode === 'Preview'
          ? undefined
          : (rowsToApply: PlanRow[]) => {
              alreadyLogged = true
              unmount()
              void runApply(config, rowsToApply, runId, timestamp, mode)
            },
      onExit: () => unmount(),
    }),
  )
  await waitUntilExit()

  if (!alreadyLogged) {
    await saveRunLog(config.logsPath, runLogName(runId, mode), plan)
  }
}
```

  - `preview`/`apply` actions call `runPlanFlow(resolve(options.config), 'Preview' | 'Apply')`.
  - Register the new command after `apply`:
    ```ts
    program
      .command('tag')
      .description('Zapíše metadáta z TMDb (tagy, .nfo, obrázky) k už usporiadanej knižnici, nič nepresúva')
      .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
      .action(async (options: { config: string }) => {
        await runPlanFlow(resolve(options.config), 'Tag')
      })
    ```
  - Imports: `buildTagPlan` from `../core/planBuilder.ts`; `metadataOutputsEnabled` from `../core/config.ts`; `createMetadataWriter` from `../core/metadata/metadataWriter.ts`; `EnrichmentProgress` type from `../core/types.ts`.
  - `runDebugPlan` stays as is.

- [ ] **Step 5: Verify the CLI**

```bash
bun run typecheck
bun test
bun run src/cli/main.ts --help
```

Expected: typecheck and tests pass; help lists `preview`, `apply`, `tag`, `debug`, `undo`, `config`.

```bash
S="$(mktemp -d)"; mkdir -p "$S/inbox"
printf '{"sourcePath":".\\\\inbox","moviesPath":".\\\\Movies","tvShowsPath":".\\\\TV","tmdbApiKey":""}' > "$S/c.json"
bun run src/cli/main.ts tag --config "$S/c.json"; echo "exit=$?"
rm -rf "$S"
```

Expected: prints the `plexorg tag potrebuje …` message and `exit=1`.

- [ ] **Step 6: Commit**

```bash
git add src/cli/main.ts src/tui/screens/TmdbLookupProgress.tsx src/tui/screens/PlanReview.tsx src/tui/screens/ApplyProgress.tsx
git commit -m "feat: add plexorg tag command"
```

---

### Task 16: End-to-end metadata writer test on real media

**Files:**
- Create: `src/core/metadata/metadataWriter.integration.test.ts`

**Interfaces:**
- Consumes: `createMetadataWriter`, `buildExplorerFields`, `buildMatroskaTagsXml`, `mp4PropertyValues`, `mkvToolNixPaths`, `isMkvToolNixAvailable`, `attachmentNamesFromIdentify`, `runProcess`, `detectMetadataEnvironment`, `openWindowsPropertySession`, `fixturePath`, `baseConfig`, metadata fakes.

- [ ] **Step 1: Write the test**

```ts
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { baseConfig } from '../testing/baseConfig.ts'
import { matrixMetadata, thronesEpisodeMetadata } from '../testing/metadataFakes.ts'
import type { MatroskaTagsPayload } from '../types.ts'
import { buildExplorerFields } from './explorerFields.ts'
import { fixturePath } from './fixtures/fixtures.ts'
import { buildMatroskaTagsXml } from './matroskaTags.ts'
import type { MediaMetadata } from './mediaMetadata.ts'
import { detectMetadataEnvironment } from './metadataEnvironment.ts'
import { createMetadataWriter, type MetadataWriter } from './metadataWriter.ts'
import { attachmentNamesFromIdentify, isMkvToolNixAvailable, mkvToolNixPaths } from './mkvToolNix.ts'
import { runProcess } from './runProcess.ts'
import {
  mp4PropertyValues,
  openWindowsPropertySession,
  type WindowsPropertySession,
} from './windowsPropertyStore.ts'

const config = baseConfig({ mkvToolNixPath: 'C:\\Program Files\\MKVToolNix' })
const tools = mkvToolNixPaths(config.mkvToolNixPath)
const canRun = process.platform === 'win32' && isMkvToolNixAvailable(tools)
const icarosActive = canRun && (await detectMetadataEnvironment(config)).mkvPropertyHandler === 'icaros'
const COVER_URL = 'https://image.tmdb.org/t/p/w500/cover.jpg'
// PowerShell compiles the C# helper on start; mkvpropedit adds a few hundred ms per call
const REAL_MEDIA_TIMEOUT_MS = 60_000
const originalFetch = globalThis.fetch

function matroskaPayload(metadata: MediaMetadata, coverUrl: string | null): MatroskaTagsPayload {
  const fields = buildExplorerFields(metadata)
  return { kind: 'matroskaTags', segmentTitle: fields.title, tagsXml: buildMatroskaTagsXml(metadata, fields), coverUrl }
}

describe.skipIf(!canRun)('metadata writer on real media files', () => {
  let dir: string
  let writer: MetadataWriter
  let reader: WindowsPropertySession
  let copies = 0

  async function copyFixture(name: 'clip.mkv' | 'clip.mp4'): Promise<string> {
    copies += 1
    const target = join(dir, `${copies}-${name}`)
    await copyFile(fixturePath(name), target)
    return target
  }

  async function attachments(video: string): Promise<string[]> {
    return attachmentNamesFromIdentify((await runProcess(tools.mkvmerge, ['-J', video])).stdout)
  }

  async function extractedTags(video: string): Promise<string> {
    const output = join(dir, `tags-${copies}.xml`)
    const result = await runProcess(join(config.mkvToolNixPath, 'mkvextract.exe'), [video, 'tags', output])
    expect(result.exitCode).toBe(0)
    return readFile(output, 'utf8')
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-real-media-'))
    writer = createMetadataWriter(config)
    reader = await openWindowsPropertySession(dir)
    const coverBytes = await readFile(fixturePath('cover.jpg'))
    globalThis.fetch = (async () => new Response(coverBytes, { status: 200 })) as unknown as typeof fetch
  }, REAL_MEDIA_TIMEOUT_MS)

  afterAll(async () => {
    globalThis.fetch = originalFetch
    await writer.dispose()
    await reader.close()
    await rm(dir, { recursive: true, force: true })
  })

  test('writes MKV tags and a cover, and Explorer reads the title back', async () => {
    const video = await copyFixture('clip.mkv')
    expect(await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))).toEqual({
      status: 'Written',
      reason: '',
    })
    expect(await attachments(video)).toEqual(['cover.jpg'])
    const tags = await extractedTags(video)
    expect(tags).toContain('Lana Wachowski; Lilly Wachowski')
    expect(tags).toContain('movie/603')
  }, REAL_MEDIA_TIMEOUT_MS)

  test('rewrites an MKV that already has plexorg tags and a cover', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))
    const second = await writer.writeMatroskaTags(video, matroskaPayload({ ...matrixMetadata(), title: 'Second Pass' }, COVER_URL))
    expect(second).toEqual({ status: 'Written', reason: '' })
    expect(await attachments(video)).toEqual(['cover.jpg'])
    expect(await reader.read(video, ['System.Title'])).toEqual({ 'System.Title': 'Second Pass' })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.skipIf(!icarosActive)('Icaros shows the movie Details fields', async () => {
    const video = await copyFixture('clip.mkv')
    await writer.writeMatroskaTags(video, matroskaPayload(matrixMetadata(), COVER_URL))
    expect(
      await reader.read(video, [
        'System.Title',
        'System.Media.SubTitle',
        'System.Media.Year',
        'System.Music.Genre',
        'System.Video.Director',
        'System.Media.Writer',
        'System.ParentalRating',
        'System.Rating',
      ]),
    ).toEqual({
      'System.Title': 'The Matrix',
      'System.Media.SubTitle': 'Welcome to the Real World.',
      'System.Media.Year': '1999',
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Media.Writer': 'Lana Wachowski; Lilly Wachowski',
      'System.ParentalRating': 'R',
      'System.Rating': '75',
    })
  }, REAL_MEDIA_TIMEOUT_MS)

  test.skipIf(!icarosActive)('Icaros shows the episode title with the show name as subtitle', async () => {
    const video = await copyFixture('clip.mkv')
    const outcome = await writer.writeMatroskaTags(video, matroskaPayload(thronesEpisodeMetadata(1), null))
    expect(outcome.status).toBe('Written')
    expect(await reader.read(video, ['System.Title', 'System.Media.SubTitle', 'System.Media.Year'])).toEqual({
      'System.Title': 'Winter Is Coming',
      'System.Media.SubTitle': 'Game of Thrones',
      'System.Media.Year': '2011',
    })
  }, REAL_MEDIA_TIMEOUT_MS)

  test('writes MP4 properties through the writer', async () => {
    const video = await copyFixture('clip.mp4')
    const fields = buildExplorerFields(matrixMetadata())
    const outcome = await writer.writeMp4Properties(video, {
      kind: 'mp4Properties',
      values: mp4PropertyValues(fields),
      expectedTitle: fields.title,
    })
    expect(outcome).toEqual({ status: 'Written', reason: '' })
    expect(await reader.read(video, ['System.Video.Director', 'System.Media.PromotionUrl'])).toEqual({
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Media.PromotionUrl': 'https://www.imdb.com/title/tt0133093/',
    })
  }, REAL_MEDIA_TIMEOUT_MS)
})
```

- [ ] **Step 2: Run** `bun test src/core/metadata/metadataWriter.integration.test.ts` — Expected: PASS on this machine (MKVToolNix + Icaros present). A failure here is a real defect in the writer or in the spike assumptions: debug it (superpowers:systematic-debugging) before changing any expectation, and record any corrected fact in the spec.

- [ ] **Step 3: Run** `bun test` and `bun run typecheck` — Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/core/metadata/metadataWriter.integration.test.ts
git commit -m "test: verify metadata writes on real MKV and MP4 files"
```

---

### Task 17: README, build and compiled-binary check

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README** — insert after the `## TMDb integrácia` section:

````markdown
## Metadáta do súborov

Keď je TMDb zapnuté, `plexorg` zapíše k filmom a seriálom všetko, čo o nich
TMDb vie, aby si to nemusel hľadať znova:

- **tagy priamo vo videu** — Windows ich ukáže v *Properties → Details*
  (Title, Subtitle, Comments, Year, Genre, Directors, Writers, Producers,
  Publisher, Contributing artists, Parental rating, Rating, Tags, URL…),
- **`.nfo`** vedľa videa (a `tvshow.nfo` v priečinku seriálu) s kompletnými
  údajmi vrátane hercov a ich rolí — číta ho Kodi, Jellyfin, Emby aj Plex
  (PMS 1.43.1+, agent „Plex NFO“),
- **obrázky** `poster.jpg`, `fanart.jpg`, `seasonXX-poster.jpg` a skrytý
  `folder.jpg` (náhľad priečinka vo Windows),
- **obal vložený do MKV**.

Zapisuje sa pri `plexorg apply` (po presune) a príkazom `plexorg tag`, ktorý
prejde už usporiadanú knižnicu (`moviesPath`, `tvShowsPath`) a nič nepresúva.
Všetko sa najprv ukáže v náhľade a zapíše sa až po potvrdení.

### Predpoklady

- **MKVToolNix** pre MKV: `winget install MoritzBunkus.MKVToolNix`
  (cesta sa nastavuje v `mkvToolNixPath`).
- **Icaros** pre zobrazenie MKV tagov v Exploreri:
  `winget install Xanashi.Icaros`, potom spusti `IcarosConfig.exe` (ako
  administrátor), na stránke *Properties* nechaj zaškrtnuté `.mkv` a klikni
  *Activate*. Bez Icarosu Windows z MKV ukáže len Title.
- MP4/M4V nepotrebujú nič navyše — zapisuje sa cez Windows Property System,
  rovnako ako keď upravuješ Details v Exploreri.

### Čo treba vedieť

- `plexorg undo` zmaže vytvorené `.nfo` a obrázky, ale **tagy vo videu
  nevracia**.
- Existujúci `.nfo` alebo obrázok, ktorý nevytvoril `plexorg`, sa nikdy
  neprepíše.
- MP4 s indexom na začiatku súboru (faststart) Windows pri zápise prepíše
  celé — pri veľkých súboroch to chvíľu trvá; náhľad na to upozorní.

### Nastavenia

- `writeFileTags` (predvolene `true`) — tagy do MKV/MP4
- `embedCoverArt` (predvolene `true`) — obal ako príloha MKV
- `writeNfo` (predvolene `true`) — `.nfo` súbory
- `downloadArtwork` (predvolene `true`) — poster, fanart, postery sezón
- `mkvToolNixPath` (predvolene `C:\Program Files\MKVToolNix`)
````

  - In `## Použitie` add after step 4: `5. \`plexorg tag\` — doplní metadáta k už usporiadanej knižnici.` and renumber the Plex scan step to 6.
  - In `## Čo nástroj zámerne nerobí` replace `- neprepisuje video tagy ani obsah súboru,` with `- nemení obsah videa (obraz, zvuk, titulky) — mení len tagy, ak je zapnuté \`writeFileTags\`,`.

- [ ] **Step 2: Build**

```bash
bun run build
./plexorg.exe --help
```

Expected: build succeeds; help lists `tag`.

- [ ] **Step 3: Compiled-binary check of the embedded PowerShell helper** — the `.ps1` text import must survive `bun build --compile`. Create a throwaway entry **outside the repo** (in the session scratchpad):

```ts
// <scratchpad>/embed-smoke.ts
import { copyFile, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openWindowsPropertySession } from 'C:/Projects/oss/plex-media-organizer/src/core/metadata/windowsPropertyStore.ts'

const dir = await mkdtemp(join(tmpdir(), 'plexorg-embed-'))
const clip = join(dir, 'clip.mp4')
await copyFile('C:/Projects/oss/plex-media-organizer/src/core/metadata/fixtures/clip.mp4', clip)
const session = await openWindowsPropertySession(dir)
await session.write(clip, { 'System.Title': 'Embedded OK' })
console.log(JSON.stringify(await session.read(clip, ['System.Title'])))
await session.close()
```

```bash
bun build <scratchpad>/embed-smoke.ts --compile --outfile <scratchpad>/embed-smoke.exe
<scratchpad>/embed-smoke.exe
```

Expected: `{"System.Title":"Embedded OK"}`. Delete nothing in the repo; the scratchpad files are throwaway.

- [ ] **Step 4: Final verification**

```bash
bun test
bun run typecheck
git status --short
```

Expected: all tests pass; only `README.md` modified (`plexorg.exe` is git-ignored).

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: document TMDb file metadata and the tag command"
```
