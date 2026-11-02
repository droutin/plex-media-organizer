import { existsSync, readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { DEFAULT_CONFIG_DRAFT, type ConfigDraft } from './configFields.ts'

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
