# Plex media organizer: PowerShell → TypeScript/Bun TUI rewrite

## Context

Current tool is two PowerShell scripts plus `.cmd` double-click wrappers:

- `plex-media-organizer.ps1` — scans a source folder, parses each video file as a
  movie (title + year) or TV episode (`SxxEyy`, `SxxEyy-Eyy`, or `1x02`), strips
  release-group prefixes and technical noise tokens, builds Plex-convention target
  paths, matches subtitle/artwork sidecars, detects conflicts, dry-run by default,
  writes a CSV log every run, moves files only with `-Apply`, optional empty-folder
  cleanup.
- `undo-from-log.ps1` — reads a CSV log, reverses `Moved` rows in reverse order,
  dry-run by default, `-Apply` to actually move back.
- `organizer.config.json` — source/movies/tv/unmatched/logs paths, content type,
  sidecar/quality-tag/sample-skip/unmatched/empty-folder options.
- `preview.cmd` / `apply.cmd` / `undo-latest-apply.cmd` / `undo-latest-preview.cmd` —
  double-click launchers; `apply`/`undo` variants require typing `APPLY`/`UNDO` to
  confirm.

Goal: rewrite as a single TypeScript/Bun CLI, compiled to a standalone Windows
binary via `bun build --compile`, with a full interactive TUI (not just polished
prompts) replacing the CSV-then-inspect-manually workflow. UI text stays Slovak,
matching the original scripts. All parsing/planning behavior is ported 1:1 — this
is a rewrite, not a redesign of the media-naming logic.

## Architecture

Three layers, split so parsing/planning stays unit-testable without a terminal:

### `src/core/` — pure logic, no TUI, no interactive I/O

- `naming.ts` — title normalization, release-group-prefix stripping, release-noise
  stripping, quality-tag detection, Plex inline tag detection (`{tmdb-...}` etc.),
  invalid-filename-character cleanup. Ported from `Normalize-Title`,
  `Remove-ReleaseGroupPrefix`, `Remove-ReleaseNoise`, `Get-QualityTag`,
  `Get-PlexTags`, `Remove-InvalidNameCharacters`, `Get-YearMatch`.
- `parseMovie.ts` / `parseTvEpisode.ts` — parse one file into
  `{ mediaType, title, year, season?, episode?, episodeEnd?, folderName,
  seasonFolder?, targetBaseName, confidence, warning }`. Ported from
  `Parse-Movie` / `Parse-TvEpisode`, including year-from-ancestor-folder and
  series-name-from-parent-folder fallback logic.
- `planBuilder.ts` — recursive scan, excludes configured destination roots (with
  the source-equals-destination in-place exception), builds `PlanRow[]`, sample
  skip by size threshold, conflict detection (destination exists, or two files
  target the same destination), sidecar matching (subtitle prefix-match keeping
  language suffix, exact-basename artwork/nfo/xml), unmatched bucketing.
- `applyPlan.ts` — executes `Planned` rows (move, create destination dir, never
  overwrite), optional empty-folder removal after apply, per-row status update
  (`Moved` / `Failed` / `Conflict`) — same conflict-at-apply-time re-check as the
  original.
- `undoPlan.ts` — from a CSV log, selects `Status=Moved` rows with
  `Action in (Move, MoveSidecar, MoveUnmatched)`, reverses order, skip-if-missing
  and conflict-if-original-exists checks, same as `undo-from-log.ps1`.
- `csvLog.ts` — hand-rolled minimal CSV writer/parser (quote-escape commas/quotes/
  newlines). Self-controlled schema (`RunId, Timestamp, Mode, Action, MediaType,
  Source, Destination, Status, Confidence, Reason`), read only by this tool — not
  worth a dependency.
- `config.ts` — load `organizer.config.json`, resolve relative paths against the
  config file's directory, `CHANGE_ME` placeholder guard, same defaults as
  `Get-PropertyValue` (e.g. `logsPath` defaults to `.\logs`, `keepQualityTags`
  defaults `true`), validation errors thrown before any TUI screen opens.

### `src/tui/` — Ink (React-for-terminal) screens

- `ConfigWizard` — first-run or `config` subcommand; text inputs for each config
  path/option, writes `organizer.config.json`.
- `PlanReview` — scrollable, filterable (by status: Planned/Conflict/Skipped/
  NeedsReview/AlreadyCorrect) table of `PlanRow`, color-coded status, toggle
  individual rows out of the run, summary counts footer, type-to-confirm gate
  before apply (mirrors the `.cmd` "type APPLY" step, now inside the TUI).
- `ApplyProgress` — live per-row status as moves execute, progress bar, final
  summary (counts by status, same as the current console summary block).
- `UndoPicker` — lists logs found in `logsPath` (parsed from filename: run id,
  mode, timestamp), arrow-select one, shows reverse-plan preview, type-to-confirm
  `UNDO` gate, then executes.
- Shared: `PlanTable`, `StatusBadge`, `ConfirmGate`.

### `src/cli/` — entry point

Single binary, `commander`-based subcommands: `plexorg preview`, `plexorg apply`,
`plexorg undo`, `plexorg config`, each accepting `--config <path>` (default
`./organizer.config.json` next to the binary, matching current `$PSScriptRoot`
default). No more `.cmd` wrappers — the binary itself is the interactive entry
point; double-clicking it opens the TUI directly.

## Data flow

- **`preview`**: load config → scan/parse → build plan → `PlanReview` (read-only,
  no apply gate shown) → CSV log written always, `Mode=Preview`.
- **`apply`**: load config → scan/parse → build plan → `PlanReview` (rows
  toggleable) → confirm gate → `ApplyProgress` executes → CSV log,
  `Mode=Apply`.
- **`undo`**: `UndoPicker` (pick a past log) → build reverse plan → preview →
  confirm gate → execute.

## Key technical choices

- **Ink** for the TUI. Risk: Ink's layout engine (`yoga-wasm-web`) bundling under
  `bun build --compile` is unverified. First implementation task is a throwaway
  "hello world" Ink screen compiled to a binary, to confirm asset bundling works
  before building real screens. Fallback if it doesn't: hand-rolled ANSI table +
  `@clack/prompts`.
- **`commander`** for subcommand/flag parsing.
- **Recursive scan** via `fs.promises.readdir(path, { recursive: true,
  withFileTypes: true })` instead of manual recursion.
- **Distribution**: Windows-only binary, `bun build ./src/cli/main.ts --compile
  --outfile plexorg.exe`.

## Testing

Bun's built-in test runner.

- `core/naming.ts`, `core/parseMovie.ts`, `core/parseTvEpisode.ts` — input→expected
  -output cases mined from the noise patterns in the original regex (release
  groups, resolution/codec/HDR/audio tags, `S01E02` / `S01E02E03` / `S01E02-E03` /
  `1x02` variants, movie-extra suffixes, year-from-parent-folder fallback). This
  is where the real coverage matters — regex-heavy logic is exactly what silently
  drifts during a rewrite.
- `core/planBuilder.ts`, `core/applyPlan.ts`, `core/undoPlan.ts` — integration
  tests against temp-dir fixtures (create files, run, assert plan/moves/log rows).
- No e2e test of the compiled binary itself.

## Out of scope

- Cross-platform binaries (Windows only, per decision).
- Changing the media-naming/parsing rules themselves (behavior parity, not a
  redesign).
- Any network calls (TMDB/TVDB lookups) — tags like `{tmdb-...}` are only
  recognized if already present in filenames, same as today.
