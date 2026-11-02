import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'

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

/** One editable setting with the Slovak prompt shown for it; kind decides the input control. */
export type ConfigField =
  | { kind: 'text'; key: TextConfigKey; label: string }
  | { kind: 'number'; key: 'minimumVideoSizeMB'; label: string }
  | {
      kind: 'select'
      key: 'contentType'
      label: string
      options: readonly { label: string; value: ConfigDraft['contentType'] }[]
    }
  | { kind: 'boolean'; key: BooleanConfigKey; label: string }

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
  tmdbCachePath: '.\\tmdb-cache.json',
  writeFileTags: true,
  writeNfo: true,
  downloadArtwork: true,
  embedCoverArt: true,
  mkvToolNixPath: 'C:\\Program Files\\MKVToolNix',
}

/** Every editable setting in the order the wizards ask for it. */
export const CONFIG_FIELDS: readonly ConfigField[] = [
  { kind: 'text', key: 'sourcePath', label: 'Zdrojový priečinok (kam padajú stiahnuté súbory)' },
  { kind: 'text', key: 'moviesPath', label: 'Priečinok pre filmy' },
  { kind: 'text', key: 'tvShowsPath', label: 'Priečinok pre seriály' },
  { kind: 'text', key: 'unmatchedPath', label: 'Priečinok pre nerozpoznané súbory (prázdne = žiadny)' },
  { kind: 'text', key: 'logsPath', label: 'Priečinok pre CSV logy' },
  {
    kind: 'select',
    key: 'contentType',
    label: 'Typ obsahu',
    options: [
      { label: 'Auto (filmy aj seriály)', value: 'Auto' },
      { label: 'Iba filmy', value: 'Movies' },
      { label: 'Iba seriály', value: 'TV' },
    ],
  },
  { kind: 'boolean', key: 'includeSidecars', label: 'Presúvať titulky a sidecar súbory?' },
  { kind: 'boolean', key: 'includeExactArtworkSidecars', label: 'Presúvať aj presne pomenované .nfo/.jpg/.png?' },
  { kind: 'boolean', key: 'keepQualityTags', label: 'Zachovať tagy kvality (1080p, x264, ...) v názve?' },
  { kind: 'boolean', key: 'skipSamples', label: 'Preskočiť malé "sample" súbory?' },
  {
    kind: 'number',
    key: 'minimumVideoSizeMB',
    label: 'Minimálna veľkosť videa v MB (pod ňou sa sample preskočí)',
  },
  { kind: 'boolean', key: 'moveUnmatched', label: 'Presúvať nerozpoznané súbory do Unmatched priečinka?' },
  { kind: 'boolean', key: 'removeEmptyFolders', label: 'Po apply zmazať prázdne priečinky v zdroji?' },
  { kind: 'boolean', key: 'enableOnlineLookup', label: 'Hľadať anglické názvy, roky a názvy epizód online cez TMDb?' },
  {
    kind: 'text',
    key: 'tmdbApiKey',
    label: 'TMDb API kľúč (zadarmo na themoviedb.org; nechaj prázdne na vypnutie)',
  },
  { kind: 'boolean', key: 'writeFileTags', label: 'Zapisovať metadáta z TMDb priamo do MKV/MP4 (Windows Details)?' },
  { kind: 'boolean', key: 'embedCoverArt', label: 'Vložiť do MKV aj obal (cover)?' },
  { kind: 'text', key: 'mkvToolNixPath', label: 'Priečinok MKVToolNix (mkvpropedit.exe, mkvmerge.exe)' },
  { kind: 'boolean', key: 'writeNfo', label: 'Vytvárať .nfo súbory (Kodi, Jellyfin, Plex NFO agent)?' },
  { kind: 'boolean', key: 'downloadArtwork', label: 'Sťahovať poster.jpg, fanart.jpg a postery sezón?' },
]

/** Reads the draft from disk; a missing or unparsable file yields the defaults. */
export function loadConfigDraft(configPath: string): ConfigDraft {
  if (!existsSync(configPath)) return DEFAULT_CONFIG_DRAFT
  try {
    const raw: Record<string, unknown> = JSON.parse(readFileSync(configPath, 'utf8'))
    const draft = { ...DEFAULT_CONFIG_DRAFT }
    for (const [key, fallback] of Object.entries(DEFAULT_CONFIG_DRAFT)) {
      const value = raw[key]
      if (typeof value === typeof fallback) Object.assign(draft, { [key]: value })
    }
    return draft
  } catch {
    return DEFAULT_CONFIG_DRAFT
  }
}

/** Writes the draft as JSON with the path settings first. */
export async function saveConfigDraft(configPath: string, draft: ConfigDraft): Promise<void> {
  const { sourcePath, moviesPath, tvShowsPath, unmatchedPath, logsPath, ...rest } = draft
  await writeFile(
    configPath,
    JSON.stringify({ sourcePath, moviesPath, tvShowsPath, unmatchedPath, logsPath, ...rest }, null, 2),
    'utf8',
  )
}
