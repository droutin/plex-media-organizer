import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONFIG_FIELDS, DEFAULT_CONFIG_DRAFT, loadConfigDraft, saveConfigDraft } from './configDraft.ts'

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

  test('returns defaults when the file is not valid JSON', async () => {
    await writeFile(configPath, '{ not json', 'utf8')
    expect(loadConfigDraft(configPath)).toEqual(DEFAULT_CONFIG_DRAFT)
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

describe('CONFIG_FIELDS', () => {
  test('covers every draft key exactly once except the cache path the wizard never asks for', () => {
    const fieldKeys: string[] = CONFIG_FIELDS.map((field) => field.key)
    const expectedKeys = Object.keys(DEFAULT_CONFIG_DRAFT).filter((key) => key !== 'tmdbCachePath')
    expect(fieldKeys.sort()).toEqual(expectedKeys.sort())
  })

  test('offers a select option for every contentType value', () => {
    const field = CONFIG_FIELDS.find((candidate) => candidate.kind === 'select')
    expect(field?.kind === 'select' ? field.options.map((option) => option.value) : []).toEqual([
      'Auto',
      'Movies',
      'TV',
    ])
  })
})
