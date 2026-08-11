# Plex media organizer TS/Bun TUI rewrite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Port `plex-media-organizer.ps1` + `undo-from-log.ps1` to a single TypeScript/Bun CLI with a full interactive TUI, compiled to a standalone Windows binary.

**Architecture:** Three layers — `src/core/` (pure parsing/planning logic, no I/O side effects beyond fs), `src/tui/` (Ink screens), `src/cli/` (commander subcommands wiring core + tui together). See `docs/superpowers/specs/2026-08-11-ts-tui-rewrite-design.md` for full rationale.

**Tech Stack:** Bun runtime, TypeScript, Ink (React for terminal), `commander`, `zod`, Bun's built-in test runner.

## Global Constraints

- UI text (labels, prompts, messages) is Slovak, matching the original scripts' language.
- Binary is Windows-only: `bun build ./src/cli/main.ts --compile --outfile plexorg.exe`.
- Single binary, subcommands: `plexorg preview`, `plexorg apply`, `plexorg undo`, `plexorg config`.
- Parsing/planning behavior is a 1:1 port of the `.ps1` logic — no naming-rule changes.
- No network calls anywhere (no TMDB/TVDB lookups); Plex inline tags (`{tmdb-...}` etc.) are only recognized if already present in filenames.
- `src/core/` gets real unit/integration test coverage (Bun test runner). `src/tui/` screens get manual verification steps (run the binary, confirm behavior) instead of automated rendering tests — matches the spec's testing scope; do not write compile-only or trivial rendering tests just to check a box.
- Every path comparison is case-insensitive (Windows filesystem semantics), via the shared helpers in `src/core/paths.ts`.
- Never overwrite an existing destination file — every move path checks existence first.

---

### Task 1: Project setup — dependencies + Ink/bun-compile spike

**Files:**
- Modify: `package.json`
- Create (throwaway, deleted at end of this task): `src/tui/spike/HelloInk.tsx`

**Interfaces:**
- Produces: `commander`, `react`, `ink`, `zod` available as dependencies; confirmed that `bun build --compile` correctly bundles an Ink app on this machine.

This task de-risks the single biggest unknown in the design (spec: "Ink's layout engine bundling under `bun build --compile` is unverified") before any real screens are built.

- [ ] **Step 1: Add runtime dependencies**

Run:
```bash
bun add commander react ink zod
bun add -d @types/react
```

- [ ] **Step 2: Write throwaway Ink spike**

Create `src/tui/spike/HelloInk.tsx`:
```tsx
import { render, Text } from 'ink'

render(<Text color="green">Hello Ink z Bun binárky</Text>)
```

- [ ] **Step 3: Compile spike to a binary and run it**

Run:
```bash
bun build ./src/tui/spike/HelloInk.tsx --compile --outfile hello-ink-spike.exe
./hello-ink-spike.exe
```
Expected: prints "Hello Ink z Bun binárky" in green, exits cleanly (Ink renders once, no interactive loop here, process exits after render).

If this fails (missing wasm asset, crash, etc.), stop and report — the plan's Ink choice needs revisiting (fallback: hand-rolled ANSI table + `@clack/prompts`, per spec) before continuing to later tasks.

- [ ] **Step 4: Clean up the spike**

Run:
```bash
rm src/tui/spike/HelloInk.tsx hello-ink-spike.exe
rmdir src/tui/spike
```

- [ ] **Step 5: Commit**

```bash
git add package.json bun.lock
git commit -m "chore: add ink, react, commander, zod dependencies"
```

---

### Task 2: Shared types and path helpers

**Files:**
- Create: `src/core/types.ts`
- Create: `src/core/paths.ts`
- Test: `src/core/paths.test.ts`

**Interfaces:**
- Produces:
  - `types.ts`: `MediaType`, `ParsedMovie`, `ParsedTvEpisode`, `ParsedMedia`, `PlanAction`, `PlanStatus`, `RunMode`, `PlanRow`.
  - `paths.ts`: `stripTrailingSep(path: string): string`, `isUnderPath(candidate: string, root: string): boolean`, `samePath(a: string, b: string): boolean`.

- [ ] **Step 1: Write `src/core/types.ts`**

```ts
export type MediaType = 'Movie' | 'MovieExtra' | 'TV'

export interface ParsedMovie {
  mediaType: 'Movie' | 'MovieExtra'
  title: string
  year: number
  folderName: string
  targetBaseName: string
  confidence: 'High' | 'Medium'
  warning: string
}

export interface ParsedTvEpisode {
  mediaType: 'TV'
  title: string
  year: number | null
  season: number
  episode: number
  episodeEnd: number | null
  folderName: string
  seasonFolder: string
  targetBaseName: string
  confidence: 'High' | 'Medium'
  warning: string
}

export type ParsedMedia = ParsedMovie | ParsedTvEpisode

export type PlanAction =
  | 'Move'
  | 'MoveSidecar'
  | 'MoveUnmatched'
  | 'Skip'
  | 'Review'
  | 'None'
  | 'RemoveDirectory'

export type PlanStatus =
  | 'Planned'
  | 'Skipped'
  | 'NeedsReview'
  | 'AlreadyCorrect'
  | 'Conflict'
  | 'Moved'
  | 'Failed'
  | 'Removed'

export type RunMode = 'Preview' | 'Apply'

export interface PlanRow {
  runId: string
  timestamp: string
  mode: RunMode
  action: PlanAction
  mediaType: MediaType | 'Unknown' | 'Sidecar' | 'Directory'
  source: string
  destination: string
  status: PlanStatus
  confidence: 'High' | 'Medium' | 'Low' | ''
  reason: string
}
```

- [ ] **Step 2: Write the failing test for `paths.ts`**

Create `src/core/paths.test.ts`:
```ts
import { describe, expect, test } from 'bun:test'
import { isUnderPath, samePath, stripTrailingSep } from './paths.ts'

describe('stripTrailingSep', () => {
  test('removes trailing backslashes and slashes', () => {
    expect(stripTrailingSep('C:\\Movies\\')).toBe('C:\\Movies')
    expect(stripTrailingSep('C:\\Movies')).toBe('C:\\Movies')
  })
})

describe('isUnderPath', () => {
  test('true for a direct child, case-insensitive', () => {
    expect(isUnderPath('C:\\Library\\Movies\\Inception (2010)', 'c:\\library\\movies')).toBe(true)
  })

  test('true when candidate equals root', () => {
    expect(isUnderPath('C:\\Library\\Movies', 'C:\\Library\\Movies\\')).toBe(true)
  })

  test('false for a sibling with a shared prefix', () => {
    expect(isUnderPath('C:\\Library\\MoviesExtra', 'C:\\Library\\Movies')).toBe(false)
  })

  test('false for an unrelated path', () => {
    expect(isUnderPath('C:\\Inbox\\file.mkv', 'C:\\Library\\Movies')).toBe(false)
  })
})

describe('samePath', () => {
  test('true for same path with different casing and trailing separator', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'c:\\inbox\\movie.mkv')).toBe(true)
  })

  test('false for different paths', () => {
    expect(samePath('C:\\Inbox\\Movie.mkv', 'C:\\Inbox\\Other.mkv')).toBe(false)
  })
})
```

- [ ] **Step 3: Run test to verify it fails**

Run: `bun test src/core/paths.test.ts`
Expected: FAIL — `paths.ts` does not exist yet.

- [ ] **Step 4: Write `src/core/paths.ts`**

```ts
import { sep } from 'node:path'

export function stripTrailingSep(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

export function isUnderPath(candidate: string, root: string): boolean {
  const candidateNormalized = stripTrailingSep(candidate).toLowerCase()
  const rootNormalized = stripTrailingSep(root).toLowerCase()
  if (candidateNormalized === rootNormalized) return true
  return candidateNormalized.startsWith(rootNormalized + sep)
}

export function samePath(a: string, b: string): boolean {
  return stripTrailingSep(a).toLowerCase() === stripTrailingSep(b).toLowerCase()
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `bun test src/core/paths.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 6: Commit**

```bash
git add src/core/types.ts src/core/paths.ts src/core/paths.test.ts
git commit -m "feat: add shared types and path helpers"
```

---

### Task 3: `naming.ts` — title/release-noise/quality-tag/plex-tag logic

**Files:**
- Create: `src/core/naming.ts`
- Test: `src/core/naming.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `removeInvalidNameCharacters(text: string): string`, `removeReleaseGroupPrefix(text: string): string`, `removeReleaseNoise(text: string): string`, `normalizeTitle(text: string): string`, `getYearMatch(text: string): { year: number; index: number; length: number } | null`, `getQualityTag(text: string, enabled: boolean): string`, `getPlexTags(text: string): string`. Used by `parseMovie.ts` and `parseTvEpisode.ts` (Task 4, 5).

- [ ] **Step 1: Write the failing tests**

Create `src/core/naming.test.ts`:
```ts
import { describe, expect, test } from 'bun:test'
import {
  getPlexTags,
  getQualityTag,
  getYearMatch,
  normalizeTitle,
  removeInvalidNameCharacters,
  removeReleaseGroupPrefix,
  removeReleaseNoise,
} from './naming.ts'

describe('removeInvalidNameCharacters', () => {
  test('replaces Windows-invalid characters with a space and collapses whitespace', () => {
    expect(removeInvalidNameCharacters('Colon: Test / Slash')).toBe('Colon Test Slash')
  })

  test('trims trailing dots and spaces', () => {
    expect(removeInvalidNameCharacters('Movie Title. ')).toBe('Movie Title')
  })

  test('returns Unknown for empty result', () => {
    expect(removeInvalidNameCharacters('...')).toBe('Unknown')
  })
})

describe('removeReleaseGroupPrefix', () => {
  test('strips a leading [Group] tag', () => {
    expect(removeReleaseGroupPrefix('[SubsPlease] Some Show - 01')).toBe('Some Show - 01')
  })

  test('leaves text without a prefix unchanged', () => {
    expect(removeReleaseGroupPrefix('Some Show - 01')).toBe('Some Show - 01')
  })
})

describe('removeReleaseNoise', () => {
  test('strips resolution/codec/audio noise tokens and everything after', () => {
    expect(removeReleaseNoise('Some.Movie.2020.1080p.BluRay.x264-GROUP')).toBe('Some Movie 2020')
  })

  test('strips a trailing release group with no other noise token', () => {
    expect(removeReleaseNoise('Episode Title-GROUP')).toBe('Episode Title')
  })
})

describe('normalizeTitle', () => {
  test('replaces dots/underscores with spaces and collapses whitespace', () => {
    expect(normalizeTitle('The.Great_Movie')).toBe('The Great Movie')
  })

  test('returns Unknown for blank input', () => {
    expect(normalizeTitle('   ')).toBe('Unknown')
  })
})

describe('getYearMatch', () => {
  test('returns the last 19xx/20xx year with its position', () => {
    const match = getYearMatch('Movie.1999.Remaster.2020.1080p')
    expect(match?.year).toBe(2020)
  })

  test('does not match a year embedded in a longer number', () => {
    expect(getYearMatch('Episode.19999')).toBeNull()
  })

  test('returns null when there is no year', () => {
    expect(getYearMatch('Some Show S01E02')).toBeNull()
  })
})

describe('getQualityTag', () => {
  test('detects multiple tags in filename order of the rule list', () => {
    expect(getQualityTag('Movie.2020.1080p.BluRay.x264.Atmos', true)).toBe(' [1080p BluRay x264 Atmos]')
  })

  test('returns empty string when disabled', () => {
    expect(getQualityTag('Movie.2020.1080p', false)).toBe('')
  })

  test('returns empty string when nothing matches', () => {
    expect(getQualityTag('Movie 2020', true)).toBe('')
  })
})

describe('getPlexTags', () => {
  test('extracts a tmdb tag', () => {
    expect(getPlexTags('Movie (2020) {tmdb-12345}')).toBe(' {tmdb-12345}')
  })

  test('extracts multiple distinct tags without duplicates', () => {
    expect(getPlexTags('Movie {tmdb-12345} {edition-Extended}')).toBe(' {tmdb-12345} {edition-Extended}')
  })

  test('returns empty string when no tag present', () => {
    expect(getPlexTags('Plain Movie Name')).toBe('')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/naming.test.ts`
Expected: FAIL — `naming.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/naming.ts`**

```ts
const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g

export function removeInvalidNameCharacters(text: string): string {
  const replaced = text.replace(INVALID_FILENAME_CHARS, ' ')
  const collapsed = replaced.replace(/\s+/g, ' ')
  const result = collapsed.replace(/^[ .]+|[ .]+$/g, '')
  return result === '' ? 'Unknown' : result
}

export function removeReleaseGroupPrefix(text: string): string {
  if (!text || text.trim() === '') return text
  return text.replace(/^\s*\[[^\]]{1,40}\][\s._-]*/, '')
}

const RELEASE_NOISE_PATTERN =
  /[\s._-]+(?:2160p|1080p|1080i|720p|576p|480p|uhd|bluray|blu-ray|bdrip|brrip|web[\s._-]?dl|webrip|web|hdtv|dvdrip|remux|x264|x265|h[\s._-]?264|h[\s._-]?265|hevc|av1|hdr10\+?|hdr|dolby[\s._-]?vision|dovi|proper|repack|internal|limited|aac(?:2\.0|5\.1|7\.1)?|dts(?:-hd)?|truehd|atmos|ddp?[\s._-]?\d(?:\.\d)?)(?:[\s._-].*)?$/i

export function removeReleaseNoise(text: string): string {
  if (!text || text.trim() === '') return ''
  let clean = removeReleaseGroupPrefix(text)
  clean = clean.replace(RELEASE_NOISE_PATTERN, '')
  clean = clean.replace(/[\s._]+-[A-Za-z0-9]{2,20}$/, '')
  clean = clean.replace(/[._]+/g, ' ')
  clean = clean.replace(/\s*-\s*$/, '')
  return removeInvalidNameCharacters(clean)
}

export function normalizeTitle(text: string): string {
  if (!text || text.trim() === '') return 'Unknown'
  let clean = removeReleaseGroupPrefix(text)
  clean = clean.replace(/[._]+/g, ' ')
  clean = clean.replace(/\s+/g, ' ')
  clean = clean.replace(/^[\s.-]+|[\s.-]+$/g, '')
  return removeInvalidNameCharacters(clean)
}

export interface YearMatch {
  year: number
  index: number
  length: number
}

const YEAR_PATTERN = /(?<!\d)(19\d{2}|20\d{2})(?!\d)/g

export function getYearMatch(text: string): YearMatch | null {
  if (!text || text.trim() === '') return null
  const matches = [...text.matchAll(YEAR_PATTERN)]
  if (matches.length === 0) return null
  const last = matches[matches.length - 1]!
  return { year: Number(last[1]), index: last.index!, length: last[0].length }
}

interface QualityRule {
  pattern: RegExp
  value: string
}

const QUALITY_RULES: QualityRule[] = [
  { pattern: /(?<!\d)2160p(?!\d)|\bUHD\b/i, value: '2160p' },
  { pattern: /(?<!\d)1080p(?!\d)/i, value: '1080p' },
  { pattern: /(?<!\d)1080i(?!\d)/i, value: '1080i' },
  { pattern: /(?<!\d)720p(?!\d)/i, value: '720p' },
  { pattern: /\bBlu[\s._-]?Ray\b|\bBDRip\b|\bBRRip\b/i, value: 'BluRay' },
  { pattern: /\bWEB[\s._-]?DL\b/i, value: 'WEB-DL' },
  { pattern: /\bWEBRip\b/i, value: 'WEBRip' },
  { pattern: /\bHDTV\b/i, value: 'HDTV' },
  { pattern: /\bREMUX\b/i, value: 'Remux' },
  { pattern: /\b(?:x265|H[\s._-]?265|HEVC)\b/i, value: 'x265' },
  { pattern: /\b(?:x264|H[\s._-]?264)\b/i, value: 'x264' },
  { pattern: /\bAV1\b/i, value: 'AV1' },
  { pattern: /\b(?:Dolby[\s._-]?Vision|DoVi|DV)\b/i, value: 'Dolby Vision' },
  { pattern: /\bHDR10\+\b/i, value: 'HDR10+' },
  { pattern: /\bHDR10\b|\bHDR\b/i, value: 'HDR' },
  { pattern: /\bAtmos\b/i, value: 'Atmos' },
]

export function getQualityTag(text: string, enabled: boolean): string {
  if (!enabled || !text || text.trim() === '') return ''
  const tags: string[] = []
  for (const rule of QUALITY_RULES) {
    if (rule.pattern.test(text) && !tags.includes(rule.value)) {
      tags.push(rule.value)
    }
  }
  return tags.length === 0 ? '' : ` [${tags.join(' ')}]`
}

const PLEX_TAG_PATTERN = /\{(?:tmdb-\d+|tvdb-\d+|imdb-tt\d+|edition-[^{}]+)\}/gi

export function getPlexTags(text: string): string {
  if (!text || text.trim() === '') return ''
  const found: string[] = []
  for (const match of text.matchAll(PLEX_TAG_PATTERN)) {
    if (!found.includes(match[0])) found.push(match[0])
  }
  return found.length === 0 ? '' : ' ' + found.join(' ')
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/naming.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/naming.ts src/core/naming.test.ts
git commit -m "feat: port naming/release-noise/quality-tag logic to TypeScript"
```

---

### Task 4: `parseTvEpisode.ts`

**Files:**
- Create: `src/core/parseTvEpisode.ts`
- Test: `src/core/parseTvEpisode.test.ts`

**Interfaces:**
- Consumes: `getPlexTags`, `getQualityTag`, `getYearMatch`, `normalizeTitle`, `removeInvalidNameCharacters`, `removeReleaseNoise` from `./naming.ts` (Task 3); `isUnderPath`, `stripTrailingSep` from `./paths.ts` (Task 2); `ParsedTvEpisode` from `./types.ts` (Task 2).
- Produces: `interface SourceFile { fullPath: string; directoryName: string; baseName: string; extension: string; sizeBytes: number }` (also used by `parseMovie.ts` Task 5 and `planBuilder.ts` Task 8 — defined here since this is the first file that needs it); `parseTvEpisode(file: SourceFile, sourceRoot: string, keepQualityTags: boolean): ParsedTvEpisode | null`.

- [ ] **Step 1: Write the failing tests**

Create `src/core/parseTvEpisode.test.ts`:
```ts
import { describe, expect, test } from 'bun:test'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'

function file(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 500_000_000,
    ...overrides,
  }
}

describe('parseTvEpisode', () => {
  test('parses SxxEyy with show name and year in the stem', () => {
    const result = parseTvEpisode(
      file({ baseName: 'Breaking.Bad.2008.S01E02.1080p.BluRay.x264-GROUP' }),
      'C:\\Inbox',
      true,
    )
    expect(result?.title).toBe('Breaking Bad')
    expect(result?.year).toBe(2008)
    expect(result?.season).toBe(1)
    expect(result?.episode).toBe(2)
    expect(result?.episodeEnd).toBeNull()
    expect(result?.targetBaseName).toContain('S01E02')
    expect(result?.targetBaseName).toContain('[1080p BluRay x264]')
    expect(result?.confidence).toBe('High')
  })

  test('parses a double-episode range S01E02-E03', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show S01E02-E03' }), 'C:\\Inbox', false)
    expect(result?.episode).toBe(2)
    expect(result?.episodeEnd).toBe(3)
    expect(result?.targetBaseName).toContain('S01E02-E03')
  })

  test('parses the 1x02 alternate pattern', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show 1x02' }), 'C:\\Inbox', false)
    expect(result?.season).toBe(1)
    expect(result?.episode).toBe(2)
  })

  test('falls back to the parent folder name when the stem has no show name', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'S01E02',
        directoryName: 'C:\\Inbox\\Some Show\\Season 01',
        fullPath: 'C:\\Inbox\\Some Show\\Season 01\\S01E02.mkv',
      }),
      'C:\\Inbox',
      false,
    )
    expect(result?.title).toBe('Some Show')
  })

  test('falls back to an ancestor folder year when the stem has none', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'Some Show S01E02',
        directoryName: 'C:\\Inbox\\Some Show (2015)',
        fullPath: 'C:\\Inbox\\Some Show (2015)\\Some Show S01E02.mkv',
      }),
      'C:\\Inbox',
      false,
    )
    expect(result?.year).toBe(2015)
    expect(result?.confidence).toBe('High')
  })

  test('is Medium confidence with a warning when no year is found anywhere', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show S01E02' }), 'C:\\Inbox', false)
    expect(result?.year).toBeNull()
    expect(result?.confidence).toBe('Medium')
    expect(result?.warning).not.toBe('')
  })

  test('returns null when there is no episode pattern', () => {
    expect(parseTvEpisode(file({ baseName: 'Some Movie 2020' }), 'C:\\Inbox', false)).toBeNull()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/parseTvEpisode.test.ts`
Expected: FAIL — `parseTvEpisode.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/parseTvEpisode.ts`**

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
): ParsedTvEpisode | null {
  const stem = file.baseName
  const match = EPISODE_PATTERN.exec(stem) ?? ALT_EPISODE_PATTERN.exec(stem)
  if (!match?.groups) return null

  let showRaw = match.groups.show ?? ''
  if (showRaw.replace(/[\s._-]/g, '') === '') {
    showRaw = getSeriesNameFromParents(file, sourceRoot)
  }

  let year: number | null = null
  const showYearMatch = getYearMatch(showRaw)
  if (showYearMatch) {
    year = showYearMatch.year
    showRaw = showRaw.slice(0, showYearMatch.index)
  }
  if (year === null) {
    year = getYearFromAncestors(file, sourceRoot)
  }

  const showTitle = normalizeTitle(showRaw)
  if (showTitle === 'Unknown') return null

  const season = Number(match.groups.season)
  const episodeStart = Number(match.groups.ep1)
  const episodeEnd = match.groups.ep2 ? Number(match.groups.ep2) : null

  let episodeTitle = removeReleaseNoise((match.groups.after ?? '').replace(/^[\s._-]+|[\s._-]+$/g, ''))
  if (episodeTitle === 'Unknown') episodeTitle = ''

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
    warning: year === null ? 'Rok seriálu sa nenašiel; Plex ho odporúča uviesť.' : '',
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/parseTvEpisode.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/parseTvEpisode.ts src/core/parseTvEpisode.test.ts
git commit -m "feat: port TV episode parsing to TypeScript"
```

---

### Task 5: `parseMovie.ts`

**Files:**
- Create: `src/core/parseMovie.ts`
- Test: `src/core/parseMovie.test.ts`

**Interfaces:**
- Consumes: `getPlexTags`, `getQualityTag`, `getYearMatch`, `normalizeTitle`, `removeInvalidNameCharacters`, `removeReleaseNoise` from `./naming.ts` (Task 3); `SourceFile` from `./parseTvEpisode.ts` (Task 4); `ParsedMovie` from `./types.ts` (Task 2).
- Produces: `parseMovie(file: SourceFile, keepQualityTags: boolean): ParsedMovie | null`.

- [ ] **Step 1: Write the failing tests**

Create `src/core/parseMovie.test.ts`:
```ts
import { describe, expect, test } from 'bun:test'
import { parseMovie } from './parseMovie.ts'
import type { SourceFile } from './parseTvEpisode.ts'

function file(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 2_000_000_000,
    ...overrides,
  }
}

describe('parseMovie', () => {
  test('parses title and year from the stem, strips release noise for the folder name', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010.1080p.BluRay.x264-GROUP' }), true)
    expect(result?.mediaType).toBe('Movie')
    expect(result?.title).toBe('Inception')
    expect(result?.year).toBe(2010)
    expect(result?.folderName).toBe('Inception (2010)')
    expect(result?.targetBaseName).toBe('Inception (2010) [1080p BluRay x264]')
  })

  test('falls back to the parent folder year when the stem has none', () => {
    const result = parseMovie(
      file({
        baseName: 'movie',
        directoryName: 'C:\\Inbox\\Inception (2010)',
        fullPath: 'C:\\Inbox\\Inception (2010)\\movie.mkv',
      }),
      false,
    )
    expect(result?.title).toBe('Inception')
    expect(result?.year).toBe(2010)
  })

  test('returns null when no year is found anywhere', () => {
    expect(parseMovie(file({ baseName: 'Some Random Video' }), false)).toBeNull()
  })

  test('recognizes a Plex extra suffix and targets it as MovieExtra', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010.Trailer-trailer' }), false)
    expect(result?.mediaType).toBe('MovieExtra')
    expect(result?.targetBaseName).toBe('Trailer-trailer')
  })

  test('uses a generic extra description when the trailer segment is empty', () => {
    const result = parseMovie(file({ baseName: 'Inception.2010-trailer' }), false)
    expect(result?.targetBaseName).toBe('Inception Extra-trailer')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/parseMovie.test.ts`
Expected: FAIL — `parseMovie.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/parseMovie.ts`**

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

export function parseMovie(file: SourceFile, keepQualityTags: boolean): ParsedMovie | null {
  const stem = file.baseName
  const yearMatch = getYearMatch(stem)
  let titleRaw = ''
  let year: number | null = null
  let afterYear = ''

  if (yearMatch) {
    year = yearMatch.year
    titleRaw = stem.slice(0, yearMatch.index)
    afterYear = stem.slice(yearMatch.index + yearMatch.length)
  } else {
    const parentDirName = basename(file.directoryName)
    const parentYearMatch = getYearMatch(parentDirName)
    if (parentYearMatch) {
      year = parentYearMatch.year
      titleRaw = parentDirName.slice(0, parentYearMatch.index)
      afterYear = stem
    }
  }

  if (year === null) return null

  const title = normalizeTitle(titleRaw)
  if (title === 'Unknown') return null

  const plexTags = getPlexTags(`${file.directoryName} ${stem}`)
  const folderName = `${title} (${year})${plexTags}`

  const extraMatch = EXTRA_SUFFIX_PATTERN.exec(stem)
  const extraType = extraMatch ? `-${extraMatch[1]!.toLowerCase()}` : ''

  let targetBase: string
  if (extraType !== '') {
    let description = removeReleaseNoise(afterYear.replace(/^[\s._-]+|[\s._-]+$/g, ''))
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
    warning: '',
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/parseMovie.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/parseMovie.ts src/core/parseMovie.test.ts
git commit -m "feat: port movie parsing to TypeScript"
```

---

### Task 6: `config.ts` — load, resolve, validate `organizer.config.json`

**Files:**
- Create: `src/core/config.ts`
- Test: `src/core/config.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks (standalone).
- Produces: `interface ResolvedConfig { sourcePath: string; moviesPath: string; tvShowsPath: string; unmatchedPath: string; logsPath: string; contentType: 'Auto' | 'Movies' | 'TV'; includeSidecars: boolean; includeExactArtworkSidecars: boolean; keepQualityTags: boolean; skipSamples: boolean; minimumVideoSizeMB: number; moveUnmatched: boolean; removeEmptyFolders: boolean }`; `loadConfig(configPath: string): Promise<ResolvedConfig>`. Used by `planBuilder.ts` (Task 8) and the CLI (Task 16).

- [ ] **Step 1: Write the failing tests**

Create `src/core/config.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from './config.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-config-'))
  await mkdir(join(dir, 'inbox'), { recursive: true })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function writeConfig(overrides: Record<string, unknown>) {
  const configPath = join(dir, 'organizer.config.json')
  await writeFile(
    configPath,
    JSON.stringify({
      sourcePath: '.\\inbox',
      moviesPath: '.\\library\\Movies',
      tvShowsPath: '.\\library\\TV Shows',
      ...overrides,
    }),
    'utf8',
  )
  return configPath
}

describe('loadConfig', () => {
  test('resolves relative paths against the config file directory', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.sourcePath).toBe(join(dir, 'inbox'))
    expect(config.moviesPath).toBe(join(dir, 'library', 'Movies'))
  })

  test('applies defaults for omitted optional fields', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.contentType).toBe('Auto')
    expect(config.keepQualityTags).toBe(true)
    expect(config.minimumVideoSizeMB).toBe(20)
    expect(config.logsPath).toBe(join(dir, 'logs'))
  })

  test('throws when the config file does not exist', async () => {
    await expect(loadConfig(join(dir, 'missing.json'))).rejects.toThrow('neexistuje')
  })

  test('throws when a path still contains the CHANGE_ME placeholder', async () => {
    const configPath = await writeConfig({ sourcePath: 'CHANGE_ME' })
    await expect(loadConfig(configPath)).rejects.toThrow('CHANGE_ME')
  })

  test('throws when sourcePath does not exist on disk', async () => {
    const configPath = await writeConfig({ sourcePath: '.\\does-not-exist' })
    await expect(loadConfig(configPath)).rejects.toThrow('Zdrojový priečinok')
  })

  test('throws when moveUnmatched is true but unmatchedPath is empty', async () => {
    const configPath = await writeConfig({ moveUnmatched: true })
    await expect(loadConfig(configPath)).rejects.toThrow('unmatchedPath')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/config.test.ts`
Expected: FAIL — `config.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/config.ts`**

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

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/config.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/config.ts src/core/config.test.ts
git commit -m "feat: port config loading/validation to TypeScript with zod"
```

---

### Task 7: `csvLog.ts` — CSV read/write for run logs

**Files:**
- Create: `src/core/csvLog.ts`
- Test: `src/core/csvLog.test.ts`

**Interfaces:**
- Consumes: `PlanRow`, `PlanAction`, `PlanStatus`, `RunMode` from `./types.ts` (Task 2).
- Produces: `writeCsvLog(rows: PlanRow[]): string`, `parseCsvLog(text: string): PlanRow[]`, `saveRunLog(logsPath: string, fileName: string, rows: PlanRow[]): Promise<string>` (returns full path written), `readRunLog(logPath: string): Promise<PlanRow[]>`, `listRunLogs(logsPath: string): Promise<string[]>` (full paths, newest first, by filename sort since filenames embed `RunId` = `yyyyMMdd-HHmmss`). Used by `planBuilder.ts`/`applyPlan.ts` (Task 8, 9) and the `UndoPicker` TUI screen (Task 15).

- [ ] **Step 1: Write the failing tests**

Create `src/core/csvLog.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listRunLogs, parseCsvLog, readRunLog, saveRunLog, writeCsvLog } from './csvLog.ts'
import type { PlanRow } from './types.ts'

const sampleRow: PlanRow = {
  runId: '20260101-120000',
  timestamp: '2026-01-01T12:00:00',
  mode: 'Apply',
  action: 'Move',
  mediaType: 'Movie',
  source: 'C:\\Inbox\\Movie, Part "One".mkv',
  destination: 'C:\\Library\\Movies\\Movie (2020)\\Movie (2020).mkv',
  status: 'Moved',
  confidence: 'High',
  reason: '',
}

describe('writeCsvLog / parseCsvLog round trip', () => {
  test('quotes fields containing commas and quotes, and round-trips them', () => {
    const csv = writeCsvLog([sampleRow])
    expect(csv).toContain('"C:\\Inbox\\Movie, Part ""One"".mkv"')
    const [parsedRow] = parseCsvLog(csv)
    expect(parsedRow).toEqual(sampleRow)
  })

  test('parses an empty log (header only) to an empty array', () => {
    expect(parseCsvLog(writeCsvLog([]))).toEqual([])
  })
})

describe('saveRunLog / readRunLog / listRunLogs', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-csvlog-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('writes a log file under logsPath and reads it back', async () => {
    const fullPath = await saveRunLog(dir, 'plex-organizer-20260101-120000-apply.csv', [sampleRow])
    expect(fullPath).toBe(join(dir, 'plex-organizer-20260101-120000-apply.csv'))
    const rows = await readRunLog(fullPath)
    expect(rows).toEqual([sampleRow])
  })

  test('lists log files newest first', async () => {
    await saveRunLog(dir, 'plex-organizer-20260101-120000-preview.csv', [sampleRow])
    await saveRunLog(dir, 'plex-organizer-20260202-090000-apply.csv', [sampleRow])
    const logs = await listRunLogs(dir)
    expect(logs[0]).toContain('20260202-090000')
    expect(logs[1]).toContain('20260101-120000')
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/csvLog.test.ts`
Expected: FAIL — `csvLog.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/csvLog.ts`**

```ts
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanRow } from './types.ts'

const CSV_COLUMNS = [
  'RunId',
  'Timestamp',
  'Mode',
  'Action',
  'MediaType',
  'Source',
  'Destination',
  'Status',
  'Confidence',
  'Reason',
] as const

function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

function rowToFields(row: PlanRow): string[] {
  return [
    row.runId,
    row.timestamp,
    row.mode,
    row.action,
    row.mediaType,
    row.source,
    row.destination,
    row.status,
    row.confidence,
    row.reason,
  ]
}

export function writeCsvLog(rows: PlanRow[]): string {
  const header = CSV_COLUMNS.join(',')
  const lines = rows.map((row) => rowToFields(row).map(escapeCsvField).join(','))
  return [header, ...lines].join('\r\n') + '\r\n'
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = []
  let field = ''
  let row: string[] = []
  let inQuotes = false
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += char
      i += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (char === '\r') {
      i += 1
      continue
    }
    if (char === '\n') {
      row.push(field)
      rows.push(row)
      field = ''
      row = []
      i += 1
      continue
    }
    field += char
    i += 1
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

export function parseCsvLog(text: string): PlanRow[] {
  const rows = parseCsvText(text)
  if (rows.length === 0) return []
  const [, ...dataRows] = rows
  return dataRows
    .filter((fields) => fields.length > 1 || (fields[0] ?? '') !== '')
    .map((fields) => ({
      runId: fields[0] ?? '',
      timestamp: fields[1] ?? '',
      mode: (fields[2] ?? '') as PlanRow['mode'],
      action: (fields[3] ?? '') as PlanRow['action'],
      mediaType: (fields[4] ?? '') as PlanRow['mediaType'],
      source: fields[5] ?? '',
      destination: fields[6] ?? '',
      status: (fields[7] ?? '') as PlanRow['status'],
      confidence: (fields[8] ?? '') as PlanRow['confidence'],
      reason: fields[9] ?? '',
    }))
}

export async function saveRunLog(logsPath: string, fileName: string, rows: PlanRow[]): Promise<string> {
  await mkdir(logsPath, { recursive: true })
  const fullPath = join(logsPath, fileName)
  await writeFile(fullPath, writeCsvLog(rows), 'utf8')
  return fullPath
}

export async function readRunLog(logPath: string): Promise<PlanRow[]> {
  return parseCsvLog(await readFile(logPath, 'utf8'))
}

export async function listRunLogs(logsPath: string): Promise<string[]> {
  let entries: string[]
  try {
    entries = await readdir(logsPath)
  } catch {
    return []
  }
  return entries
    .filter((name) => name.startsWith('plex-organizer-') && name.endsWith('.csv'))
    .sort((a, b) => b.localeCompare(a))
    .map((name) => join(logsPath, name))
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/csvLog.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/csvLog.ts src/core/csvLog.test.ts
git commit -m "feat: add CSV run-log read/write"
```

---

### Task 8: `planBuilder.ts` — scan source folder and build the move plan

**Files:**
- Create: `src/core/planBuilder.ts`
- Test: `src/core/planBuilder.test.ts`

**Interfaces:**
- Consumes: `SourceFile` from `./parseTvEpisode.ts` (Task 4); `parseTvEpisode` from `./parseTvEpisode.ts` (Task 4); `parseMovie` from `./parseMovie.ts` (Task 5); `ResolvedConfig` from `./config.ts` (Task 6); `isUnderPath`, `stripTrailingSep`, `samePath` from `./paths.ts` (Task 2); `PlanRow` from `./types.ts` (Task 2).
- Produces: `scanSourceFiles(sourcePath: string): Promise<SourceFile[]>`; `interface ComputePlanInput { allFiles: SourceFile[]; config: ResolvedConfig; runId: string; timestamp: string; mode: RunMode; destinationExists: (path: string) => boolean }`; `computePlan(input: ComputePlanInput): PlanRow[]` (pure — no fs access, `destinationExists` is required precisely because "does this destination already exist" is real-filesystem context the function cannot know on its own); `buildPlan(config: ResolvedConfig, runId: string, timestamp: string, mode: RunMode): Promise<PlanRow[]>` (composes `scanSourceFiles` + real `existsSync` + `computePlan` for the CLI, Task 16).

This is the largest core module — it is the direct TypeScript port of the scan/plan section of `plex-media-organizer.ps1` (lines 538-688 of the original script). Splitting scanning (I/O) from `computePlan` (pure) is what makes it testable without touching a real filesystem for the bulk of the test cases.

- [ ] **Step 1: Write the failing tests**

Create `src/core/planBuilder.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { computePlan, scanSourceFiles, type ComputePlanInput } from './planBuilder.ts'
import type { ResolvedConfig } from './config.ts'
import type { SourceFile } from './parseTvEpisode.ts'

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

function run(input: Partial<ComputePlanInput> & { allFiles: SourceFile[] }) {
  return computePlan({
    config: baseConfig(),
    runId: '20260101-120000',
    timestamp: '2026-01-01T12:00:00',
    mode: 'Preview',
    destinationExists: () => false,
    ...input,
  })
}

describe('computePlan', () => {
  test('plans a movie move to the Plex-convention path', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.1080p.BluRay.x264-GROUP.mkv',
      baseName: 'Inception.2010.1080p.BluRay.x264-GROUP',
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('Planned')
    expect(row?.mediaType).toBe('Movie')
    expect(row?.destination).toBe(
      'C:\\Library\\Movies\\Inception (2010)\\Inception (2010) [1080p BluRay x264].mkv',
    )
  })

  test('plans a TV episode move into its season folder', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Some Show S01E02.mkv',
      baseName: 'Some Show S01E02',
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.mediaType).toBe('TV')
    expect(row?.destination).toContain('C:\\Library\\TV Shows\\Some Show\\Season 01\\')
  })

  test('skips a sample video under the size threshold', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\movie.2020.sample.mkv',
      baseName: 'movie.2020.sample',
      sizeBytes: 10_000_000,
    })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('Skipped')
  })

  test('marks an unparseable file NeedsReview when moveUnmatched is off', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\random.mkv', baseName: 'random' })
    const [row] = run({ allFiles: [file] })
    expect(row?.status).toBe('NeedsReview')
    expect(row?.destination).toBe('')
  })

  test('plans an unmatched-bucket move when moveUnmatched is on', () => {
    const file = sourceFile({ fullPath: 'C:\\Inbox\\random.mkv', baseName: 'random' })
    const [row] = run({
      allFiles: [file],
      config: baseConfig({ moveUnmatched: true, unmatchedPath: 'C:\\Library\\_Needs Review' }),
    })
    expect(row?.status).toBe('Planned')
    expect(row?.action).toBe('MoveUnmatched')
    expect(row?.destination).toBe('C:\\Library\\_Needs Review\\Unmatched\\random.mkv')
  })

  test('marks a file already at its target path AlreadyCorrect', () => {
    const file = sourceFile({
      fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv',
      directoryName: 'C:\\Library\\Movies\\Inception (2010)',
      baseName: 'Inception.2010',
    })
    const [row] = run({
      allFiles: [file],
      config: baseConfig({ sourcePath: 'C:\\Library\\Movies', keepQualityTags: false }),
    })
    expect(row?.status).toBe('AlreadyCorrect')
  })

  test('flags a conflict when the destination already exists on disk', () => {
    const file = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.mkv',
      baseName: 'Inception.2010',
    })
    const [row] = run({ allFiles: [file], destinationExists: () => true })
    expect(row?.status).toBe('Conflict')
  })

  test('flags a conflict when two files plan the same destination', () => {
    const fileA = sourceFile({ fullPath: 'C:\\Inbox\\a\\Inception.2010.mkv', directoryName: 'C:\\Inbox\\a', baseName: 'Inception.2010' })
    const fileB = sourceFile({ fullPath: 'C:\\Inbox\\b\\Inception.2010.mkv', directoryName: 'C:\\Inbox\\b', baseName: 'Inception.2010' })
    const rows = run({ allFiles: [fileA, fileB] })
    expect(rows[0]?.status).toBe('Planned')
    expect(rows[1]?.status).toBe('Conflict')
  })

  test('excludes files already under the configured movies destination', () => {
    const file = sourceFile({
      fullPath: 'C:\\Library\\Movies\\Inception (2010)\\Inception (2010).mkv',
      directoryName: 'C:\\Library\\Movies\\Inception (2010)',
      baseName: 'Inception (2010)',
    })
    const rows = run({ allFiles: [file] })
    expect(rows).toHaveLength(0)
  })

  test('plans a matching subtitle sidecar alongside its video', () => {
    const video = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.mkv',
      baseName: 'Inception.2010',
    })
    const subtitle = sourceFile({
      fullPath: 'C:\\Inbox\\Inception.2010.en.srt',
      baseName: 'Inception.2010.en',
      extension: '.srt',
    })
    const rows = run({ allFiles: [video, subtitle] })
    const sidecarRow = rows.find((row) => row.action === 'MoveSidecar')
    expect(sidecarRow?.status).toBe('Planned')
    expect(sidecarRow?.destination).toBe('C:\\Library\\Movies\\Inception (2010)\\Inception (2010).en.srt')
  })
})

describe('scanSourceFiles', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-scan-'))
    await mkdir(join(dir, 'Show', 'Season 01'), { recursive: true })
    await writeFile(join(dir, 'Inception.2010.mkv'), '')
    await writeFile(join(dir, 'Show', 'Season 01', 'Show.S01E01.mkv'), '')
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('recursively lists every file with size and split name/extension', async () => {
    const files = await scanSourceFiles(dir)
    expect(files).toHaveLength(2)
    const nested = files.find((file) => file.baseName === 'Show.S01E01')
    expect(nested?.extension).toBe('.mkv')
    expect(nested?.directoryName).toBe(join(dir, 'Show', 'Season 01'))
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/planBuilder.test.ts`
Expected: FAIL — `planBuilder.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/planBuilder.ts`**

```ts
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ResolvedConfig } from './config.ts'
import { parseMovie } from './parseMovie.ts'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'
import { isUnderPath, stripTrailingSep } from './paths.ts'
import type { PlanRow, RunMode } from './types.ts'

export type { SourceFile } from './parseTvEpisode.ts'

const VIDEO_EXTENSIONS = new Set([
  '.mkv', '.mp4', '.m4v', '.avi', '.mov', '.wmv', '.ts', '.m2ts',
  '.mpg', '.mpeg', '.webm', '.flv', '.vob',
])
const SUBTITLE_EXTENSIONS = new Set(['.srt', '.ass', '.ssa', '.vtt', '.sub', '.idx', '.smi'])
const EXACT_SIDECAR_EXTENSIONS = new Set(['.nfo', '.xml', '.jpg', '.jpeg', '.png'])
const SAMPLE_PATTERN = /(^|[\s._-])sample($|[\s._-])/i

export async function scanSourceFiles(sourcePath: string): Promise<SourceFile[]> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const files: SourceFile[] = []
  for (const relativePath of relativePaths) {
    const fullPath = join(sourcePath, relativePath)
    const fileStat = await stat(fullPath)
    if (!fileStat.isFile()) continue
    const ext = extname(fullPath).toLowerCase()
    files.push({
      fullPath,
      directoryName: dirname(fullPath),
      baseName: basename(fullPath, ext),
      extension: ext,
      sizeBytes: fileStat.size,
    })
  }
  return files
}

function groupByDirectory(files: SourceFile[]): Map<string, SourceFile[]> {
  const map = new Map<string, SourceFile[]>()
  for (const file of files) {
    const key = file.directoryName.toLowerCase()
    const list = map.get(key)
    if (list) list.push(file)
    else map.set(key, [file])
  }
  return map
}

function isExcluded(file: SourceFile, excludedRoots: string[], sourcePath: string): boolean {
  for (const root of excludedRoots) {
    const rootIsSource = stripTrailingSep(root).toLowerCase() === stripTrailingSep(sourcePath).toLowerCase()
    if (!rootIsSource && isUnderPath(file.fullPath, root)) return true
  }
  return false
}

interface MappingEntry {
  original: SourceFile
  targetPath: string
  targetDirectory: string
  targetBaseName: string
  mediaType: 'Movie' | 'MovieExtra' | 'TV'
  confidence: 'High' | 'Medium'
}

export interface ComputePlanInput {
  allFiles: SourceFile[]
  config: ResolvedConfig
  runId: string
  timestamp: string
  mode: RunMode
  destinationExists: (path: string) => boolean
}

export function computePlan(input: ComputePlanInput): PlanRow[] {
  const { allFiles, config, runId, timestamp, mode, destinationExists } = input
  const plan: PlanRow[] = []
  const mapping = new Map<string, MappingEntry>()
  const plannedTargets = new Set<string>()
  const filesByDirectory = groupByDirectory(allFiles)

  const excludedRoots = [config.moviesPath, config.tvShowsPath]
  if (config.unmatchedPath !== '') excludedRoots.push(config.unmatchedPath)

  const videoFiles = allFiles.filter(
    (file) => VIDEO_EXTENSIONS.has(file.extension) && !isExcluded(file, excludedRoots, config.sourcePath),
  )
  const sampleThresholdBytes = config.minimumVideoSizeMB * 1024 * 1024

  for (const file of videoFiles) {
    if (config.skipSamples && SAMPLE_PATTERN.test(file.baseName) && file.sizeBytes < sampleThresholdBytes) {
      plan.push({
        runId, timestamp, mode, action: 'Skip', mediaType: 'Unknown',
        source: file.fullPath, destination: '', status: 'Skipped',
        reason: `Sample pod ${config.minimumVideoSizeMB} MB`, confidence: 'High',
      })
      continue
    }

    let parsed = null
    if (config.contentType === 'TV' || config.contentType === 'Auto') {
      parsed = parseTvEpisode(file, config.sourcePath, config.keepQualityTags)
    }
    if (!parsed && (config.contentType === 'Movies' || config.contentType === 'Auto')) {
      parsed = parseMovie(file, config.keepQualityTags)
    }

    if (!parsed) {
      let destination = ''
      let status: PlanRow['status'] = 'NeedsReview'
      let reason = 'Nenašiel sa bezpečný vzor: film potrebuje rok; seriál potrebuje SxxEyy alebo 1x02.'

      if (config.moveUnmatched) {
        destination = join(config.unmatchedPath, 'Unmatched', file.baseName + file.extension)
        status = 'Planned'
        reason += ' Súbor bude presunutý do Unmatched.'
      }

      plan.push({
        runId, timestamp, mode, action: config.moveUnmatched ? 'MoveUnmatched' : 'Review',
        mediaType: 'Unknown', source: file.fullPath, destination, status,
        confidence: 'Low', reason,
      })
      continue
    }

    const targetDirectory =
      parsed.mediaType === 'TV'
        ? join(config.tvShowsPath, parsed.folderName, parsed.seasonFolder)
        : join(config.moviesPath, parsed.folderName)
    const targetPath = join(targetDirectory, parsed.targetBaseName + file.extension)
    const isSamePath = stripTrailingSep(file.fullPath).toLowerCase() === stripTrailingSep(targetPath).toLowerCase()
    const targetBaseNameNoExt = basename(targetPath, file.extension)

    if (isSamePath) {
      plan.push({
        runId, timestamp, mode, action: 'None', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'AlreadyCorrect',
        confidence: parsed.confidence, reason: parsed.warning,
      })
      mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
        original: file, targetPath, targetDirectory,
        targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
      })
      continue
    }

    if (destinationExists(targetPath) || plannedTargets.has(targetPath.toLowerCase())) {
      plan.push({
        runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
        source: file.fullPath, destination: targetPath, status: 'Conflict',
        confidence: parsed.confidence, reason: 'Cieľ už existuje alebo ho plánuje iný súbor; nič sa neprepíše.',
      })
      continue
    }

    plannedTargets.add(targetPath.toLowerCase())
    plan.push({
      runId, timestamp, mode, action: 'Move', mediaType: parsed.mediaType,
      source: file.fullPath, destination: targetPath, status: 'Planned',
      confidence: parsed.confidence, reason: parsed.warning,
    })
    mapping.set(`${file.directoryName}|${file.baseName}`.toLowerCase(), {
      original: file, targetPath, targetDirectory,
      targetBaseName: targetBaseNameNoExt, mediaType: parsed.mediaType, confidence: parsed.confidence,
    })
  }

  if (config.includeSidecars) {
    for (const media of mapping.values()) {
      const sourceFile = media.original
      const siblings = filesByDirectory.get(sourceFile.directoryName.toLowerCase()) ?? []

      for (const sidecar of siblings) {
        if (sidecar.fullPath.toLowerCase() === sourceFile.fullPath.toLowerCase()) continue

        const ext = sidecar.extension
        const isSubtitle = SUBTITLE_EXTENSIONS.has(ext)
        const isExactSidecar =
          config.includeExactArtworkSidecars &&
          EXACT_SIDECAR_EXTENSIONS.has(ext) &&
          sidecar.baseName.toLowerCase() === sourceFile.baseName.toLowerCase()

        if (!isSubtitle && !isExactSidecar) continue
        if (isSubtitle && !sidecar.baseName.toLowerCase().startsWith(sourceFile.baseName.toLowerCase())) continue

        let suffix = ''
        if (isSubtitle && sidecar.baseName.length > sourceFile.baseName.length) {
          suffix = sidecar.baseName.slice(sourceFile.baseName.length)
          if (!/^[._-]/.test(suffix)) suffix = '.' + suffix
        }

        const sidecarTarget = join(media.targetDirectory, media.targetBaseName + suffix + ext)
        if (sidecar.fullPath.toLowerCase() === sidecarTarget.toLowerCase()) continue

        if (destinationExists(sidecarTarget) || plannedTargets.has(sidecarTarget.toLowerCase())) {
          plan.push({
            runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
            source: sidecar.fullPath, destination: sidecarTarget, status: 'Conflict',
            confidence: media.confidence, reason: 'Cieľový sidecar už existuje; nič sa neprepíše.',
          })
          continue
        }

        plannedTargets.add(sidecarTarget.toLowerCase())
        plan.push({
          runId, timestamp, mode, action: 'MoveSidecar', mediaType: 'Sidecar',
          source: sidecar.fullPath, destination: sidecarTarget, status: 'Planned',
          confidence: media.confidence, reason: `Sidecar pre ${basename(sourceFile.fullPath)}`,
        })
      }
    }
  }

  return plan
}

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

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/planBuilder.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/planBuilder.ts src/core/planBuilder.test.ts
git commit -m "feat: port scan + plan building to TypeScript"
```

---

### Task 9: `applyPlan.ts` — execute moves and empty-folder cleanup

**Files:**
- Create: `src/core/applyPlan.ts`
- Test: `src/core/applyPlan.test.ts`

**Interfaces:**
- Consumes: `PlanRow`, `RunMode` from `./types.ts` (Task 2).
- Produces: `applyPlanRow(row: PlanRow): Promise<PlanRow>` (applies a single `Planned` row, returns it updated to `Moved`/`Failed`/`Conflict`; returns non-`Planned` rows unchanged — this is what the `ApplyProgress` screen, Task 14, calls per-row to stream live status); `applyPlan(plan: PlanRow[]): Promise<PlanRow[]>` (batch helper built on `applyPlanRow`, used by tests and any non-interactive path); `removeEmptyFolders(sourcePath: string, context: { runId: string; timestamp: string; mode: RunMode }): Promise<PlanRow[]>` (returns `RemoveDirectory` rows to append to the log). Used by the CLI (Task 16).

- [ ] **Step 1: Write the failing tests**

Create `src/core/applyPlan.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyPlan, removeEmptyFolders } from './applyPlan.ts'
import type { PlanRow } from './types.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-apply-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: '', destination: '', status: 'Planned', confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('applyPlan', () => {
  test('moves a Planned file and marks it Moved', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'out', 'movie.mkv')
    await writeFile(source, 'content')

    const [result] = await applyPlan([row({ source, destination })])
    expect(result?.status).toBe('Moved')
    await expect(access(destination)).resolves.toBeUndefined()
    await expect(access(source)).rejects.toThrow()
  })

  test('leaves non-Planned rows untouched', async () => {
    const skipped = row({ status: 'Skipped', source: join(dir, 'nope.mkv') })
    const [result] = await applyPlan([skipped])
    expect(result).toEqual(skipped)
  })

  test('marks Failed when the source no longer exists', async () => {
    const [result] = await applyPlan([
      row({ source: join(dir, 'missing.mkv'), destination: join(dir, 'out', 'missing.mkv') }),
    ])
    expect(result?.status).toBe('Failed')
    expect(result?.reason).toContain('neexistuje')
  })

  test('marks Conflict when the destination appeared during the run', async () => {
    const source = join(dir, 'movie.mkv')
    const destination = join(dir, 'movie-out.mkv')
    await writeFile(source, 'content')
    await writeFile(destination, 'already here')

    const [result] = await applyPlan([row({ source, destination })])
    expect(result?.status).toBe('Conflict')
  })
})

describe('removeEmptyFolders', () => {
  test('removes empty directories deepest-first and reports them', async () => {
    await mkdir(join(dir, 'a', 'b'), { recursive: true })
    await writeFile(join(dir, 'a', 'keep.txt'), 'x')

    const rows = await removeEmptyFolders(dir, { runId: 'r1', timestamp: 't1', mode: 'Apply' })
    expect(rows.some((r) => r.source === join(dir, 'a', 'b') && r.status === 'Removed')).toBe(true)

    const remaining = await readdir(join(dir, 'a'))
    expect(remaining).toEqual(['keep.txt'])
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/applyPlan.test.ts`
Expected: FAIL — `applyPlan.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/applyPlan.ts`**

```ts
import { access, mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PlanRow, RunMode } from './types.ts'

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function applyPlanRow(row: PlanRow): Promise<PlanRow> {
  if (row.status !== 'Planned') return row
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Failed', reason: 'Zdroj už neexistuje.' }
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Cieľ vznikol počas behu; nič sa neprepísalo.' }
  }
  try {
    await mkdir(dirname(row.destination), { recursive: true })
    await rename(row.source, row.destination)
    return { ...row, status: 'Moved' }
  } catch (error) {
    return { ...row, status: 'Failed', reason: error instanceof Error ? error.message : String(error) }
  }
}

export async function applyPlan(plan: PlanRow[]): Promise<PlanRow[]> {
  const result: PlanRow[] = []
  for (const row of plan) {
    result.push(await applyPlanRow(row))
  }
  return result
}

async function listDirectoriesDeepestFirst(sourcePath: string): Promise<string[]> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const directories: string[] = []
  for (const relativePath of relativePaths) {
    const fullPath = join(sourcePath, relativePath)
    const info = await stat(fullPath)
    if (info.isDirectory()) directories.push(fullPath)
  }
  return directories.sort((a, b) => b.length - a.length)
}

export async function removeEmptyFolders(
  sourcePath: string,
  context: { runId: string; timestamp: string; mode: RunMode },
): Promise<PlanRow[]> {
  const rows: PlanRow[] = []
  const directories = await listDirectoriesDeepestFirst(sourcePath)
  for (const directory of directories) {
    const entries = await readdir(directory)
    if (entries.length > 0) continue
    try {
      await rmdir(directory)
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Removed',
        confidence: 'High', reason: 'Prázdny priečinok.',
      })
    } catch (error) {
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Failed',
        confidence: 'High', reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return rows
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/applyPlan.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/applyPlan.ts src/core/applyPlan.test.ts
git commit -m "feat: port apply/move execution and empty-folder cleanup to TypeScript"
```

---

### Task 10: `undoPlan.ts` — reverse moves from a run log

**Files:**
- Create: `src/core/undoPlan.ts`
- Test: `src/core/undoPlan.test.ts`

**Interfaces:**
- Consumes: `PlanRow` from `./types.ts` (Task 2).
- Produces: `interface UndoRow { source: string; destination: string; status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Failed'; reason: string }`; `buildUndoPlan(logRows: PlanRow[]): UndoRow[]` (pure — reverses `Moved` rows with a reversible action, newest-applied first); `checkUndoRow(row: UndoRow): Promise<UndoRow>` (I/O: re-checks existence right before acting); `applyUndoRow(row: UndoRow): Promise<UndoRow>` (I/O: performs the reverse move). Used by the `UndoPicker` screen (Task 15).

- [ ] **Step 1: Write the failing tests**

Create `src/core/undoPlan.test.ts`:
```ts
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyUndoRow, buildUndoPlan, checkUndoRow } from './undoPlan.ts'
import type { PlanRow } from './types.ts'

function row(overrides: Partial<PlanRow>): PlanRow {
  return {
    runId: 'r1', timestamp: 't1', mode: 'Apply', action: 'Move', mediaType: 'Movie',
    source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv', status: 'Moved',
    confidence: 'High', reason: '',
    ...overrides,
  }
}

describe('buildUndoPlan', () => {
  test('reverses source/destination and skips non-Moved rows', () => {
    const rows = [
      row({ source: 'C:\\Inbox\\a.mkv', destination: 'C:\\Library\\a.mkv' }),
      row({ status: 'Failed' }),
      row({ source: 'C:\\Inbox\\a.srt', destination: 'C:\\Library\\a.srt', action: 'MoveSidecar' }),
    ]
    const undoRows = buildUndoPlan(rows)
    expect(undoRows).toHaveLength(2)
    expect(undoRows[0]).toEqual({ source: 'C:\\Library\\a.srt', destination: 'C:\\Inbox\\a.srt', status: 'Pending', reason: '' })
    expect(undoRows[1]).toEqual({ source: 'C:\\Library\\a.mkv', destination: 'C:\\Inbox\\a.mkv', status: 'Pending', reason: '' })
  })

  test('excludes rows whose action is not reversible', () => {
    const rows = [row({ action: 'RemoveDirectory', status: 'Removed' })]
    expect(buildUndoPlan(rows)).toHaveLength(0)
  })
})

describe('checkUndoRow / applyUndoRow', () => {
  let dir: string

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexorg-undo-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  test('marks Skipped when the current file no longer exists', async () => {
    const result = await checkUndoRow({
      source: join(dir, 'missing.mkv'), destination: join(dir, 'orig.mkv'), status: 'Pending', reason: '',
    })
    expect(result.status).toBe('Skipped')
  })

  test('marks Conflict when the original path already exists', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'orig.mkv')
    await writeFile(current, 'x')
    await writeFile(original, 'y')
    const result = await checkUndoRow({ source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Conflict')
  })

  test('applyUndoRow moves the file back and marks Moved', async () => {
    const current = join(dir, 'current.mkv')
    const original = join(dir, 'nested', 'orig.mkv')
    await writeFile(current, 'x')
    const result = await applyUndoRow({ source: current, destination: original, status: 'Pending', reason: '' })
    expect(result.status).toBe('Moved')
    await expect(access(original)).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bun test src/core/undoPlan.test.ts`
Expected: FAIL — `undoPlan.ts` does not exist yet.

- [ ] **Step 3: Write `src/core/undoPlan.ts`**

```ts
import { access, mkdir, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PlanRow } from './types.ts'

export interface UndoRow {
  source: string
  destination: string
  status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Failed'
  reason: string
}

const REVERSIBLE_ACTIONS = new Set<PlanRow['action']>(['Move', 'MoveSidecar', 'MoveUnmatched'])

export function buildUndoPlan(logRows: PlanRow[]): UndoRow[] {
  const movedRows = logRows.filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
  return [...movedRows].reverse().map((row) => ({
    source: row.destination,
    destination: row.source,
    status: 'Pending',
    reason: '',
  }))
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function checkUndoRow(row: UndoRow): Promise<UndoRow> {
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Skipped', reason: 'Cieľ už neexistuje.' }
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Pôvodná cesta už existuje.' }
  }
  return row
}

export async function applyUndoRow(row: UndoRow): Promise<UndoRow> {
  const checked = await checkUndoRow(row)
  if (checked.status !== 'Pending') return checked
  await mkdir(dirname(checked.destination), { recursive: true })
  await rename(checked.source, checked.destination)
  return { ...checked, status: 'Moved' }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `bun test src/core/undoPlan.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Commit**

```bash
git add src/core/undoPlan.ts src/core/undoPlan.test.ts
git commit -m "feat: port undo-from-log to TypeScript"
```

---

## TUI layer

The `src/core/` layer above is fully ported and unit/integration tested. From here on, tasks build the Ink screens on top of it. Per the Global Constraints, TUI tasks are verified with a typecheck (`bunx tsc`) rather than automated rendering tests — full manual click-through of every screen happens once, end-to-end, in Task 16.

### Task 11: Shared TUI components — `StatusBadge`, `ConfirmGate`, `PlanTable`

**Files:**
- Create: `src/tui/components/StatusBadge.tsx`
- Create: `src/tui/components/ConfirmGate.tsx`
- Create: `src/tui/components/PlanTable.tsx`

**Interfaces:**
- Consumes: `PlanRow`, `PlanStatus` from `../../core/types.ts` (Task 2).
- Produces: `StatusBadge({ status: PlanStatus }): JSX.Element`; `ConfirmGate({ word: string; onConfirm: () => void; onCancel: () => void }): JSX.Element`; `PlanTable({ rows: PlanRow[]; excludedSources?: Set<string>; onToggleExclude?: (source: string) => void; visibleRowCount?: number }): JSX.Element`. Used by `PlanReview` (Task 13) and `UndoPicker` (Task 15).

No interactive table/select-list in the Ink ecosystem supports scrollable + toggleable rows out of the box (`ink-table` only renders a static table), so `PlanTable` is a small hand-rolled component built on Ink's own `useInput`/`Box`/`Text` primitives rather than an added dependency. `ink-select-input` and `ink-text-input` *are* reached for in later tasks (Task 12, 15) where they directly fit (single-choice menus, single-line text entry).

- [ ] **Step 1: Add TUI input dependencies**

Run:
```bash
bun add ink-select-input ink-text-input
```

- [ ] **Step 2: Write `src/tui/components/StatusBadge.tsx`**

```tsx
import { Text } from 'ink'
import type { PlanStatus } from '../../core/types.ts'

const STATUS_COLORS: Record<PlanStatus, string> = {
  Planned: 'cyan',
  Skipped: 'gray',
  NeedsReview: 'yellow',
  AlreadyCorrect: 'green',
  Conflict: 'red',
  Moved: 'green',
  Failed: 'red',
  Removed: 'green',
}

export function StatusBadge({ status }: { status: PlanStatus }) {
  return <Text color={STATUS_COLORS[status]}>{status}</Text>
}
```

- [ ] **Step 3: Write `src/tui/components/ConfirmGate.tsx`**

```tsx
import { useState } from 'react'
import { Box, Text } from 'ink'
import TextInput from 'ink-text-input'

export interface ConfirmGateProps {
  word: string
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmGate({ word, onConfirm, onCancel }: ConfirmGateProps) {
  const [value, setValue] = useState('')

  return (
    <Box flexDirection="column">
      <Text>
        Pre pokračovanie napíš presne <Text bold>{word}</Text> (Esc = zrušiť):
      </Text>
      <TextInput
        value={value}
        onChange={setValue}
        onSubmit={(submitted) => {
          if (submitted.trim() === word) onConfirm()
          else onCancel()
        }}
      />
    </Box>
  )
}
```

- [ ] **Step 4: Write `src/tui/components/PlanTable.tsx`**

```tsx
import { useState } from 'react'
import { Box, Text, useInput } from 'ink'
import type { PlanRow, PlanStatus } from '../../core/types.ts'
import { StatusBadge } from './StatusBadge.tsx'

export interface PlanTableProps {
  rows: PlanRow[]
  excludedSources?: Set<string>
  onToggleExclude?: (source: string) => void
  visibleRowCount?: number
}

const FILTER_OPTIONS: Array<PlanStatus | 'All'> = [
  'All', 'Planned', 'Conflict', 'NeedsReview', 'Skipped', 'AlreadyCorrect',
]

export function PlanTable({ rows, excludedSources, onToggleExclude, visibleRowCount = 15 }: PlanTableProps) {
  const [cursor, setCursor] = useState(0)
  const [filterIndex, setFilterIndex] = useState(0)
  const filter = FILTER_OPTIONS[filterIndex]!
  const filteredRows = filter === 'All' ? rows : rows.filter((row) => row.status === filter)
  const maxScroll = Math.max(0, filteredRows.length - visibleRowCount)
  const scrollOffset = Math.max(0, Math.min(cursor, maxScroll))
  const visibleRows = filteredRows.slice(scrollOffset, scrollOffset + visibleRowCount)

  useInput((input, key) => {
    if (key.downArrow) setCursor((c) => Math.min(c + 1, Math.max(0, filteredRows.length - 1)))
    if (key.upArrow) setCursor((c) => Math.max(c - 1, 0))
    if (input === 'f') {
      setFilterIndex((i) => (i + 1) % FILTER_OPTIONS.length)
      setCursor(0)
    }
    if (input === ' ' && onToggleExclude) {
      const row = filteredRows[cursor]
      if (row) onToggleExclude(row.source)
    }
  })

  return (
    <Box flexDirection="column">
      <Text dimColor>
        Filter: {filter} (f = zmeniť, ↑↓ = pohyb{onToggleExclude ? ', medzerník = vylúčiť riadok' : ''})
      </Text>
      {visibleRows.map((row, index) => {
        const absoluteIndex = scrollOffset + index
        const isSelected = absoluteIndex === cursor
        const isExcluded = excludedSources?.has(row.source) ?? false
        return (
          <Text key={`${row.source}->${row.destination}`} inverse={isSelected}>
            {isExcluded ? '☐ ' : '  '}
            <StatusBadge status={row.status} /> {row.mediaType.padEnd(10)} {row.source}
            {row.destination ? ` -> ${row.destination}` : ''}
          </Text>
        )
      })}
      <Text dimColor>
        {filteredRows.length} riadkov (zobrazené {filteredRows.length === 0 ? 0 : scrollOffset + 1}-
        {Math.min(scrollOffset + visibleRowCount, filteredRows.length)})
      </Text>
    </Box>
  )
}
```

- [ ] **Step 5: Typecheck**

Run: `bunx tsc`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add package.json bun.lock src/tui/components
git commit -m "feat: add shared TUI components (StatusBadge, ConfirmGate, PlanTable)"
```

---

### Task 12: `ConfigWizard` screen

**Files:**
- Create: `src/tui/screens/ConfigWizard.tsx`

**Interfaces:**
- Consumes: nothing from earlier core tasks (writes the raw JSON shape `loadConfig`, Task 6, later reads).
- Produces: `ConfigWizard({ configPath: string; onDone: (configPath: string) => void }): JSX.Element`. Used by the CLI's `config` subcommand (Task 16) and offered on first run when `organizer.config.json` is missing.

- [ ] **Step 1: Write `src/tui/screens/ConfigWizard.tsx`**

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

type TextFieldKey = 'sourcePath' | 'moviesPath' | 'tvShowsPath' | 'unmatchedPath' | 'logsPath' | 'minimumVideoSizeMB'
type BooleanFieldKey =
  | 'includeSidecars'
  | 'includeExactArtworkSidecars'
  | 'keepQualityTags'
  | 'skipSamples'
  | 'moveUnmatched'
  | 'removeEmptyFolders'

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
            const parsed: string | number =
              step.key === 'minimumVideoSizeMB' ? Number(value) || draft.minimumVideoSizeMB : value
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

- [ ] **Step 2: Typecheck**

Run: `bunx tsc`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/ConfigWizard.tsx
git commit -m "feat: add interactive config wizard screen"
```

---

### Task 13: `PlanReview` screen

**Files:**
- Create: `src/tui/screens/PlanReview.tsx`

**Interfaces:**
- Consumes: `PlanTable` from `../components/PlanTable.tsx`, `ConfirmGate` from `../components/ConfirmGate.tsx` (Task 11); `PlanRow`, `RunMode` from `../../core/types.ts` (Task 2).
- Produces: `PlanReview({ rows: PlanRow[]; mode: RunMode; onApply?: (rowsToApply: PlanRow[]) => void; onExit: () => void }): JSX.Element`. Used by the CLI's `preview`/`apply` subcommands (Task 16). `onApply` is only meaningful (and only wired up by the caller) when `mode === 'Apply'`.

- [ ] **Step 1: Write `src/tui/screens/PlanReview.tsx`**

```tsx
import { useMemo, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import { PlanTable } from '../components/PlanTable.tsx'
import { ConfirmGate } from '../components/ConfirmGate.tsx'
import type { PlanRow, RunMode } from '../../core/types.ts'

export interface PlanReviewProps {
  rows: PlanRow[]
  mode: RunMode
  onApply?: (rowsToApply: PlanRow[]) => void
  onExit: () => void
}

function summarize(rows: PlanRow[]): Array<[string, number]> {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.status, (counts.get(row.status) ?? 0) + 1)
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
}

export function PlanReview({ rows, mode, onApply, onExit }: PlanReviewProps) {
  const [excludedSources, setExcludedSources] = useState<Set<string>>(new Set())
  const [confirming, setConfirming] = useState(false)
  const summary = useMemo(() => summarize(rows), [rows])

  useInput((input, key) => {
    if (confirming) return
    if (input === 'q' || key.escape) onExit()
    if (mode === 'Apply' && input === 'a' && onApply) setConfirming(true)
  })

  function toggleExclude(source: string) {
    setExcludedSources((current) => {
      const next = new Set(current)
      if (next.has(source)) next.delete(source)
      else next.add(source)
      return next
    })
  }

  return (
    <Box flexDirection="column">
      <Text bold>{mode === 'Apply' ? 'Apply — kontrola plánu' : 'Preview — kontrola plánu'}</Text>
      <PlanTable
        rows={rows}
        excludedSources={excludedSources}
        onToggleExclude={mode === 'Apply' ? toggleExclude : undefined}
      />
      <Box marginTop={1} flexDirection="column">
        <Text bold>Súhrn:</Text>
        {summary.map(([status, count]) => (
          <Text key={status}>
            {'  '}
            {status.padEnd(16)} {count}
          </Text>
        ))}
      </Box>
      {mode === 'Apply' && !confirming && <Text dimColor>a = spustiť apply, q = koniec</Text>}
      {mode === 'Preview' && <Text dimColor>q = koniec</Text>}
      {confirming && (
        <ConfirmGate
          word="APPLY"
          onConfirm={() => onApply?.(rows.filter((row) => !excludedSources.has(row.source)))}
          onCancel={() => setConfirming(false)}
        />
      )}
    </Box>
  )
}
```

- [ ] **Step 2: Typecheck**

Run: `bunx tsc`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/PlanReview.tsx
git commit -m "feat: add plan review screen"
```

---

### Task 14: `ApplyProgress` screen

**Files:**
- Create: `src/tui/screens/ApplyProgress.tsx`

**Interfaces:**
- Consumes: `applyPlanRow` from `../../core/applyPlan.ts` (Task 9); `PlanRow` from `../../core/types.ts` (Task 2).
- Produces: `ApplyProgress({ rows: PlanRow[]; onFinished: (finishedRows: PlanRow[]) => void }): JSX.Element`. Executes every `Planned` row via `applyPlanRow`, one at a time, updating status live; calls `onFinished` once all rows are settled. Used by the CLI's `apply` subcommand (Task 16) after the `PlanReview` confirm gate.

- [ ] **Step 1: Write `src/tui/screens/ApplyProgress.tsx`**

```tsx
import { useEffect, useState } from 'react'
import { Box, Text } from 'ink'
import { applyPlanRow } from '../../core/applyPlan.ts'
import { StatusBadge } from '../components/StatusBadge.tsx'
import type { PlanRow } from '../../core/types.ts'

export interface ApplyProgressProps {
  rows: PlanRow[]
  onFinished: (finishedRows: PlanRow[]) => void
}

export function ApplyProgress({ rows, onFinished }: ApplyProgressProps) {
  const [results, setResults] = useState<PlanRow[]>(rows)
  const [currentIndex, setCurrentIndex] = useState(0)

  useEffect(() => {
    let cancelled = false

    async function run() {
      const next = [...rows]
      for (let i = 0; i < next.length; i += 1) {
        if (cancelled) return
        const row = next[i]!
        next[i] = await applyPlanRow(row)
        setResults([...next])
        setCurrentIndex(i + 1)
      }
      if (!cancelled) onFinished(next)
    }

    void run()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const plannedCount = rows.filter((row) => row.status === 'Planned').length
  const doneCount = results.filter((row) => row.status === 'Moved' || row.status === 'Failed' || row.status === 'Conflict').length

  return (
    <Box flexDirection="column">
      <Text bold>Prebieha presun...</Text>
      <Text>
        {Math.min(currentIndex, rows.length)} / {rows.length} spracovaných ({plannedCount} plánovaných presunov)
      </Text>
      {results.slice(Math.max(0, currentIndex - 8), currentIndex).map((row) => (
        <Text key={`${row.source}->${row.destination}`}>
          <StatusBadge status={row.status} /> {row.source}
        </Text>
      ))}
      {doneCount === rows.length && <Text color="green">Hotovo.</Text>}
    </Box>
  )
}
```

- [ ] **Step 2: Typecheck**

Run: `bunx tsc`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/ApplyProgress.tsx
git commit -m "feat: add live apply progress screen"
```

---

### Task 15: `UndoPicker` screen

**Files:**
- Create: `src/tui/screens/UndoPicker.tsx`

**Interfaces:**
- Consumes: `listRunLogs`, `readRunLog` from `../../core/csvLog.ts` (Task 7); `applyUndoRow`, `buildUndoPlan`, `UndoRow` from `../../core/undoPlan.ts` (Task 10); `ConfirmGate` from `../components/ConfirmGate.tsx` (Task 11).
- Produces: `UndoPicker({ logsPath: string; onExit: () => void }): JSX.Element`. Used by the CLI's `undo` subcommand (Task 16).

- [ ] **Step 1: Write `src/tui/screens/UndoPicker.tsx`**

```tsx
import { useEffect, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import SelectInput from 'ink-select-input'
import { listRunLogs, readRunLog } from '../../core/csvLog.ts'
import { applyUndoRow, buildUndoPlan, type UndoRow } from '../../core/undoPlan.ts'
import { ConfirmGate } from '../components/ConfirmGate.tsx'

export interface UndoPickerProps {
  logsPath: string
  onExit: () => void
}

interface LogOption {
  label: string
  value: string
}

function describeLogFile(fullPath: string): string {
  const fileName = fullPath.split(/[\\/]/).pop() ?? fullPath
  const match = /^plex-organizer-(\d{8}-\d{6})-(preview|apply)\.csv$/i.exec(fileName)
  if (!match) return fileName
  return `${match[1]} (${match[2]})`
}

type Stage =
  | { kind: 'loading' }
  | { kind: 'no-logs' }
  | { kind: 'select-log'; options: LogOption[] }
  | { kind: 'preview'; logPath: string; undoRows: UndoRow[] }
  | { kind: 'applying'; undoRows: UndoRow[]; index: number }
  | { kind: 'done'; undoRows: UndoRow[] }

export function UndoPicker({ logsPath, onExit }: UndoPickerProps) {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' })

  useEffect(() => {
    void listRunLogs(logsPath).then((logs) => {
      if (logs.length === 0) {
        setStage({ kind: 'no-logs' })
        return
      }
      setStage({
        kind: 'select-log',
        options: logs.map((path) => ({ label: describeLogFile(path), value: path })),
      })
    })
  }, [logsPath])

  useInput(() => {
    if (stage.kind === 'no-logs' || stage.kind === 'done') onExit()
    if (stage.kind === 'preview' && stage.undoRows.length === 0) onExit()
  })

  async function selectLog(logPath: string) {
    const rows = await readRunLog(logPath)
    setStage({ kind: 'preview', logPath, undoRows: buildUndoPlan(rows) })
  }

  async function runUndo(undoRows: UndoRow[]) {
    setStage({ kind: 'applying', undoRows, index: 0 })
    const results = [...undoRows]
    for (let i = 0; i < results.length; i += 1) {
      results[i] = await applyUndoRow(results[i]!)
      setStage({ kind: 'applying', undoRows: [...results], index: i + 1 })
    }
    setStage({ kind: 'done', undoRows: results })
  }

  if (stage.kind === 'loading') return <Text>Načítavam logy...</Text>

  if (stage.kind === 'no-logs') {
    return (
      <Box flexDirection="column">
        <Text color="yellow">V priečinku logov sa nenašiel žiadny apply log.</Text>
        <Text dimColor>Stlač akúkoľvek klávesu pre návrat.</Text>
      </Box>
    )
  }

  if (stage.kind === 'select-log') {
    return (
      <Box flexDirection="column">
        <Text>Vyber log na vrátenie:</Text>
        <SelectInput items={stage.options} onSelect={(item) => void selectLog(item.value)} />
      </Box>
    )
  }

  if (stage.kind === 'preview') {
    const reversibleCount = stage.undoRows.length
    return (
      <Box flexDirection="column">
        <Text bold>Log: {stage.logPath}</Text>
        <Text>Na vrátenie: {reversibleCount} presunov.</Text>
        {stage.undoRows.slice(0, 15).map((row) => (
          <Text key={`${row.source}->${row.destination}`}>
            {row.source} {'->'} {row.destination}
          </Text>
        ))}
        {reversibleCount === 0 ? (
          <Text dimColor>Niet čo vrátiť. Stlač akúkoľvek klávesu pre návrat.</Text>
        ) : (
          <ConfirmGate word="UNDO" onConfirm={() => void runUndo(stage.undoRows)} onCancel={onExit} />
        )}
      </Box>
    )
  }

  if (stage.kind === 'applying') {
    return (
      <Box flexDirection="column">
        <Text bold>Prebieha vrátenie...</Text>
        <Text>
          {stage.index} / {stage.undoRows.length}
        </Text>
      </Box>
    )
  }

  const moved = stage.undoRows.filter((row) => row.status === 'Moved').length
  const skipped = stage.undoRows.filter((row) => row.status === 'Skipped').length
  const conflicts = stage.undoRows.filter((row) => row.status === 'Conflict').length
  return (
    <Box flexDirection="column">
      <Text color="green">
        Hotovo. Vrátených: {moved}, preskočených: {skipped}, konfliktov: {conflicts}.
      </Text>
      <Text dimColor>Stlač akúkoľvek klávesu pre návrat.</Text>
    </Box>
  )
}
```

- [ ] **Step 2: Typecheck**

Run: `bunx tsc`
Expected: no errors.

- [ ] **Step 3: Commit**

```bash
git add src/tui/screens/UndoPicker.tsx
git commit -m "feat: add undo picker screen"
```

---

### Task 16: CLI entry — wire subcommands, build the binary, full manual walkthrough

**Files:**
- Create: `src/cli/main.ts`
- Modify: `package.json` (add `bin`-less build/typecheck/test scripts, point `module` at the new entry)
- Delete: `index.ts` (the `bun init` placeholder — `src/cli/main.ts` is the real entry now)

**Interfaces:**
- Consumes: `loadConfig` (`../core/config.ts`, Task 6), `buildPlan` (`../core/planBuilder.ts`, Task 8), `removeEmptyFolders` (`../core/applyPlan.ts`, Task 9), `saveRunLog` (`../core/csvLog.ts`, Task 7), `ConfigWizard` (Task 12), `PlanReview` (Task 13), `ApplyProgress` (Task 14), `UndoPicker` (Task 15).
- Produces: the `plexorg` binary with subcommands `preview`, `apply`, `undo`, `config`, each accepting `--config <path>` (default `./organizer.config.json` relative to the current working directory).

This task has no isolated automated test of its own — it is the wiring layer, and its correctness is the full manual walkthrough in Step 4. Every module it wires already has its own tests from Tasks 1-15.

- [ ] **Step 1: Write `src/cli/main.ts`**

```ts
import { Command } from 'commander'
import { render } from 'ink'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import React from 'react'
import { removeEmptyFolders } from '../core/applyPlan.ts'
import { loadConfig, type ResolvedConfig } from '../core/config.ts'
import { saveRunLog } from '../core/csvLog.ts'
import { buildPlan } from '../core/planBuilder.ts'
import type { PlanRow, RunMode } from '../core/types.ts'
import { ApplyProgress } from '../tui/screens/ApplyProgress.tsx'
import { ConfigWizard } from '../tui/screens/ConfigWizard.tsx'
import { PlanReview } from '../tui/screens/PlanReview.tsx'
import { UndoPicker } from '../tui/screens/UndoPicker.tsx'

function defaultConfigPath(): string {
  return resolve(process.cwd(), 'organizer.config.json')
}

function makeRunId(): string {
  const now = new Date()
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

async function runConfigWizard(configPath: string): Promise<void> {
  const { waitUntilExit, unmount } = render(
    React.createElement(ConfigWizard, { configPath, onDone: () => unmount() }),
  )
  await waitUntilExit()
}

async function runApply(config: ResolvedConfig, rowsToApply: PlanRow[], runId: string, timestamp: string): Promise<void> {
  const { waitUntilExit, unmount } = render(
    React.createElement(ApplyProgress, {
      rows: rowsToApply,
      onFinished: (finishedRows: PlanRow[]) => {
        void (async () => {
          let allRows = finishedRows
          if (config.removeEmptyFolders) {
            const removedRows = await removeEmptyFolders(config.sourcePath, { runId, timestamp, mode: 'Apply' })
            allRows = [...finishedRows, ...removedRows]
          }
          await saveRunLog(config.logsPath, `plex-organizer-${runId}-apply.csv`, allRows)
          unmount()
        })()
      },
    }),
  )
  await waitUntilExit()
}

async function runPreviewOrApply(configPath: string, mode: RunMode): Promise<void> {
  if (!existsSync(configPath)) {
    await runConfigWizard(configPath)
  }
  const config = await loadConfig(configPath)
  const runId = makeRunId()
  const timestamp = new Date().toISOString()
  const plan = await buildPlan(config, runId, timestamp, mode)
  let alreadyLogged = false

  const { waitUntilExit, unmount } = render(
    React.createElement(PlanReview, {
      rows: plan,
      mode,
      onApply:
        mode === 'Apply'
          ? (rowsToApply: PlanRow[]) => {
              alreadyLogged = true
              unmount()
              void runApply(config, rowsToApply, runId, timestamp)
            }
          : undefined,
      onExit: () => unmount(),
    }),
  )
  await waitUntilExit()

  if (!alreadyLogged) {
    await saveRunLog(config.logsPath, `plex-organizer-${runId}-${mode.toLowerCase()}.csv`, plan)
  }
}

async function runUndo(configPath: string): Promise<void> {
  const config = await loadConfig(configPath)
  const { waitUntilExit, unmount } = render(
    React.createElement(UndoPicker, { logsPath: config.logsPath, onExit: () => unmount() }),
  )
  await waitUntilExit()
}

const program = new Command()
program.name('plexorg').description('Organizér médií pre Plex')

program
  .command('preview')
  .description('Vytvorí náhľad usporiadania bez presunu súborov')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPreviewOrApply(resolve(options.config), 'Preview')
  })

program
  .command('apply')
  .description('Zobrazí plán a po potvrdení reálne presunie súbory')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runPreviewOrApply(resolve(options.config), 'Apply')
  })

program
  .command('undo')
  .description('Vráti presuny z vybraného CSV logu')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runUndo(resolve(options.config))
  })

program
  .command('config')
  .description('Interaktívne vytvorí alebo prepíše organizer.config.json')
  .option('--config <path>', 'cesta ku konfiguračnému súboru', defaultConfigPath())
  .action(async (options: { config: string }) => {
    await runConfigWizard(resolve(options.config))
  })

async function main(): Promise<void> {
  try {
    await program.parseAsync(process.argv)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

void main()
```

- [ ] **Step 2: Remove the `bun init` placeholder entry, update `package.json`**

Run:
```bash
rm index.ts
```

Edit `package.json` to:
```json
{
  "name": "plex-media-organizer",
  "module": "src/cli/main.ts",
  "type": "module",
  "private": true,
  "scripts": {
    "build": "bun build ./src/cli/main.ts --compile --outfile plexorg.exe",
    "typecheck": "tsc",
    "test": "bun test"
  },
  "dependencies": {
    "commander": "^12.0.0",
    "ink": "^5.0.0",
    "ink-select-input": "^6.0.0",
    "ink-text-input": "^6.0.0",
    "react": "^18.3.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/bun": "latest",
    "@types/react": "^18.3.0"
  },
  "peerDependencies": {
    "typescript": "^5"
  }
}
```
Use the actual version ranges `bun add` wrote into `package.json` during Tasks 1 and 11 — the versions above are illustrative floors, not exact pins to copy verbatim.

- [ ] **Step 3: Typecheck and run the full test suite**

Run:
```bash
bunx tsc
bun test
```
Expected: no type errors, all tests from Tasks 2-10 pass.

- [ ] **Step 4: Manual walkthrough with a throwaway fixture**

This is the deliverable this task is actually graded on — every screen, exercised for real.

Run:
```bash
mkdir -p /tmp/plexorg-smoke/inbox
cp "organizer.config.json" /tmp/plexorg-smoke/organizer.config.json
touch "/tmp/plexorg-smoke/inbox/Inception.2010.1080p.BluRay.x264-GROUP.mkv"
touch "/tmp/plexorg-smoke/inbox/Some Show S01E01.mkv"
```
Edit `/tmp/plexorg-smoke/organizer.config.json` so `sourcePath`/`moviesPath`/`tvShowsPath`/`logsPath` are relative paths that resolve under `/tmp/plexorg-smoke` (same shape as the shipped `organizer.config.json`, just pointed at the fixture).

Then, interactively:
1. `bun run src/cli/main.ts preview --config /tmp/plexorg-smoke/organizer.config.json` — confirm the `PlanReview` table shows both files Planned with correct Plex-style destinations, arrow keys scroll, `f` cycles the status filter, `q` exits. Confirm a CSV log appeared under `/tmp/plexorg-smoke/logs`.
2. `bun run src/cli/main.ts apply --config /tmp/plexorg-smoke/organizer.config.json` — confirm the table, press `a`, type `APPLY`, confirm `ApplyProgress` streams both moves to `Moved`, and the files actually landed at the expected destination paths on disk.
3. `bun run src/cli/main.ts undo --config /tmp/plexorg-smoke/organizer.config.json` — confirm `UndoPicker` lists the apply log just created, select it, confirm the reverse-plan preview shows both files, type `UNDO`, confirm both files are back under `inbox`.
4. `bun run src/cli/main.ts config --config /tmp/plexorg-smoke/organizer.config.json2` — walk through every wizard step, confirm the written JSON matches what was entered.

Clean up:
```bash
rm -rf /tmp/plexorg-smoke
```

If any screen misbehaves, fix it in its own file (Task 11-15) before proceeding — do not patch around a screen bug from inside `main.ts`.

- [ ] **Step 5: Build and smoke-test the compiled binary**

Run:
```bash
bun run build
./plexorg.exe preview --config organizer.config.json
```
Expected: binary launches the same `PlanReview` screen against the real (empty, gitignored) `inbox`/`library` layout from the repo's own `organizer.config.json` — confirms `bun build --compile` still bundles Ink correctly for the full app, not just the Task 1 spike.

- [ ] **Step 6: Commit**

```bash
git add src/cli/main.ts package.json bun.lock
git rm index.ts
git commit -m "feat: wire CLI subcommands and compile to a Windows binary"
```

---

## Self-Review

- **Spec coverage:** every section of `docs/superpowers/specs/2026-08-11-ts-tui-rewrite-design.md` maps to a task — `naming.ts`/`parseMovie.ts`/`parseTvEpisode.ts` (Tasks 3-5), `planBuilder.ts` (Task 8), `applyPlan.ts` (Task 9), `undoPlan.ts` (Task 10), `csvLog.ts` (Task 7), `config.ts` (Task 6), all four TUI screens (Tasks 12-15) plus shared components (Task 11), the CLI entry and Windows binary build (Task 16). The Ink/bun-compile risk called out in the spec is de-risked first, in Task 1.
- **Placeholder scan:** no "TBD"/"implement later" markers; every step has literal code or an exact command.
- **Type consistency:** `PlanRow`/`RunMode`/`PlanStatus`/`PlanAction` (Task 2) are used identically by every downstream task; `SourceFile` is defined once (Task 4, re-exported from `planBuilder.ts` in Task 8) and imported everywhere else; `ResolvedConfig` (Task 6) flows unchanged into `planBuilder.ts`, `applyPlan.ts`, and `main.ts`; `UndoRow` (Task 10) is used as-is by `UndoPicker` (Task 15); `applyPlanRow` is named consistently between Task 9 (defines it) and Task 14 (consumes it).
- **Scope check:** single cohesive CLI tool, no independent subsystems to split out further.

