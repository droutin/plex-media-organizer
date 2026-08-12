import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from './config.ts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-config-'))
  await mkdir(join(dir, 'inbox'), { recursive: true })
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function writeConfig(overrides: Record<string, unknown>) {
  const configPath = join(dir, 'organizer.config.json')
  await writeFile(
    configPath,
    JSON.stringify({
      sourcePath: '.\\inbox',
      moviesPath: '.\\library\\Movies',
      tvShowsPath: '.\\library\\TV Shows',
      ...overrides,
    }),
    'utf8',
  )
  return configPath
}

describe('loadConfig', () => {
  test('resolves relative paths against the config file directory', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.sourcePath).toBe(join(dir, 'inbox'))
    expect(config.moviesPath).toBe(join(dir, 'library', 'Movies'))
  })

  test('applies defaults for omitted optional fields', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.contentType).toBe('Auto')
    expect(config.keepQualityTags).toBe(true)
    expect(config.minimumVideoSizeMB).toBe(20)
    expect(config.logsPath).toBe(join(dir, 'logs'))
  })

  test('throws when the config file does not exist', async () => {
    await expect(loadConfig(join(dir, 'missing.json'))).rejects.toThrow('neexistuje')
  })

  test('throws when a path still contains the CHANGE_ME placeholder', async () => {
    const configPath = await writeConfig({ sourcePath: 'CHANGE_ME' })
    await expect(loadConfig(configPath)).rejects.toThrow('CHANGE_ME')
  })

  test('throws when sourcePath does not exist on disk', async () => {
    const configPath = await writeConfig({ sourcePath: '.\\does-not-exist' })
    await expect(loadConfig(configPath)).rejects.toThrow('Zdrojový priečinok')
  })

  test('throws when moveUnmatched is true but unmatchedPath is empty', async () => {
    const configPath = await writeConfig({ moveUnmatched: true })
    await expect(loadConfig(configPath)).rejects.toThrow('unmatchedPath')
  })

  test('applies TMDb defaults when omitted', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.enableOnlineLookup).toBe(true)
    expect(config.tmdbApiKey).toBe('')
    expect(config.tmdbCachePath).toBe(join(dir, 'tmdb-cache.json'))
  })

  test('resolves a relative tmdbCachePath against the config directory', async () => {
    const configPath = await writeConfig({ tmdbCachePath: '.\\cache\\tmdb.json' })
    const config = await loadConfig(configPath)
    expect(config.tmdbCachePath).toBe(join(dir, 'cache', 'tmdb.json'))
  })
})
