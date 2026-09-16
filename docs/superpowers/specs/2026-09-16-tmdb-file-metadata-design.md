# Metadáta z TMDb do súborov — design spec

Dátum: 2026-09-16

## Cieľ

`plexorg` dnes z TMDb berie len anglický názov, rok a názov epizódy. Cieľ je
uložiť o filme/seriáli čo najviac údajov priamo k súboru, aby ich nebolo treba
znova sťahovať, a aby **Windows Explorer → Properties → Details** ukázal všetko,
čo sa tam dá vyplniť.

Výstupy (každý sa dá vypnúť):

1. tagy priamo vo video súbore (MKV, MP4/M4V),
2. `.nfo` sidecar (Kodi formát; číta ho Kodi, Jellyfin, Emby aj Plex ≥ 1.43.1
   cez agenta „Plex NFO“),
3. obrázky (`poster.jpg`, `fanart.jpg`, `seasonXX-poster.jpg`, skrytý `folder.jpg`),
4. cover vložený do MKV ako príloha.

Metadáta sa zapisujú pri `plexorg apply` (po presune) a novým príkazom
`plexorg tag` nad už usporiadanou knižnicou. Jazyk: en-US.

## Overené fakty (spike 2026-09-16, Windows 11 Pro 26200)

Explorer ukazuje v Details pevný zoznam polí
(`HKCR\SystemFileAssociations\.mkv|.mp4\FullDetails`). Čo sa do nich dostane,
určuje property handler kontajnera.

### MKV

- Vstavaný handler (`mfmkvsrcsnk.dll`) ukáže **len Title** — zo segment title
  (`Segment\Info\Title`). Matroska tagy ignoruje. Je len na čítanie.
- **Icaros** (`winget install Xanashi.Icaros`, aktivácia Properties v
  `IcarosConfig.exe`, vyžaduje admin) číta Matroska tagy:

| Explorer pole | Zdroj |
|---|---|
| Title | `TITLE`@50 (segment title len keď tag chýba) |
| Subtitle | `SUBTITLE`@50 |
| Rating | `RATING` (`0`–`5`, `4` → 4 hviezdičky) |
| Tags | `KEYWORDS` |
| Comments | `COMMENT` (`SUMMARY`/`SYNOPSIS`/`DESCRIPTION` ignoruje) |
| Contributing artists | `ARTIST` |
| Year, Date released | `DATE_RELEASED` (`YYYY` aj `YYYY-MM-DD`; pri seriáli rok z @70, ak je tam) |
| Genre | `GENRE` (dedí sa z @70; hodnotu „A / B“ Icaros rozdelí a zobrazí ako „A; B“) |
| Directors / Producers / Writers | `DIRECTOR` / `PRODUCER` / `WRITTEN_BY` |
| Publisher / Author URL / Encoded by | `PUBLISHER` / `URL` / `ENCODED_BY` |
| Copyright / Parental rating / Composer | `COPYRIGHT` / `LAW_RATING` / `COMPOSER` |
| Season / Episode | `PART_NUMBER`@60 / `PART_NUMBER`@50 |

- Icaros neukáže: `TITLE`@70 (názov seriálu), `ACTOR`, `SUMMARY`,
  `DISTRIBUTED_BY`, `PRODUCTION_STUDIO`, `PERIOD`, `IMDB`, `TMDB`. Nenumerický
  `DATE_RECORDED` vynuluje Year — nezapisujeme ho.
- **Cover + tagy v jednom volaní `mkvpropedit` rozbijú Icaros** (vznikne
  zreťazený SeekHead a Icaros neukáže žiadny tag). Dve samostatné volania
  (v ľubovoľnom poradí) fungujú, overené aj s 1,2 MB coverom a s MKV
  muxovaným cez ffmpeg.
- Zápis: `mkvpropedit` (MKVToolNix, `winget install MoritzBunkus.MKVToolNix`)
  mení súbor na mieste, bez remuxu.

### MP4 / M4V

- Vstavaný handler (`mfmp4srcsnk.dll`) je zapisovateľný cez Windows Property
  System (`SHGetPropertyStoreFromParsingName` + `GPS_READWRITE` +
  `IPropertyStore::Commit`), teda tým istým handlerom, ktorým píše Explorer.
  Externý nástroj netreba.
- Zapísateľné: `System.Title`, `System.Media.SubTitle`, `System.Rating`,
  `System.Keywords`, `System.Comment`, `System.Music.Artist` (jedna hodnota),
  `System.Media.Year`, `System.Music.Genre` (jedna hodnota — viac hodnôt
  zhodí `Commit` s `0xC00D3E8D`), `System.Video.Director`,
  `System.Media.Producer`, `System.Media.Writer`, `System.Media.Publisher`,
  `System.Media.ContentDistributor`, `System.Media.EncodedBy`,
  `System.Media.AuthorUrl`, `System.Media.PromotionUrl`,
  `System.ParentalRating`, `System.Music.Composer`.
- Nezapísateľné (`STG_E_ACCESSDENIED`): `System.Copyright`,
  `System.ParentalRatingReason`.
- Keď je `moov` za `mdat`, zápis prebehne na mieste (~100 ms). Keď je `moov`
  pred `mdat` (faststart), Windows **posunie `mdat`, teda prepíše celý súbor**.
  Integrita overená (ffmpeg decode bez chýb, rovnaký počet paketov).

## Dáta z TMDb

Volania (en-US, cez existujúcu cache s TTL 30 dní):

| Volanie | Kedy | Cache kľúč |
|---|---|---|
| `GET /movie/{id}?append_to_response=credits,release_dates,keywords,external_ids` | 1× na nájdený film | `movieDetails\|{id}` |
| `GET /tv/{id}?append_to_response=credits,content_ratings,keywords,external_ids` | 1× na nájdený seriál | `tvDetails\|{id}` |
| `GET /tv/{id}/season/{n}` | 1× na sezónu (volá sa už dnes) | `seasonDetails\|{id}\|{n}` |

- `getSeasonEpisodeNames` sa nahradí `getSeason`, ktorý vráti celé epizódy.
  Filter zástupných názvov („Episode 5“) sa presunie za cache. Starý kľúč
  `season|…` sa nečíta, vyprší sám.
- Detaily filmu/seriálu sa sťahujú **iba ak je zapnutý aspoň jeden výstup**
  (`writeFileTags || writeNfo || downloadArtwork`). Inak sa počet volaní
  nemení.
- Odpovede sa parsujú zod schémami (len používané polia, chýbajúce polia →
  prázdne hodnoty).

### Model `MediaMetadata`

Nezávislý od kontajnera, union `MovieMetadata | EpisodeMetadata`:

- **MovieMetadata**: tmdbId, imdbId, title, originalTitle, releaseDate,
  tagline, overview, runtimeMinutes, genres, directors, writers (oddelenie
  Writing), producers (job Producer), composers (Original Music Composer),
  cast (meno, rola, poradie, fotka), studios, countries, certification (US),
  voteAverage, voteCount, keywords, collection, posterPath, backdropPath.
- **EpisodeMetadata**: `show` (tmdbId, imdbId, tvdbId, title, originalTitle,
  firstAirDate, overview, tagline, genres, networks, creators, countries,
  certification (US), voteAverage, voteCount, keywords, cast, posterPath,
  backdropPath, seasonPosterPaths), `season`, `episodes[]` (číslo, názov,
  airDate, overview, directors, writers, guestStars, voteAverage, voteCount,
  stillPath). Súbor `S01E01E02` má dve položky v `episodes`.

### Mapovanie do Explorer polí (`ExplorerFields`)

| Pole | Film | Epizóda |
|---|---|---|
| Title | názov | názov epizódy (prvej; pri viacerých spojené ` / `) |
| Subtitle | tagline | názov seriálu |
| Comments | popis | popis epizódy (viac epizód spojených prázdnym riadkom) |
| Year / Date released | dátum premiéry | rok seriálu (@70) + dátum vysielania (@50) |
| Genre | žánre spojené ` / ` | žánre seriálu |
| Directors / Writers | réžia / scenár | réžia / scenár epizódy |
| Producers | producenti | tvorcovia (`created_by`) |
| Publisher | produkčné spoločnosti spojené `, ` | networks spojené `, ` |
| Contributing artists | top 10 hercov | top 10 hercov seriálu |
| Composer | hudba | — |
| Parental rating | US certifikácia | US content rating |
| Rating | `round(voteAverage / 2)` obmedzené na 1–5; bez hlasov → nič | to isté za epizódu |
| Tags | keywords + `tmdb:{id}` + `imdb:{id}` | keywords seriálu + ID seriálu |
| Author URL | `https://www.themoviedb.org/movie/{id}` | `https://www.themoviedb.org/tv/{id}/season/{s}/episode/{e}` |
| Promotion URL (len MP4) | `https://www.imdb.com/title/{imdbId}/` | IMDb seriálu |
| Content provider (len MP4) | `TMDb` | `TMDb` |
| Season / Episode (len MKV) | — | `PART_NUMBER`@60 / @50 |

Windows `System.Rating`: 1★ = 1, 2★ = 25, 3★ = 50, 4★ = 75, 5★ = 99.

## MKV tagy

XML pre `mkvpropedit --tags global:<súbor>` (nahradí všetky globálne tagy,
tagy stôp ostanú):

- **Film**: jedna úroveň 50 — Explorer polia + `ORIGINAL_TITLE`, `SUMMARY`,
  `ACTOR` (s vnoreným `CHARACTER`), `PRODUCTION_STUDIO`, `COUNTRY`, `IMDB`,
  `TMDB` (`movie/{id}`), `DATE_RELEASED` (celý dátum).
- **Epizóda**:
  - @70: `TITLE` (seriál), `DATE_RELEASED` (rok), `GENRE`, `SUMMARY`,
    `ACTOR`, `IMDB`, `TMDB` (`tv/{id}`), `TVDB2` (`series/{id}`),
    `LAW_RATING`, `PUBLISHER`,
  - @60: `PART_NUMBER` (sezóna),
  - @50: Explorer polia epizódy, `PART_NUMBER` (prvá epizóda),
    `DATE_RELEASED` (dátum vysielania), `ACTOR` hostia.
- Segment title = Explorer Title (vidno ho aj bez Icarosu).
- Poradie volaní:
  1. cover (ak `embedCoverArt` a poster existuje): `mkvmerge -J` zistí prílohu
     `cover.jpg`; existujúca sa zmaže a pridá sa nová (poster `w500`),
  2. `--edit info --set title=… --tags global:…`.
- Exit kód `mkvpropedit`: `0` OK, `1` OK s varovaním, `2` chyba.

## MP4 zápis

- Jeden dlho bežiaci `powershell.exe -NoProfile -NonInteractive
  -ExecutionPolicy Bypass -File <temp>.ps1` na celý beh apply. Skript je vo
  `windowsPropertyStore.ps1` (C# cez `Add-Type`, zo spiku) a do binárky sa
  vkladá cez `import … with { type: 'text' }`.
- Protokol: jeden JSON riadok na požiadavku cez stdin, jeden JSON riadok na
  odpoveď cez stdout, UTF-8 bez BOM na oboch stranách.
  - `{"op":"write","path":…,"values":{"System.Title":"…","System.Media.Year":1999,"System.Video.Director":["…"]}}`
  - `{"op":"read","path":…,"names":["System.Title"]}`
  - odpoveď `{"ok":true,"values":{…}}` alebo `{"ok":false,"error":"…"}`
- Hodnoty: reťazec → `VT_LPWSTR`, pole → vektor reťazcov, číslo → `VT_UI4`.
- `mp4Layout.ts` číta top-level boxy (8 B hlavička, `size == 1` → 64-bit
  veľkosť, `size == 0` → do konca) a zistí, či je `moov` pred `mdat`.

## Overenie po zápise

Po zápise tagov (MKV aj MP4) sa cez PowerShell session prečíta
`System.Title`. Nezhoda → status `Written`, reason „Explorer tagy nevidí
(prečítané: …)“. Pri MKV bez Icarosu vstavaný handler číta segment title,
ktorý nastavujeme na rovnakú hodnotu, takže overenie platí aj tam.

## `.nfo` (Kodi)

- UTF-8, prvý riadok po XML deklarácii je `<!-- plexorg -->` (značka
  „náš súbor“).
- `<movie>`: title, originaltitle, year, premiered, plot, tagline, runtime,
  mpaa, genre*, studio*, country*, director*, credits*, tag* (keywords),
  actor* (name, role, order, thumb), uniqueid (tmdb default, imdb),
  ratings/rating name="themoviedb" (value, votes), thumb aspect="poster",
  fanart/thumb, set/name.
- `<episodedetails>` (jeden na epizódu v súbore): title, showtitle, season,
  episode, aired, premiered (= aired), plot, director*, credits*, mpaa
  (seriálu), actor* (hostia), uniqueid tmdb (TMDb ID epizódy — Kodi a
  tinyMediaManager tu očakávajú ID epizódy, nie seriálu), ratings, thumb (still).
- `<tvshow>` v `tvshow.nfo`: title, originaltitle, year, premiered, plot,
  tagline, mpaa, tag* (keywords), genre*, studio* (networks), country*, credits* (tvorcovia), actor*,
  uniqueid tmdb/imdb/tvdb, ratings, thumb aspect="poster", thumb
  aspect="poster" type="season" season="N", fanart/thumb.
- URL obrázkov: `https://image.tmdb.org/t/p/original{path}`.

## Obrázky

| Súbor | Kde | Zdroj |
|---|---|---|
| `poster.jpg` | priečinok filmu / seriálu | poster `original` |
| `fanart.jpg` | priečinok filmu / seriálu | backdrop `original` |
| `folder.jpg` (skrytý, `attrib +h`) | priečinok filmu / seriálu | poster `original` |
| `seasonXX-poster.jpg` (`season-specials-poster.jpg` pre 0) | priečinok seriálu | poster sezóny `original` |

Sťahuje sa do dočasného súboru v cieľovom priečinku a potom sa premenuje.
Existujúci cieľ sa neprepisuje. Obrázky epizód sa nesťahujú (URL je v `.nfo`).

## Plán, apply, undo

### Nové typy (`types.ts`)

- `PlanAction` += `WriteTags`, `WriteNfo`, `SaveArtwork`.
- `PlanStatus` += `Written`.
- `RunMode` += `Tag`.
- `PlanRow.payload?: MetadataPayload` (do CSV sa nezapisuje):
  - `{ kind: 'matroskaTags'; segmentTitle; tagsXml; coverUrl | null }`
  - `{ kind: 'mp4Properties'; values: WindowsPropertyValues; expectedTitle }`
  - `{ kind: 'nfo'; content }`
  - `{ kind: 'artwork'; url; hidden }`
- `TitleOverride` → `TmdbMatch` (s `metadata: MovieMetadata | EpisodeMetadata | null`),
  `buildTitleOverrides` → `matchFilesOnTmdb`, `ComputePlanInput.titleOverrides`
  → `tmdbMatches`.

### Metadátové riadky (`computePlan`)

Za presunmi a sidecarmi, pre každé video v stave `Planned` alebo
`AlreadyCorrect` s metadátami. Riadky sa tvoria len ak
`ComputePlanInput.metadataEnvironment` je zadané.

| Action | `source` | `destination` | Podmienka |
|---|---|---|---|
| `WriteTags` | zdroj videa | cieľ videa | `writeFileTags`, prípona `.mkv`/`.mp4`/`.m4v` |
| `WriteNfo` | zdroj videa | `<cieľ bez prípony>.nfo` | `writeNfo` |
| `WriteNfo` | priečinok seriálu | `<priečinok seriálu>\tvshow.nfo` | `writeNfo`, 1× na seriál |
| `SaveArtwork` | priečinok filmu/seriálu | súbor podľa tabuľky vyššie | `downloadArtwork`, cesta k obrázku existuje, 1× na priečinok |

- `mediaType` metadátového riadku = `mediaType` videa.
- Vylúčenie videa v PlanReview (podľa `source`) vylúči aj jeho `WriteTags` a
  `WriteNfo`.
- Stavy pri plánovaní:
  - `WriteTags` MKV bez MKVToolNix → `NeedsReview`, reason s
    `winget install MoritzBunkus.MKVToolNix`.
  - `WriteTags` MKV bez Icarosu → `Planned`, reason „Explorer ukáže len
    Title — nainštaluj a aktivuj Icaros“.
  - `WriteTags` MP4 s `moov` pred `mdat` → `Planned`, reason „Windows
    prepíše celý súbor (X GB)“.
  - `WriteNfo`: cieľ plánuje iný riadok (napr. release `.nfo` ako
    `MoveSidecar`) → `Conflict`; cieľ existuje a má značku → `Planned`
    („obnoví .nfo od plexorg“); cieľ existuje bez značky → `Skipped`
    („cudzí .nfo, neprepíše sa“).
  - `SaveArtwork`: cieľ existuje alebo je plánovaný → `Skipped` („už
    existuje“).
- Video s nájdenou zhodou, ale bez metadát (detaily zlyhali) → reason riadku
  presunu sa doplní o „metadáta z TMDb nedostupné“.

`MetadataEnvironment` (vstup `computePlan`, reálny ho zostaví `buildPlan`):
`mkvToolNixAvailable`, `mkvPropertyHandler: 'icaros' | 'other'`,
`isPlexorgNfo(path)`, `isMoovBeforeMdat(path)`. Veľkosť videa do reasonu
berie `computePlan` zo `SourceFile.sizeBytes`.
Icaros sa zisťuje cez `reg query` na
`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\PropertySystem\PropertyHandlers\.mkv`
(Icaros CLSID `{0C08E3BB-D10B-4CC9-B1B3-701F5BE9D6EC}`).

### Apply

- `applyPlanRow(row, writer)`; `writer` je `MetadataWriter` z
  `createMetadataWriter(config)` (drží PowerShell session a temp priečinok,
  `dispose()` na konci behu).
- Metadátový riadok pred vykonaním overí, že video (`WriteTags`) alebo
  cieľový priečinok existuje a že sa presun videa naozaj uskutočnil (zdroj
  už na pôvodnom mieste nie je); inak `Skipped` („video sa nepresunulo“).
  Inak by sa po konflikte presunu zapísali tagy do cudzieho súboru.
- Chyba cover-u (stiahnutie alebo `mkvpropedit`) nezablokuje zápis tagov —
  výsledok je `Written` s varovaním „cover sa nevložil“.
- Výnimka v ktoromkoľvek riadku sa zmení na `Failed` a apply pokračuje, takže
  CSV log sa zapíše vždy.
- `WriteNfo`: cudzí súbor vzniknutý počas behu → `Conflict`.
  `SaveArtwork`: cieľ vzniknutý počas behu → `Conflict`.
- Úspech → `Written` (reason nesie prípadné varovanie), chyba → `Failed`.
- Pád PowerShell session → aktuálny a všetky ďalšie MP4 riadky `Failed`.

### Undo

- `UndoRow.kind: 'move' | 'delete'`, status += `Deleted`.
- `buildUndoPlan`: najprv `delete` pre `WriteNfo`/`SaveArtwork` so statusom
  `Written` (v opačnom poradí), potom presuny ako doteraz.
- `delete`: súbor neexistuje → `Skipped`; `.nfo` bez značky → `Conflict`
  („súbor nevytvoril plexorg“).
- UndoPicker ukáže počet `WriteTags`/`Written` riadkov: „N súborov má nové
  tagy — undo ich nevracia“. Ponúka logy `-apply.csv` aj `-tag.csv`.

### `plexorg tag`

- Vyžaduje `enableOnlineLookup`, `tmdbApiKey` a aspoň jeden výstup; inak
  vypíše chybu a skončí s kódom 1.
- `buildTagPlan(config, …)`: dva priechody — `moviesPath` s
  `contentType: 'Movies'` a `tvShowsPath` s `contentType: 'TV'`, každý so
  `sourcePath` = koreň knižnice a `scope: 'tagInPlace'`.
- `scope: 'tagInPlace'`: žiadne presuny ani sidecary. Video ostáva na mieste
  (`AlreadyCorrect`); ak by ho `organize` presunul inam → `Review` riadok
  („cieľ podľa TMDb: …; spusti apply“). Metadátové riadky vždy pre aktuálnu
  cestu. Priečinok seriálu = prvý segment cesty pod `tvShowsPath`.
- Tok: TMDb lookup → PlanReview (potvrdzovacie slovo `TAG`) →
  ApplyProgress → log `plex-organizer-<runId>-tag.csv`.

## Konfigurácia

| Kľúč | Typ | Default | Popis |
|---|---|---|---|
| `writeFileTags` | boolean | `true` | tagy do MKV/MP4 |
| `writeNfo` | boolean | `true` | `.nfo` sidecary |
| `downloadArtwork` | boolean | `true` | poster/fanart/season/folder obrázky |
| `embedCoverArt` | boolean | `true` | cover príloha v MKV (len s `writeFileTags`) |
| `mkvToolNixPath` | string | `C:\Program Files\MKVToolNix` | priečinok s `mkvpropedit.exe` a `mkvmerge.exe` |

Všetky platia len pri `enableOnlineLookup` + neprázdnom `tmdbApiKey`.
Sprievodca `plexorg config` sa pýta na všetky päť.

## Rozloženie kódu

Nové v `src/core/metadata/`: `mediaMetadata.ts`, `explorerFields.ts`,
`matroskaTags.ts`, `mkvToolNix.ts`, `windowsPropertyStore.ts` +
`windowsPropertyStore.ps1`, `mp4Layout.ts`, `kodiNfo.ts`, `artwork.ts`,
`metadataEnvironment.ts`, `metadataRows.ts`, `metadataWriter.ts`,
`fixtures/`. Nové `src/core/tmdbSchemas.ts`, `src/core/testing/baseConfig.ts`
(zdieľaná testovacia konfigurácia namiesto kópie v každom teste).

Prehľadávanie existujúceho kódu (repo nemá `ccc` index; grep na
`spawn|child_process|execFile|xml|escapeXml`): nič na spúšťanie procesov ani
XML neexistuje. Znovu sa používa `tmdbClient`, `tmdbCache`,
`runWithConcurrency`, `pathExists`, `csvLog`, plan/apply tok.

## Chyby

- Nič sa nestratí potichu: každý preskočený alebo nevykonaný zápis má riadok
  so statusom a dôvodom.
- Zápis nemá timeout (faststart MP4 môže oprávnene trvať minúty).
- Circuit breaker z enrichmentu platí aj pre volania detailov.

## Testy

- Unit (`bun test`): zod parsovanie a klient (mock `fetch`), buildery
  metadát z fixture JSON, Explorer polia (hodnotenie `0`, `10`, `NaN`,
  `Infinity`, bez hlasov, prázdne žánre), Matroska XML a NFO (escapovanie
  `& < > " '`, úrovne, viac epizód, značka), `mp4Layout` (syntetické bajty,
  64-bit veľkosť), metadátové riadky v `computePlan` (všetky stavy vyššie,
  vylúčenie, `tagInPlace`), undo mazanie, CSV round-trip nových hodnôt,
  `MetadataWriter` pre `.nfo`/obrázky na reálnom temp priečinku.
- Integračné (`*.integration.test.ts`, len Windows s MKVToolNix, inak
  `skip`): fixture `clip.mkv`/`clip.mp4` (~35 KB) sa skopírujú do temp,
  zapíšu sa tagy a späť sa prečítajú cez PowerShell session.
- Ručne: `bun run build` a `plexorg tag` nad vzorkou, pohľad do Details.

## README

Nová sekcia „Metadáta do súborov“: predpoklady (MKVToolNix, Icaros +
aktivácia), čo Explorer ukáže, Plex NFO agent, undo nevracia tagy,
faststart MP4 sa prepisuje celé, príkaz `plexorg tag`. Z „Čo nástroj zámerne
nerobí“ sa odstráni „neprepisuje video tagy ani obsah súboru“.
