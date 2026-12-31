/** Editable subset of organizer.config.json that the settings form reads and writes. */
export interface ConfigDraft {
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
  writeFileTags: boolean
  writeNfo: boolean
  downloadArtwork: boolean
  embedCoverArt: boolean
  mkvToolNixPath: string
}

/** Keys of {@link ConfigDraft} holding free-form strings (excludes the contentType union). */
export type TextConfigKey = {
  [K in keyof ConfigDraft]: string extends ConfigDraft[K] ? K : never
}[keyof ConfigDraft]

/** Keys of {@link ConfigDraft} holding booleans. */
export type BooleanConfigKey = {
  [K in keyof ConfigDraft]: ConfigDraft[K] extends boolean ? K : never
}[keyof ConfigDraft]

/** Tabs of the settings form, in the order it shows them. */
export const CONFIG_TABS = [
  { id: 'folders', label: 'Priečinky' },
  { id: 'recognition', label: 'Rozpoznávanie' },
  { id: 'metadata', label: 'TMDb a metadáta' },
] as const
export type ConfigTab = (typeof CONFIG_TABS)[number]['id']

/** Groups of settings with the texts beside their fields, in the order the settings form shows them. */
export const CONFIG_GROUPS = {
  source: { tab: 'folders', title: 'Odkiaľ', description: 'Kde plexmo hľadá nové videá.' },
  destination: { tab: 'folders', title: 'Kam', description: 'Kam sa videá presunú.' },
  logs: { tab: 'folders', title: 'Záznamy', description: 'Zoznam toho, čo beh zmenil.' },
  search: { tab: 'recognition', title: 'Čo hľadať', description: 'Ktoré súbory plexmo berie ako filmy a epizódy.' },
  move: { tab: 'recognition', title: 'Čo presúvať', description: 'Čo ide spolu s videom.' },
  names: { tab: 'recognition', title: 'Názvy', description: 'Ako sa súbory premenujú.' },
  lookup: { tab: 'metadata', title: 'Vyhľadávanie', description: 'Odkiaľ sú názvy, roky a názvy epizód.' },
  fileTags: { tab: 'metadata', title: 'Zápis do videa', description: 'Údaje priamo v súbore MKV a MP4.' },
  sideFiles: { tab: 'metadata', title: 'Súbory vedľa videa', description: 'Pre Plex, Kodi a Jellyfin.' },
} as const satisfies Record<string, { tab: ConfigTab; title: string; description: string }>
export type ConfigGroup = keyof typeof CONFIG_GROUPS

/**
 * One editable setting: `label` is the Slovak text the settings form shows, `hint` an optional explanation
 * under it in the GUI; kind decides the input control.
 */
export type ConfigField = (
  | { kind: 'text'; key: TextConfigKey; label: string; secret?: true }
  | { kind: 'number'; key: 'minimumVideoSizeMB'; label: string }
  | {
      kind: 'select'
      key: 'contentType'
      label: string
      options: readonly { label: string; value: ConfigDraft['contentType'] }[]
    }
  | { kind: 'boolean'; key: BooleanConfigKey; label: string }
) & { group: ConfigGroup; hint?: string }

/** Where the TMDb cache lives when the config does not say. */
export const DEFAULT_TMDB_CACHE_PATH = '.\\tmdb-cache.sqlite'

/** Values a fresh config starts from before any file is loaded. */
export const DEFAULT_CONFIG_DRAFT: ConfigDraft = {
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
  tmdbCachePath: DEFAULT_TMDB_CACHE_PATH,
  writeFileTags: true,
  writeNfo: true,
  downloadArtwork: true,
  embedCoverArt: true,
  mkvToolNixPath: 'C:\\Program Files\\MKVToolNix',
}

/** The values `contentType` may hold; config loading accepts only these. */
export const CONTENT_TYPE_OPTIONS: readonly { label: string; value: ConfigDraft['contentType'] }[] = [
  { label: 'Auto (filmy aj seriály)', value: 'Auto' },
  { label: 'Iba filmy', value: 'Movies' },
  { label: 'Iba seriály', value: 'TV' },
]

/** Every editable setting in the order the settings form shows it; each group's fields stay together. */
export const CONFIG_FIELDS: readonly ConfigField[] = [
  { group: 'source', kind: 'text', key: 'sourcePath', label: 'Zdrojový priečinok', hint: 'Sem padajú stiahnuté súbory.' },
  {
    group: 'source',
    kind: 'boolean',
    key: 'removeEmptyFolders',
    label: 'Po usporiadaní zmazať prázdne priečinky v zdroji',
  },
  { group: 'destination', kind: 'text', key: 'moviesPath', label: 'Priečinok filmov', hint: 'Každý film dostane vlastný priečinok.' },
  { group: 'destination', kind: 'text', key: 'tvShowsPath', label: 'Priečinok seriálov', hint: 'Každý seriál dostane priečinok rozdelený na série.' },
  {
    group: 'destination',
    kind: 'text',
    key: 'unmatchedPath',
    label: 'Priečinok nerozpoznaných súborov',
    hint: 'Prázdne pole znamená, že nerozpoznané súbory ostanú na mieste.',
  },
  { group: 'logs', kind: 'text', key: 'logsPath', label: 'Priečinok logov', hint: 'Z logov sa dá beh vrátiť.' },
  { group: 'search', kind: 'select', key: 'contentType', label: 'Typ obsahu', options: CONTENT_TYPE_OPTIONS },
  { group: 'search', kind: 'boolean', key: 'skipSamples', label: 'Preskočiť ukážky (sample)' },
  {
    group: 'search',
    kind: 'number',
    key: 'minimumVideoSizeMB',
    label: 'Minimálna veľkosť videa v MB',
    hint: 'Menšie videá sa berú ako ukážky.',
  },
  { group: 'move', kind: 'boolean', key: 'includeSidecars', label: 'Presúvať titulky a ďalšie súbory k videu' },
  {
    group: 'move',
    kind: 'boolean',
    key: 'includeExactArtworkSidecars',
    label: 'Presúvať aj .nfo, .jpg a .png s rovnakým názvom ako video',
  },
  {
    group: 'move',
    kind: 'boolean',
    key: 'moveUnmatched',
    label: 'Presúvať nerozpoznané súbory do priečinka nerozpoznaných',
  },
  {
    group: 'names',
    kind: 'boolean',
    key: 'keepQualityTags',
    label: 'Ponechať v názve kvalitu',
    hint: 'Napríklad [1080p WEBRip x264].',
  },
  {
    group: 'lookup',
    kind: 'boolean',
    key: 'enableOnlineLookup',
    label: 'Hľadať názvy, roky a názvy epizód na TMDb',
  },
  {
    group: 'lookup',
    kind: 'text',
    key: 'tmdbApiKey',
    secret: true,
    label: 'TMDb API kľúč',
    hint: 'Zadarmo na themoviedb.org. Prázdne pole vypne hľadanie online.',
  },
  {
    group: 'fileTags',
    kind: 'boolean',
    key: 'writeFileTags',
    label: 'Zapisovať metadáta do MKV a MP4',
    hint: 'Uvidíš ich vo Windows vo Vlastnostiach súboru.',
  },
  { group: 'fileTags', kind: 'boolean', key: 'embedCoverArt', label: 'Vložiť do MKV aj obal' },
  {
    group: 'fileTags',
    kind: 'text',
    key: 'mkvToolNixPath',
    label: 'Priečinok MKVToolNix',
    hint: 'Musí obsahovať mkvpropedit.exe a mkvmerge.exe, na čítanie tagov a obalu aj mkvextract.exe.',
  },
  {
    group: 'sideFiles',
    kind: 'boolean',
    key: 'writeNfo',
    label: 'Vytvárať .nfo súbory',
    hint: 'Pre Kodi, Jellyfin a Plex s NFO agentom.',
  },
  {
    group: 'sideFiles',
    kind: 'boolean',
    key: 'downloadArtwork',
    label: 'Sťahovať plagáty a pozadia',
    hint: 'poster.jpg, fanart.jpg a plagáty sezón.',
  },
]
