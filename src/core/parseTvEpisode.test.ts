import { describe, expect, test } from 'bun:test'
import { parseTvEpisode, type SourceFile } from './parseTvEpisode.ts'

function file(overrides: Partial<SourceFile>): SourceFile {
  return {
    fullPath: 'C:\\Inbox\\file.mkv',
    directoryName: 'C:\\Inbox',
    baseName: 'file',
    extension: '.mkv',
    sizeBytes: 500_000_000,
    ...overrides,
  }
}

describe('parseTvEpisode', () => {
  test('parses SxxEyy with show name and year in the stem', () => {
    const result = parseTvEpisode(
      file({ baseName: 'Breaking.Bad.2008.S01E02.1080p.BluRay.x264-GROUP' }),
      'C:\\Inbox',
      true,
    )
    expect(result?.title).toBe('Breaking Bad')
    expect(result?.year).toBe(2008)
    expect(result?.season).toBe(1)
    expect(result?.episode).toBe(2)
    expect(result?.episodeEnd).toBeNull()
    expect(result?.targetBaseName).toContain('S01E02')
    expect(result?.targetBaseName).toContain('[1080p BluRay x264]')
    expect(result?.confidence).toBe('High')
  })

  test('parses a double-episode range S01E02-E03', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show S01E02-E03' }), 'C:\\Inbox', false)
    expect(result?.episode).toBe(2)
    expect(result?.episodeEnd).toBe(3)
    expect(result?.targetBaseName).toContain('S01E02-E03')
  })

  test('parses the 1x02 alternate pattern', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show 1x02' }), 'C:\\Inbox', false)
    expect(result?.season).toBe(1)
    expect(result?.episode).toBe(2)
  })

  test('falls back to the parent folder name when the stem has no show name', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'S01E02',
        directoryName: 'C:\\Inbox\\Some Show\\Season 01',
        fullPath: 'C:\\Inbox\\Some Show\\Season 01\\S01E02.mkv',
      }),
      'C:\\Inbox',
      false,
    )
    expect(result?.title).toBe('Some Show')
  })

  test('skips a bare "S01" season folder (not just "Season 01") when falling back to the show name', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'S01E01 - Cartman',
        directoryName: 'C:\\Inbox\\South Park CZ\\S01',
        fullPath: 'C:\\Inbox\\South Park CZ\\S01\\S01E01 - Cartman.mkv',
      }),
      'C:\\Inbox',
      false,
    )
    expect(result?.title).toBe('South Park')
  })

  test('falls back to an ancestor folder year when the stem has none', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'Some Show S01E02',
        directoryName: 'C:\\Inbox\\Some Show (2015)',
        fullPath: 'C:\\Inbox\\Some Show (2015)\\Some Show S01E02.mkv',
      }),
      'C:\\Inbox',
      false,
    )
    expect(result?.year).toBe(2015)
    expect(result?.confidence).toBe('High')
  })

  test('is Medium confidence with a warning when no year is found anywhere', () => {
    const result = parseTvEpisode(file({ baseName: 'Some Show S01E02' }), 'C:\\Inbox', false)
    expect(result?.year).toBeNull()
    expect(result?.confidence).toBe('Medium')
    expect(result?.warning).not.toBe('')
  })

  test('returns null when there is no episode pattern', () => {
    expect(parseTvEpisode(file({ baseName: 'Some Movie 2020' }), 'C:\\Inbox', false)).toBeNull()
  })

  test('strips audio-track language tags out of the show title', () => {
    const result = parseTvEpisode(file({ baseName: 'House of the Dragon ENG ITA S01E01' }), 'C:\\Inbox', false)
    expect(result?.title).toBe('House of the Dragon')
  })

  test('real-world Italian release: strips ITA/ENG/quality noise from the episode title, keeps the Italian words', () => {
    const result = parseTvEpisode(
      file({
        baseName: 'House.of.the.Dragon.S01E01.Gli.eredi.del.drago.ITA.ENG.2160p.UHD.BluRay.x265-MeM.GP',
      }),
      'C:\\Inbox',
      true,
    )
    expect(result?.title).toBe('House of the Dragon')
    expect(result?.season).toBe(1)
    expect(result?.episode).toBe(1)
    expect(result?.targetBaseName).toContain('Gli eredi del drago')
    expect(result?.targetBaseName).not.toContain('ITA')
    expect(result?.targetBaseName).not.toContain('ENG')
  })

  test('leaves the episode title out when only release tags follow the episode code', () => {
    const result = parseTvEpisode(
      file({ baseName: 'Zradci.S03E01.1080p.WEBRip.x264-ZNEX' }),
      'C:\\Inbox',
      true,
      { title: 'Zrádci', year: 2024 },
    )
    expect(result?.targetBaseName).toBe('Zrádci (2024) - S03E01 [1080p WEBRip x264]')
  })
})

describe('parseTvEpisode with a TMDb override', () => {
  test('uses the override show title and year', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
    })
    expect(result?.title).toBe('Game of Thrones')
    expect(result?.year).toBe(2011)
    expect(result?.folderName).toBe('Game of Thrones (2011)')
  })

  test('uses the override episode title in the file name', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
      episodeTitle: 'Winter Is Coming',
    })
    expect(result?.targetBaseName).toContain('Winter Is Coming')
  })

  test('keeps the locally extracted episode title when the override has none', () => {
    const result = parseTvEpisode(file({ baseName: 'Hra o truny S01E01 Prvy Diel' }), 'C:\\Inbox', false, {
      title: 'Game of Thrones',
      year: 2011,
    })
    expect(result?.targetBaseName).toContain('Prvy Diel')
  })
})
