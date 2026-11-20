/** Editable subset of organizer.config.json that the setup wizards read and write. */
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

/** Groups of settings, in the order the GUI form shows them. */
export const CONFIG_SECTIONS = ['Priečinky', 'Rozpoznávanie', 'TMDb a metadáta'] as const
export type ConfigSection = (typeof CONFIG_SECTIONS)[number]

/**
 * One editable setting: `label` is the Slovak prompt both wizards show, `hint` an optional explanation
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
) & { section: ConfigSection; hint?: string }

/** How a terminal wizard asks for a field: a yes/no setting as a question, a value after a colon. */
export function fieldPrompt(field: ConfigField): { prompt: string; hint: string | null } {
  return { prompt: `${field.label}${field.kind === 'boolean' ? '?' : ':'}`, hint: field.hint ?? null }
}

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

/** Every editable setting in the order the wizards ask for it; each section's fields stay together. */
export const CONFIG_FIELDS: readonly ConfigField[] = [
  { section: 'Priečinky', kind: 'text', key: 'sourcePath', label: 'Zdrojový priečinok', hint: 'Sem padajú stiahnuté súbory.' },
  { section: 'Priečinky', kind: 'text', key: 'moviesPath', label: 'Priečinok filmov' },
  { section: 'Priečinky', kind: 'text', key: 'tvShowsPath', label: 'Priečinok seriálov' },
  {
    section: 'Priečinky',
    kind: 'text',
    key: 'unmatchedPath',
    label: 'Priečinok nerozpoznaných súborov',
    hint: 'Prázdne pole znamená, že nerozpoznané súbory ostanú na mieste.',
  },
  { section: 'Priečinky', kind: 'text', key: 'logsPath', label: 'Priečinok logov', hint: 'Z logov sa dá beh vrátiť.' },
  {
    section: 'Priečinky',
    kind: 'boolean',
    key: 'removeEmptyFolders',
    label: 'Po usporiadaní zmazať prázdne priečinky v zdroji',
  },
  { section: 'Rozpoznávanie', kind: 'select', key: 'contentType', label: 'Typ obsahu', options: CONTENT_TYPE_OPTIONS },
  { section: 'Rozpoznávanie', kind: 'boolean', key: 'includeSidecars', label: 'Presúvať titulky a ďalšie súbory k videu' },
  {
    section: 'Rozpoznávanie',
    kind: 'boolean',
    key: 'includeExactArtworkSidecars',
    label: 'Presúvať aj .nfo, .jpg a .png s rovnakým názvom ako video',
  },
  {
    section: 'Rozpoznávanie',
    kind: 'boolean',
    key: 'keepQualityTags',
    label: 'Ponechať v názve kvalitu',
    hint: 'Napríklad [1080p WEBRip x264].',
  },
  { section: 'Rozpoznávanie', kind: 'boolean', key: 'skipSamples', label: 'Preskočiť ukážky (sample)' },
  {
    section: 'Rozpoznávanie',
    kind: 'number',
    key: 'minimumVideoSizeMB',
    label: 'Minimálna veľkosť videa v MB',
    hint: 'Menšie videá sa berú ako ukážky.',
  },
  {
    section: 'Rozpoznávanie',
    kind: 'boolean',
    key: 'moveUnmatched',
    label: 'Presúvať nerozpoznané súbory do priečinka nerozpoznaných',
  },
  {
    section: 'TMDb a metadáta',
    kind: 'boolean',
    key: 'enableOnlineLookup',
    label: 'Hľadať názvy, roky a názvy epizód na TMDb',
  },
  {
    section: 'TMDb a metadáta',
    kind: 'text',
    key: 'tmdbApiKey',
    secret: true,
    label: 'TMDb API kľúč',
    hint: 'Zadarmo na themoviedb.org. Prázdne pole vypne hľadanie online.',
  },
  {
    section: 'TMDb a metadáta',
    kind: 'boolean',
    key: 'writeFileTags',
    label: 'Zapisovať metadáta do MKV a MP4',
    hint: 'Uvidíš ich vo Windows vo Vlastnostiach súboru.',
  },
  { section: 'TMDb a metadáta', kind: 'boolean', key: 'embedCoverArt', label: 'Vložiť do MKV aj obal' },
  {
    section: 'TMDb a metadáta',
    kind: 'text',
    key: 'mkvToolNixPath',
    label: 'Priečinok MKVToolNix',
    hint: 'Musí obsahovať mkvpropedit.exe a mkvmerge.exe.',
  },
  {
    section: 'TMDb a metadáta',
    kind: 'boolean',
    key: 'writeNfo',
    label: 'Vytvárať .nfo súbory',
    hint: 'Pre Kodi, Jellyfin a Plex s NFO agentom.',
  },
  {
    section: 'TMDb a metadáta',
    kind: 'boolean',
    key: 'downloadArtwork',
    label: 'Sťahovať plagáty a pozadia',
    hint: 'poster.jpg, fanart.jpg a plagáty sezón.',
  },
]
