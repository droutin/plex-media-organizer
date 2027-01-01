# Plex Media Organizer pre Windows

Konzervatívny TypeScript/Bun nástroj s GUI v prehliadači, ktorý rekurzívne
prejde zdrojový priečinok, rozpozná filmy a seriály podľa názvu a pripraví
ich do štruktúry odporúčanej Plexom.

## Čo vytvára

### Film

```text
Movies/
└── Dune Part Two (2024)/
    ├── Dune Part Two (2024) [2160p WEB-DL x265 HDR].mkv
    └── Dune Part Two (2024) [2160p WEB-DL x265 HDR].sk.srt
```

### Seriál

```text
TV Shows/
└── The Last of Us (2023)/
    └── Season 01/
        ├── The Last of Us (2023) - S01E01 - When You're Lost in the Darkness [1080p WEB-DL].mkv
        └── The Last of Us (2023) - S01E01 - When You're Lost in the Darkness [1080p WEB-DL].sk.forced.srt
```

Plex odporúča:
- samostatný priečinok pre každý film,
- názov filmu vo formáte `Title (Year)`,
- seriál v samostatnom priečinku, ideálne s rokom,
- sezóny v anglicky pomenovaných priečinkoch `Season 01`,
- epizódy vo formáte `Show (Year) - S01E01 - Episode title.ext`,
- oddelené koreňové priečinky/knižnice pre filmy a seriály.

Oficiálne návody:
- https://support.plex.tv/articles/naming-and-organizing-your-movie-media-files/
- https://support.plex.tv/articles/naming-and-organizing-your-tv-show-files/
- https://support.plex.tv/articles/200471133-adding-local-subtitles-to-your-media/

## Bezpečnostný model

Nástroj je predvolene **dry-run**:

- plán nič nepresúva, iba ukáže, čo by sa stalo,
- každý beh zapíše CSV log do `logs`,
- reálny presun sa spustí až po potvrdení v GUI,
- existujúci súbor prepíše len so zálohou, ktorú vie vrátenie behu obnoviť,
- aplikovaný beh sa dá vrátiť na stránke `Procesy`, okrem tagov zapísaných vo videu
  a zmeny zvukových stôp.

Aj tak odporúčam mať zálohu. Automatické rozpoznanie názvov nie je možné
zaručiť na 100 %, najmä pri netypických release názvoch.

## TMDb integrácia

Ak súbor nemá v názve rok vydania, alebo má slovenský/český názov, `plexmo`
sa (keď je `enableOnlineLookup` zapnuté a `tmdbApiKey` vyplnený) opýta
[TMDb](https://www.themoviedb.org/) na anglický názov, rok vydania a — pri
seriáloch — aj anglický názov epizódy. Bez kľúča alebo pri výpadku siete sa
nástroj spoľahlivo vráti k pôvodnému správaniu (lokálny parse z názvu
súboru), nič sa nezablokuje. Kľúč si zadáš v `Nastaveniach` (bezplatná
registrácia na themoviedb.org).

## Metadáta do súborov

Keď je TMDb zapnuté, `plexmo` zapíše k filmom a seriálom všetko, čo o nich
TMDb vie, aby si to nemusel hľadať znova:

- **tagy priamo vo videu** — Windows ich ukáže v *Properties → Details*
  (Title, Subtitle, Comments, Year, Genre, Directors, Writers, Producers,
  Publisher, Contributing artists, Parental rating, Rating, Tags, URL…),
- **`.nfo`** vedľa videa (a `tvshow.nfo` v priečinku seriálu) s kompletnými
  údajmi vrátane hercov a ich rolí — číta ho Kodi, Jellyfin, Emby aj Plex
  (PMS 1.43.1+, agent „Plex NFO“),
- **obrázky** `poster.jpg`, `fanart.jpg`, `seasonXX-poster.jpg` a skrytý
  `folder.jpg` (náhľad priečinka vo Windows); pre Plex aj miniatúra epizódy
  `<video>.jpg` a plagát série `Season 01\Season01.jpg`,
- **obal vložený do MKV**.

Zapisuje sa pri usporiadaní zo stránky Nové videá (po presune) a na stránkach
Filmy a Seriály, ktoré pracujú s už usporiadanou knižnicou (`moviesPath`,
`tvShowsPath`) a nič nepresúvajú. Všetko sa najprv ukáže v pláne a zapíše sa až
po potvrdení.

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

- Vrátenie behu zmaže vytvorené `.nfo` a obrázky a prepísané vráti zo zálohy,
  ale **tagy vo videu nevracia**.
- Existujúci súbor sa prepíše len vtedy, keď to plán ukáže (vlastný `.nfo` pri
  doplnení metadát, všetko pri pregenerovaní). Pôvodný súbor sa vždy najprv
  presunie do `<logsPath>\backup\<runId>\`.
- MP4 s indexom na začiatku súboru (faststart) Windows pri zápise prepíše
  celé. Pri veľkých súboroch to chvíľu trvá; plán na to upozorní.
- Pri MKV sa po zápise tagov podľa možnosti upraví len hlavička na začiatku
  súboru, čo je rýchle aj pri veľkých videách. Ak sa do nej údaje nezmestia
  alebo má súbor neznáme usporiadanie, `mkvmerge` prepíše celý súbor.
- Súbor `header-….bin` v `<logsPath>\backup\<runId>\` je pôvodná hlavička MKV,
  ktorú sa nepodarilo vrátiť, alebo program skončil uprostred zápisu. Prvý riadok
  obsahuje cestu k videu a pozíciu, zvyšok sú bajty, ktoré na ňu patria.
- Viac žánrov (napr. „Action / Science Fiction“) Icaros v Details zobrazí
  oddelené bodkočiarkou.
- Zápis do MKV nahradí **všetky** globálne tagy súboru, aj tie, ktoré
  nezapísal `plexmo`.
- Pri MP4 sa prázdne polia nemažú — ak opravíš zlú zhodu a zapíšeš
  metadáta znova cez `Pregenerovať`, staré hodnoty v poliach, ktoré nová zhoda nemá, ostanú.

### Nastavenia

- `writeFileTags` (predvolene `true`) — tagy do MKV/MP4
- `embedCoverArt` (predvolene `true`) — obal ako príloha MKV
- `writeNfo` (predvolene `true`) — `.nfo` súbory
- `downloadArtwork` (predvolene `true`) — poster, fanart, postery sezón
- `mkvToolNixPath` (predvolene `C:\Program Files\MKVToolNix`)

## Zostavenie

```bash
bun install
bun run build   # vytvorí plexmo.exe
```

Alebo priamo bez zostavenia:

```bash
bun run src/main.ts
```

## Nastavenie

Pri prvom spustení bez `organizer.config.json` GUI otvorí `Nastavenia`. Tie
konfiguráciu uložia a dajú sa kedykoľvek otvoriť znova. Súbor vieš upraviť aj
ručne:

```json
{
  "sourcePath": "D:\\Downloads\\Media",
  "moviesPath": "D:\\Media\\Movies",
  "tvShowsPath": "D:\\Media\\TV Shows",
  "unmatchedPath": "D:\\Media\\_Needs Review"
}
```

Cesty môžu byť absolútne alebo relatívne k priečinku s
`organizer.config.json`. GUI ho hľadá v priečinku, odkiaľ `plexmo` spúšťaš.

Nástroj podporuje aj organizovanie na mieste. Napríklad pri samostatnej
filmovej knižnici môže byť `sourcePath` aj `moviesPath` rovnaký; najprv však
vždy skontroluj plán.

### Dôležité nastavenia

- `contentType`: `Auto`, `Movies` alebo `TV`
- `includeSidecars`: presunie externé titulky
- `includeExactArtworkSidecars`: presunie `.nfo`, `.xml`, `.jpg`, `.png`, iba ak
  majú presne rovnaký základ názvu ako video
- `keepQualityTags`: ponechá technické informácie v hranatých zátvorkách
- `moveUnmatched`: predvolene `false`; nejasné súbory zostanú na mieste
- `removeEmptyFolders`: predvolene `false`; prázdne zdrojové priečinky nemaže
- `enableOnlineLookup`: predvolene `true`; keď je zapnuté a `tmdbApiKey` je vyplnený,
  filmy/seriály bez roka alebo so slovenským/českým názvom sa doplnia z TMDb
  (anglický názov, rok, názov epizódy)
- `tmdbApiKey`: TMDb v3 API kľúč, zadarmo na https://www.themoviedb.org/settings/api;
  prázdny kľúč = žiadne online vyhľadávanie bez ohľadu na `enableOnlineLookup`
- `tmdbCachePath`: kam sa ukladajú výsledky vyhľadávania (SQLite databáza, 30-dňová platnosť),
  predvolene `.\tmdb-cache.sqlite`; cesta končiaca na `.json` sa berie ako `.sqlite`,
  starý súbor `tmdb-cache.json` sa už nepoužíva a nemaže sa

## GUI

Spustenie `plexmo.exe` (napríklad dvojklikom) otvorí GUI v predvolenom
prehliadači. Hneď prejde priečinky filmov, seriálov a nerozpoznaných súborov,
aj keď práve beží iná operácia. Tento prechod je iba lokálny, číta `.nfo` a
obrázky na disku a TMDb nevolá. Popri tom pripraví plán pre zdrojový priečinok
(stránka Nové videá). Plán sa dá pripraviť, iba keď nič nebeží ani nečaká v
poradí, inak sa pripraví potom.

- Seriály sú zoradené ako seriál, séria a epizóda, filmy po priečinkoch. Pri
  každej položke vidno stav `.nfo`, počet obrázkov a plagát. Stránky Filmy a
  Seriály prepneš medzi tabuľkou a mriežkou plagátov, hľadáš v nich a filtrom
  `Niečo chýba` necháš len tituly, ktorým niečo chýba.
- Kliknutie na riadok alebo plagát otvorí vedľa panel so záložkami `Prehľad`,
  `Zvuk`, `Tagy`, `Obrázky` a `NFO`. Séria panel nemá, iba sa rozbalí. Panel zavrie
  `Escape`.
- V záložke `Zvuk` nastavíš hlavnú zvukovú stopu alebo stopy zmažeš, pri seriáli
  naraz vo všetkých epizódach. Meniť sa dajú iba stopy v MKV, v MP4 sa dajú len
  pozrieť. Zmena hlavnej stopy je rýchla a video neprepisuje. Zmazanie prepíše
  celé video, preto treba na disku voľné miesto na jeho kópiu. Pôvodné video sa
  nahradí až po kontrole kópie. Zmena zvukových stôp sa nedá vrátiť. Ak program
  počas zmazania spadne alebo ho niečo ukončí, vedľa videa môže ostať súbor
  `<začiatok názvu videa>.<8 znakov>.remux.tmp`. Ďalšie zmazanie stopy v tom videu ho nahradí, inak ho môžeš
  zmazať.
- Zaškrtni seriál, sériu, epizódu alebo film a zvoľ `Doplniť chýbajúce` (len
  to, čo chýba) alebo `Pregenerovať` (všetko nanovo s čerstvými dátami z
  TMDb). Ak existujúce `.nfo` obsahuje TMDb id, použije sa namiesto hľadania
  podľa názvu.
- Pred plánom sa opýta, čo zapísať: NFO, obrázky alebo tagy. Výstup vypnutý v
  nastaveniach je neaktívny a plán obsahuje len zvolené výstupy.
- Pred zápisom ukáže plán. Po kliknutí na položku vidno, čo sa zmení: rozdiel
  v `.nfo` po riadkoch a starý obrázok vedľa nového. Zápis sa spustí až po
  potvrdení.
- Prepísaný súbor sa najprv presunie do `<logsPath>\backup\<runId>\` a
  vrátenie behu ho vráti späť.
- Na stránke Nerozpoznané priradíš video k filmu alebo epizóde cez TMDb. Po
  výbere titulu (pri seriáli aj série a epizódy) panel ukáže, kam sa súbor
  presunie, a presun spustíš tlačidlom. Špeciály sú v sérii 0.
- Počas behu vidno hotové kroky, aktuálny súbor a pri prepisovaní MKV aj
  percentá. `Pozastaviť` dokončí aktuálny krok a počká na `Pokračovať`.
- `Zastaviť` dokončí
  rozpracované video, ďalšie nezačne a uloží CSV log. Nezačaté videá ostanú v
  zdrojovom priečinku. Zastavené vrátenie behu dokončí len aktuálny krok. Zrušiť sa dá aj
  príprava plánu.
- Kým beží jedna operácia, môžeš spustiť ďalšiu. Počká v poradí, program ju pred
  spustením znova overí a začne ju sám. Ak overením neprejde, nezačne sa a ostane
  v zozname s dôvodom, kým ju nezavrieš. Čakajúcu operáciu zrušíš na jej stránke
  alebo v Procesoch. Nový plán sa dovtedy nedá pripraviť a nastavenia sa nedajú
  uložiť.
- Beh pokračuje aj po obnovení stránky. Stránka sa k nemu pripojí a ukáže jeho
  priebeh od začiatku, aj keď je pozastavený.
- V nastaveniach sa dá vymazať celá TMDb cache.
- Nastavenia sa neuložia, ak zdrojový priečinok neexistuje.

- Program beží bez okna terminálu. Vypne sa pár sekúnd po zatvorení poslednej
  karty alebo tlačidlom `Ukončiť`. Ak práve beží operácia, najprv dokončí
  rozpracované video a uloží CSV log, ďalšie video už nezačne. `Ukončiť` sa
  vtedy najprv opýta. Prípravu plánu zruší bez otázky. Operácie, ktoré čakajú
  v poradí, sa po ukončení nezačnú; `Ukončiť` sa opýta aj vtedy.
- Ak prehliadač kartu iba uspí alebo spadne, beh sa dokončí celý. Program sa
  vypne až po 30 minútach bez pripojenej karty. Pozastavený beh po 30 minútach
  dokončí rozpracované video a skončí.
- Druhé spustenie s tým istým configom otvorí stránku programu, ktorý už beží.
  Ak sa prvý program ešte len spúšťa a neodpovie, druhý ukáže správu a skončí.
- Keď program nevie naštartovať alebo spadne, ukáže okno s chybou a s cestou k
  logu chýb.
- Server počúva iba na `127.0.0.1` na náhodnom porte a bez jednorazového tokenu
  z adresy API odmietne požiadavku. Adresu bežiaceho programu si pamätá súbor v
  dočasnom priečinku používateľa. Po normálnom skončení sa zmaže, po páde ho
  nahradí ďalšie spustenie.

## Použitie

1. V `Nastaveniach` vytvor alebo uprav `organizer.config.json`.
2. Stránka Nové videá ukáže plán bez presunu súborov.
3. Skontroluj hlavne položky `Naplánované`, `Na kontrolu` a `Konflikt`.
4. `Usporiadať N videí` po potvrdení reálne presunie súbory a zapíše CSV log do `logs`.
5. Na stránkach Filmy a Seriály doplníš metadáta k už usporiadanej knižnici cez
   `Doplniť chýbajúce` alebo `Pregenerovať`. Config musí mať existujúci
   `sourcePath` (overuje ho načítanie configu).
6. V Plexe spusti `Scan Library Files`.

## Rozpoznávanie

### Seriály

Podporované vzory:

```text
Show.Name.S01E02.mkv
Show Name S01E02E03.mkv
Show Name S01E02-E03.mkv
Show.Name.1x02.mkv
```

Ak názov súboru obsahuje len `S01E02.mkv`, nástroj skúsi názov seriálu z
nadradeného priečinka. Ak je súbor v `Season 01`, použije priečinok nad ním.

### Filmy

Nástroj vyžaduje rok v názve súboru alebo nadradeného priečinka:

```text
Dune.Part.Two.2024.2160p.WEB-DL.mkv
Dune Part Two (2024)/movie.mkv
```

Súbor bez roku zámerne neháda a označí ho ako `NeedsReview`.

### Titulky

Titulky musia začínať rovnakým základom názvu ako video a za ním musí nasledovať
oddeľovač (bodka, medzera, zátvorka a podobne) alebo koniec názvu. Ak sa názov
videa končí číslicou, môže hneď nasledovať písmeno (`Show.S01E02CZ.srt`), nie však
číslo ďalšej epizódy (`Show.S01E02E03.srt`):

```text
Movie.2024.mkv
Movie.2024.sk.srt
Movie.2024.en.forced.srt
```

Jazykové a `forced`/`sdh` prípony zostanú zachované.

Ak sa hodí viac videí v priečinku, titulky patria k tomu s najdlhším zhodným
názvom, aj keď sa to video nepresúva; vtedy ostanú na mieste. Na mieste ostanú aj
titulky, ku ktorým sa nehodí žiadne video.

## Undo

Stránka `Procesy` ukáže bežiaci beh, operácie čakajúce v poradí a skončené behy
z priečinka `logs`, z usporiadania, z doplnenia metadát, z priradenia nerozpoznaného videa aj zo zmeny
zvukových stôp. Zmena zvukových stôp sa vrátiť nedá.
`Vrátiť` pri behu otvorí potvrdenie s počtami a zoznamom dotknutých súborov a po
potvrdení presuny reálne vráti.
`Vrátiť` pri výsledku v Nových videách alebo v knižnici otvorí to isté
potvrdenie.

Undo zmaže aj `.nfo` a obrázky, ktoré `plexmo` v danom behu vytvoril.
Spoločný `tvshow.nfo` a plagáty priečinka ostanú, kým je v ňom video z iného behu. Tagy
zapísané do videí nevracia.

Undo neprepisuje súbory. Ak pôvodná cesta už existuje, operáciu preskočí ako
konflikt.

## Čo nástroj zámerne nerobí

- bez TMDb kľúča nehľadá metadáta online a nepotrebuje žiadny API kľúč,
- neurčuje správne poradie epizód medzi TMDb/TVDB,
- nemení obraz ani titulky vo videu. Tagy mení, len ak je zapnuté `writeFileTags`,
  a zvukové stopy, len keď ich zmeníš v záložke `Zvuk`,
- nehýbe všeobecnými obrázkami `poster.jpg`, `fanart.jpg` a podobne,
- nemaže zdrojové priečinky, pokiaľ to výslovne nezapneš,
- neorganizuje hudbu.

Pri zložitejších názvoch nechaj `moveUnmatched=false`, uprav názov ručne a
priprav plán znova tlačidlom `Obnoviť z TMDb`.
