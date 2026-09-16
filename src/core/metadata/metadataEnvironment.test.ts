import { describe, expect, test } from 'bun:test'
import { baseConfig } from '../testing/baseConfig.ts'
import { detectMetadataEnvironment, mkvPropertyHandlerFromRegQuery } from './metadataEnvironment.ts'

describe('mkvPropertyHandlerFromRegQuery', () => {
  test('recognizes the Icaros CLSID in any letter case', () => {
    const output =
      '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\...\\.mkv\r\n    (Default)    REG_SZ    {0c08e3bb-d10b-4cc9-b1b3-701f5be9d6ec}\r\n'
    expect(mkvPropertyHandlerFromRegQuery(output)).toBe('icaros')
  })

  test('treats any other handler as other', () => {
    expect(mkvPropertyHandlerFromRegQuery('(Default) REG_SZ {C591F150-4106-4141-B5C1-30B2101453BD}')).toBe('other')
  })
})

describe('detectMetadataEnvironment', () => {
  test('reports missing MKVToolNix for a wrong directory', async () => {
    const environment = await detectMetadataEnvironment(baseConfig({ mkvToolNixPath: 'C:\\definitely\\not\\here' }))
    expect(environment.mkvToolNixAvailable).toBe(false)
    expect(environment.isMoovBeforeMdat('C:\\definitely\\not\\here.mp4')).toBe(false)
    expect(environment.isPlexorgNfo('C:\\definitely\\not\\here.nfo')).toBe(false)
  })
})
