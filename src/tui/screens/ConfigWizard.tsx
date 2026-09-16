import { useState } from 'react'
import { Box, Text } from 'ink'
import TextInput from 'ink-text-input'
import SelectInput from 'ink-select-input'
import { existsSync, readFileSync } from 'node:fs'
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
  writeFileTags: boolean
  writeNfo: boolean
  downloadArtwork: boolean
  embedCoverArt: boolean
  mkvToolNixPath: string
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
  writeFileTags: true,
  writeNfo: true,
  downloadArtwork: true,
  embedCoverArt: true,
  mkvToolNixPath: 'C:\\Program Files\\MKVToolNix',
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
  | 'mkvToolNixPath'
type BooleanFieldKey =
  | 'includeSidecars'
  | 'includeExactArtworkSidecars'
  | 'keepQualityTags'
  | 'skipSamples'
  | 'moveUnmatched'
  | 'removeEmptyFolders'
  | 'enableOnlineLookup'
  | 'writeFileTags'
  | 'writeNfo'
  | 'downloadArtwork'
  | 'embedCoverArt'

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
  { kind: 'boolean', key: 'writeFileTags', label: 'Zapisovať metadáta z TMDb priamo do MKV/MP4 (Windows Details)?' },
  { kind: 'boolean', key: 'embedCoverArt', label: 'Vložiť do MKV aj obal (cover)?' },
  { kind: 'text', key: 'mkvToolNixPath', label: 'Priečinok MKVToolNix (mkvpropedit.exe, mkvmerge.exe)' },
  { kind: 'boolean', key: 'writeNfo', label: 'Vytvárať .nfo súbory (Kodi, Jellyfin, Plex NFO agent)?' },
  { kind: 'boolean', key: 'downloadArtwork', label: 'Sťahovať poster.jpg, fanart.jpg a postery sezón?' },
]

function loadInitialDraft(configPath: string): ConfigDraft {
  if (!existsSync(configPath)) return DEFAULT_DRAFT
  try {
    const raw = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, unknown>
    const draft = { ...DEFAULT_DRAFT }
    for (const key of Object.keys(DEFAULT_DRAFT) as Array<keyof ConfigDraft>) {
      const value = raw[key]
      if (typeof value === typeof draft[key]) {
        ;(draft[key] as unknown) = value
      }
    }
    return draft
  } catch {
    return DEFAULT_DRAFT
  }
}

export interface ConfigWizardProps {
  configPath: string
  onDone: (configPath: string) => void
}

export function ConfigWizard({ configPath, onDone }: ConfigWizardProps) {
  const [stepIndex, setStepIndex] = useState(0)
  const [draft, setDraft] = useState<ConfigDraft>(() => loadInitialDraft(configPath))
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
    const initialIndex = Math.max(
      0,
      CONTENT_TYPE_OPTIONS.findIndex((option) => option.value === draft.contentType),
    )
    return (
      <Box flexDirection="column">
        <Text>{step.label}:</Text>
        <SelectInput
          items={CONTENT_TYPE_OPTIONS}
          initialIndex={initialIndex}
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
        initialIndex={draft[step.key] ? 0 : 1}
        onSelect={(item) => void commit({ ...draft, [step.key]: item.value === 'true' })}
      />
    </Box>
  )
}
