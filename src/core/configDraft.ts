import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { CONTENT_TYPE_OPTIONS, DEFAULT_CONFIG_DRAFT, type ConfigDraft } from './configFields.ts'

/**
 * Reads the draft from disk. A missing file yields the defaults; invalid JSON or a non-object yields
 * the defaults with a warning; other read errors throw.
 */
export function loadConfigDraft(configPath: string): ConfigDraft {
  if (!existsSync(configPath)) return DEFAULT_CONFIG_DRAFT
  const text = readFileSync(configPath, 'utf8')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    console.warn(`Konfiguračný súbor ${configPath} nie je platný JSON, použijem predvolené hodnoty.`, error)
    return DEFAULT_CONFIG_DRAFT
  }
  if (!isPlainObject(raw)) {
    console.warn(`Konfiguračný súbor ${configPath} nie je JSON objekt, použijem predvolené hodnoty.`)
    return DEFAULT_CONFIG_DRAFT
  }
  const draft = { ...DEFAULT_CONFIG_DRAFT }
  for (const [key, fallback] of Object.entries(DEFAULT_CONFIG_DRAFT)) {
    const value = raw[key]
    if (typeof value === typeof fallback && isAllowedValue(key, value)) Object.assign(draft, { [key]: value })
  }
  return draft
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAllowedValue(key: string, value: unknown): boolean {
  return key !== 'contentType' || CONTENT_TYPE_OPTIONS.some((option) => option.value === value)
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
