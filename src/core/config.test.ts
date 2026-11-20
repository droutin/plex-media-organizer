import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig, metadataOutputsEnabled } from './config.ts'
import { baseConfig } from './testing/baseConfig.ts'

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
    expect(config.tmdbCachePath).toBe(join(dir, 'tmdb-cache.sqlite'))
  })

  test('resolves a relative tmdbCachePath against the config directory', async () => {
    const configPath = await writeConfig({ tmdbCachePath: '.\\cache\\tmdb.sqlite' })
    const config = await loadConfig(configPath)
    expect(config.tmdbCachePath).toBe(join(dir, 'cache', 'tmdb.sqlite'))
  })

  test('a .json cache path resolves to .sqlite', async () => {
    const configPath = await writeConfig({ tmdbCachePath: '.\\cache\\TMDB.JSON' })
    const config = await loadConfig(configPath)
    expect(config.tmdbCachePath).toBe(join(dir, 'cache', 'TMDB.sqlite'))
  })

  test('applies metadata output defaults when omitted', async () => {
    const configPath = await writeConfig({})
    const config = await loadConfig(configPath)
    expect(config.writeFileTags).toBe(true)
    expect(config.writeNfo).toBe(true)
    expect(config.downloadArtwork).toBe(true)
    expect(config.embedCoverArt).toBe(true)
    expect(config.mkvToolNixPath).toBe('C:\\Program Files\\MKVToolNix')
  })

  test('resolves a relative mkvToolNixPath against the config directory', async () => {
    const configPath = await writeConfig({ mkvToolNixPath: '.\\tools\\mkv' })
    const config = await loadConfig(configPath)
    expect(config.mkvToolNixPath).toBe(join(dir, 'tools', 'mkv'))
  })
})

describe('metadataOutputsEnabled', () => {
  const online = { enableOnlineLookup: true, tmdbApiKey: 'key' }

  test('is true when online lookup works and one output is on', () => {
    expect(metadataOutputsEnabled(baseConfig({ ...online, writeNfo: true }))).toBe(true)
  })

  test('is false when every output is off', () => {
    expect(metadataOutputsEnabled(baseConfig(online))).toBe(false)
  })

  test('is false without an API key even when outputs are on', () => {
    expect(metadataOutputsEnabled(baseConfig({ enableOnlineLookup: true, tmdbApiKey: '', writeFileTags: true }))).toBe(false)
  })

  test('is false when online lookup is disabled', () => {
    expect(metadataOutputsEnabled(baseConfig({ enableOnlineLookup: false, tmdbApiKey: 'key', downloadArtwork: true }))).toBe(false)
  })

  test('ignores embedCoverArt alone', () => {
    expect(metadataOutputsEnabled(baseConfig({ ...online, embedCoverArt: true }))).toBe(false)
  })
})
