import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CONFIG_DRAFT } from './configFields.ts'
import { loadConfigDraft, saveConfigDraft } from './configDraft.ts'

let dir: string
let configPath: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexorg-draft-'))
  configPath = join(dir, 'organizer.config.json')
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('loadConfigDraft', () => {
  test('returns defaults when the file is missing', () => {
    expect(loadConfigDraft(configPath)).toEqual(DEFAULT_CONFIG_DRAFT)
  })

  test('returns defaults and warns with the path when the file is not valid JSON', async () => {
    await writeFile(configPath, '{ not json', 'utf8')
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(loadConfigDraft(configPath)).toEqual(DEFAULT_CONFIG_DRAFT)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain(configPath)
    } finally {
      warn.mockRestore()
    }
  })

  test.each(['null', '[1]', '5', '"x"'])('returns defaults and warns with the path when the JSON is %s', async (json) => {
    await writeFile(configPath, json, 'utf8')
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(loadConfigDraft(configPath)).toEqual(DEFAULT_CONFIG_DRAFT)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain(configPath)
    } finally {
      warn.mockRestore()
    }
  })

  test('falls back to Auto for a contentType outside the select options', async () => {
    await writeFile(configPath, JSON.stringify({ contentType: 'movies' }), 'utf8')
    expect(loadConfigDraft(configPath).contentType).toBe('Auto')
  })

  test('rethrows a read error that is not a JSON syntax error', async () => {
    await mkdir(configPath)
    expect(() => loadConfigDraft(configPath)).toThrow()
  })

  test('keeps only keys whose type matches the default', async () => {
    await writeFile(
      configPath,
      JSON.stringify({
        sourcePath: 'D:\\incoming',
        moviesPath: 42,
        minimumVideoSizeMB: 'big',
        skipSamples: false,
        writeNfo: 'yes',
        contentType: 'TV',
        unknownKey: true,
      }),
      'utf8',
    )
    expect(loadConfigDraft(configPath)).toEqual({
      ...DEFAULT_CONFIG_DRAFT,
      sourcePath: 'D:\\incoming',
      skipSamples: false,
      contentType: 'TV',
    })
  })
})

describe('saveConfigDraft', () => {
  test('writes path keys first and round-trips through loadConfigDraft', async () => {
    const draft = { ...DEFAULT_CONFIG_DRAFT, minimumVideoSizeMB: 50, writeNfo: false }
    await saveConfigDraft(configPath, draft)

    const text = await readFile(configPath, 'utf8')
    expect(Object.keys(JSON.parse(text)).slice(0, 5)).toEqual([
      'sourcePath',
      'moviesPath',
      'tvShowsPath',
      'unmatchedPath',
      'logsPath',
    ])
    expect(text).toContain('\n  "sourcePath"')
    expect(loadConfigDraft(configPath)).toEqual(draft)
  })

  test('puts path keys first even when the draft lists them last', async () => {
    const { sourcePath, moviesPath, tvShowsPath, unmatchedPath, logsPath, ...rest } = DEFAULT_CONFIG_DRAFT
    await saveConfigDraft(configPath, { ...rest, logsPath, unmatchedPath, tvShowsPath, moviesPath, sourcePath })

    const keys = Object.keys(JSON.parse(await readFile(configPath, 'utf8')))
    expect(keys.slice(0, 5)).toEqual(['sourcePath', 'moviesPath', 'tvShowsPath', 'unmatchedPath', 'logsPath'])
  })
})
