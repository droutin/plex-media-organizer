# TMDb integrácia — design spec

Dátum: 2026-08-12

## Cieľ

Niektoré zdrojové súbory nemajú v názve rok vydania alebo majú slovenský/český
názov, takže lokálny parser (`parseMovie.ts`/`parseTvEpisode.ts`, čisto z
názvu súboru) ich buď neplánuje (chýba rok → `NeedsReview`), alebo výsledný
Plex názov ostane v slovenčine. Cieľ: doplniť voliteľné online vyhľadávanie
cez TMDb (The Movie Database) API, ktoré:

- doplní chýbajúci rok vydania pre filmy, ktoré ho nemajú v názve súboru,
- prevedie názov filmu/seriálu (aj keď je slovenský) na anglický kanonický
  názov,
- prevedie názov epizódy na anglický, pokiaľ ho TMDb pozná,
- pri zlyhaní (žiadna zhoda, výpadok siete, chýbajúci kľúč) sa spoľahlivo
  vráti k pôvodnému lokálnemu správaniu — nič sa nerozbije oproti dnešku.

Prečo TMDb: jediná free databáza s legitným verejným API a rozumnou SK/CZ
lokalizáciou názvov. ČSFD nemá verejné API (ToS zakazuje scraping). OMDb má
slabú SK podporu a limit 1000 req/deň. TVDB vyžaduje pri rozsiahlejšom
použití platený kľúč.

## Konfigurácia

Nové polia v `organizer.config.json` (cez `ConfigSchema`/`ResolvedConfig` v
`src/core/config.ts`):

| Pole | Typ | Default | Popis |
|---|---|---|---|
| `enableOnlineLookup` | boolean | `true` | Vypína/zapína celú TMDb integráciu. |
| `tmdbApiKey` | string | `''` | TMDb v3 API kľúč (`api_key` query param). Prázdny = lookup sa nespustí bez ohľadu na `enableOnlineLookup`. |
| `tmdbCachePath` | string | `.\tmdb-cache.json` | Cesta k JSON cache súboru, resolvuje sa rovnako ako ostatné cesty (relatívne k priečinku configu). Pridá sa do `.gitignore`. |

Bez kľúča alebo s `enableOnlineLookup=false` nástroj beží presne ako dnes
(čisto lokálny parse, žiadna sieť).

### Config wizard

`ConfigWizard.tsx` (`src/tui/screens/ConfigWizard.tsx`) dostane dva nové
kroky vo svojom existujúcom `STEPS` zozname (boolean krok pre
`enableOnlineLookup`, text krok pre `tmdbApiKey`) — bez zmeny existujúcej
step-driven architektúry. `tmdbCachePath` sa do wizardu nedáva (defaultná
hodnota stačí), dá sa upraviť ručne v JSON.

Toto je hlavný spôsob, ako si vlastník distribuovanej `.exe` binárky pri
prvom spustení zadá vlastný kľúč — konzistentné s existujúcim
"first-run bez configu → spusti sa wizard" flow v `main.ts`.

## Architektúra

Tri nové moduly v `src/core/` (flat, rovnaký vzor ako existujúce
`naming.ts`, `paths.ts`, `csvLog.ts`):

### `src/core/tmdbClient.ts`

Tenký HTTP klient nad TMDb v3 REST API, cez globálny `fetch` (žiadna nová
závislosť).

```ts
export interface TmdbMovieResult {
  id: number
  title: string        // anglický (en-US) názov
  releaseYear: number | null
}

export interface TmdbTvResult {
  id: number
  name: string          // anglický (en-US) názov seriálu
}

export interface TmdbClient {
  searchMovie(query: string, year: number | null): Promise<TmdbMovieResult[]>
  searchTv(query: string): Promise<TmdbTvResult[]>
  getEpisodeName(showId: number, season: number, episode: number): Promise<string | null>
}

export function createTmdbClient(apiKey: string): TmdbClient
```

- `language=en-US` na všetkých requestoch (chceme anglický výstup).
- `searchMovie` s `year` odovzdaným ako `primary_release_year` query param,
  keď je známy.
- Sieťová chyba (fetch throw, HTTP 5xx) sa premietne ako typovaná chyba
  (`TmdbNetworkError`), aby ju `enrichment.ts` vedelo odlíšiť od "žiadna
  zhoda" (prázdne pole výsledkov — to je normálna odpoveď, nie chyba).
- HTTP 429 → jeden retry s krátkym backoff (napr. 500 ms), potom vzdať.
- `getEpisodeName` vráti `null`, ak TMDb nemá preklad (placeholder tvaru
  `/^Episode \d+$/i` sa tiež považuje za "žiadny preklad").

### `src/core/tmdbCache.ts`

JSON súbor cache pre výsledky vyhľadávania, aby sa pri opakovaných behoch
(a naprieč epizódami toho istého seriálu) nepýtalo TMDb znova.

```ts
export interface TmdbCache {
  get(key: string): unknown | undefined
  set(key: string, value: unknown): void
  save(): Promise<void>
}

export async function loadTmdbCache(cachePath: string): Promise<TmdbCache>
```

- Kľúč cache = `${kind}|${normalizovaný dotaz}|${rok alebo ''}` (movie),
  `${kind}|${normalizovaný dotaz}` (tv show), `${showId}|S${s}E${e}`
  (episode name).
- TTL 30 dní od zápisu; expirovaný záznam sa ignoruje a dotiahne nanovo.
- Súbor sa zapisuje raz na konci behu (`save()`), nie po každom zápise.

### `src/core/enrichment.ts`

Orchestrátor volaný z `buildPlan` pred `computePlan`.

```ts
export interface TitleOverride {
  title: string
  year: number | null
  episodeTitle?: string
}

export interface EnrichmentProgress {
  done: number
  total: number
}

export async function buildTitleOverrides(
  files: SourceFile[],
  config: ResolvedConfig,
  client: TmdbClient,
  cache: TmdbCache,
  onProgress?: (progress: EnrichmentProgress) => void,
): Promise<Map<string, TitleOverride>>
```

Postup:
1. Pre každý video súbor spustí existujúci lokálny parser (`parseMovie`/
   `parseTvEpisode`, **bez** override parametra) presne tak, ako to dnes
   robí `computePlan`, aby zistil kandidátsky titul (aj keď je to len
   slovenský názov alebo film bez roka).
   - Film s rokom → seed `{ title, year }` z `ParsedMovie`.
   - Film bez roka (parser vráti `null`) → `guessMovieTitle(file)` (nová
     malá funkcia v `parseMovie.ts`, znovupoužíva existujúce
     `removeReleaseNoise`/`getQualityTag`/`getPlexTags` regexy z
     `naming.ts` na očistenie stem-u bez toho, aby vyžadovala rok) → seed
     `{ title, year: null }`.
   - Seriál → `ParsedTvEpisode.title`/`.year` (parser TV nevyžaduje rok).
2. Zoskupí unikátne seedy (`mediaType|normalizovaný title|year`), aby sa
   ten istý film/seriál nepýtal viackrát.
3. Pre každú unikátnu skupinu: cache lookup → inak `client.searchMovie`/
   `searchTv`, max. 4 súbežné requesty (jednoduchý ručný concurrency
   limiter, žiadna nová závislosť).
4. Výber zhody: ak seed má rok, uprednostní sa výsledok s presnou zhodou
   roku (`releaseYear === seed.year`); inak prvý (najrelevantnejší)
   výsledok. Žiadna ďalšia disambiguácia ani interakcia s používateľom.
5. Pre TV navyše dotiahne `getEpisodeName` pre každú unikátnu
   `(showId, season, episode)` kombináciu.
6. **Circuit breaker**: 3 po sebe idúce `TmdbNetworkError` → zvyšok behu sa
   považuje za offline, žiadne ďalšie requesty sa neposielajú (rýchly
   fallback namiesto zamŕzania na veľkej knižnici pri výpadku siete).
7. Vráti `Map<fileKey, TitleOverride>` kľúčovanú rovnakým
   `${directoryName}|${baseName}`.toLowerCase() vzorom, aký `planBuilder.ts`
   už používa pre svoju internú `mapping` Map.
8. `onProgress` sa volá po každom vybavenom súbore (pre TUI loading
   obrazovku).

Žiadna zhoda / sieťová chyba pre konkrétny súbor → sa mu jednoducho
nezapíše override; `computePlan` pokračuje pôvodným lokálnym správaním pre
ten súbor.

## Zmeny v existujúcich moduloch

### `parseMovie.ts` / `parseTvEpisode.ts`

Pridaný **voliteľný** 3. (resp. 4.) parameter:

```ts
export function parseMovie(
  file: SourceFile,
  keepQualityTags: boolean,
  override?: { title: string; year: number },
): ParsedMovie | null
```

```ts
export function parseTvEpisode(
  file: SourceFile,
  sourceRoot: string,
  keepQualityTags: boolean,
  override?: { title: string; year: number | null; episodeTitle?: string },
): ParsedTvEpisode | null
```

Keď je `override` zadaný, `title`/`year` (a pre TV `episodeTitle`) sa
prevezmú z neho namiesto lokálnej extrakcie z názvu súboru — **vrátane**
obídenia pravidla "bez roka → `null`" pre filmy (override vždy dodáva rok,
takže film sa stane plánovateľným). Zvyšok logiky (quality tagy, plex tagy,
sidecar-friendly `targetBaseName`, extra-suffix handling) ostáva
nezmenený. Bez `override` je správanie bit-identické s dneškom — všetkých
existujúcich 74 testov ostáva bez zmeny.

`confidence`: keď override dodá rok, ktorý lokálny parse nenašiel (film bez
roka doplnený cez TMDb), confidence je `'High'` namiesto pôvodného zlyhania;
`reason` uvedie `TMDb: rok a názov doplnené (pôvodne "…").`

### `planBuilder.ts`

`ComputePlanInput` dostane voliteľné pole:

```ts
titleOverrides?: Map<string, TitleOverride>
```

V cykle, kde sa dnes volá `parseTvEpisode(file, ...)`/`parseMovie(file,
...)`, sa najprv pozrie do `titleOverrides` podľa
`${file.directoryName}|${file.baseName}`.toLowerCase() a nájdený override sa
odovzdá ako posledný argument. `computePlan` ostáva synchrónna funkcia —
žiadna zmena signatúry smerom k async, žiadny network kód v nej.

`buildPlan` (async, nezmenená vonkajšia signatúra) interne:

```ts
const allFiles = await scanSourceFiles(config.sourcePath)
const titleOverrides =
  config.enableOnlineLookup && config.tmdbApiKey !== ''
    ? await buildTitleOverrides(allFiles, config, createTmdbClient(config.tmdbApiKey), await loadTmdbCache(config.tmdbCachePath), onProgress)
    : undefined
return computePlan({ allFiles, config, runId, timestamp, mode, destinationExists, titleOverrides })
```

`buildPlan` dostane nový voliteľný `onProgress` parameter, presmerovaný do
`buildTitleOverrides`.

## TUI

Nová obrazovka `src/tui/screens/TmdbLookupProgress.tsx` (rovnaký vzor ako
existujúci `ApplyProgress.tsx`): počas behu `buildTitleOverrides` zobrazí
`Vyhľadávam na TMDb... (12/40)`. `main.ts` ju vyrenderuje pred zavolaním
`buildPlan` (alebo `buildPlan` cez callback aktualizuje jej stav), po
dokončení sa `unmount()`-ne a nahradí existujúcou `PlanReview` obrazovkou —
rovnaký handoff vzor, aký `main.ts` už používa medzi `PlanReview` →
`ApplyProgress`. Keď je lookup vypnutý/bez kľúča, obrazovka sa vôbec
nezobrazí (0 súborov na spracovanie → okamžitý prechod).

## Testovanie

TDD, žiadna reálna sieť v testoch:

- `tmdbClient.test.ts`: `globalThis.fetch` nahradený mock funkciou v
  `beforeEach`/`afterEach` (Bun to podporuje priamo), testuje sa parsovanie
  odpovede, 429 retry, network error mapping.
- `enrichment.test.ts`: `TmdbClient` a `TmdbCache` sa injectujú ako fake
  implementácie (obyčajné objekty spĺňajúce rozhranie, žiadny mock
  framework potrebný) — testuje sa zoskupovanie, výber zhody podľa roka,
  circuit breaker, cache hit/miss.
- `parseMovie.test.ts`/`parseTvEpisode.test.ts`: nové testy pre `override`
  parameter (vrátane "film bez roka + override → naplánovaný"), existujúce
  testy nedotknuté.
- `tmdbCache.test.ts`: TTL expirácia, round-trip cez dočasný súbor (rovnaký
  vzor ako `csvLog.test.ts`'s `saveRunLog`/`readRunLog` testy s `mkdtemp`).

## Čo je mimo rozsahu (YAGNI)

- Žiadna interaktívna disambiguácia v TUI pri nejasnej zhode — vždy
  automatický najlepší výber.
- Žiadny CLI flag na vypnutie lookupu (`--offline`) — config prepínač
  stačí.
- Žiadne overenie platnosti API kľúča vo wizarde (testovací request) — kľúč
  sa len uloží, prvé zlyhanie sa prejaví ako bežný network fallback.
- Žiadna špeciálna SK-jazyková retry logika pri TMDb search-i (druhý pokus
  s iným `language` parametrom) — search endpoint sám osebe pokrýva
  alternatívne názvy dostatočne pre bežný prípad.
