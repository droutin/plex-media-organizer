import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { fixturePath } from './fixtures/fixtures.ts'
import {
  openWindowsPropertySession,
  WindowsPropertyError,
  type WindowsPropertySession,
} from './windowsPropertyStore.ts'

// PowerShell compiles the C# helper on start; that alone can exceed the 5 s default
const POWERSHELL_TIMEOUT_MS = 60_000

describe.skipIf(process.platform !== 'win32')('Windows Property System session', () => {
  let dir: string
  let session: WindowsPropertySession

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'plexmo-propstore-'))
    session = await openWindowsPropertySession(dir)
  }, POWERSHELL_TIMEOUT_MS)

  afterAll(async () => {
    await session.close()
    await rm(dir, { recursive: true, force: true })
  })

  test('writes MP4 properties and reads them back', async () => {
    const clip = join(dir, 'clip.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    await session.write(clip, {
      'System.Title': 'Čučoriedka & "Test"',
      'System.Media.Year': 1999,
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': ['Lana Wachowski', 'Lilly Wachowski'],
      'System.Rating': 75,
      'System.Media.ContentDistributor': 'TMDb',
    })
    const values = await session.read(clip, [
      'System.Title',
      'System.Media.Year',
      'System.Music.Genre',
      'System.Video.Director',
      'System.Rating',
      'System.Media.ContentDistributor',
    ])
    expect(values).toEqual({
      'System.Title': 'Čučoriedka & "Test"',
      'System.Media.Year': '1999',
      'System.Music.Genre': 'Action / Science Fiction',
      'System.Video.Director': 'Lana Wachowski; Lilly Wachowski',
      'System.Rating': '75',
      'System.Media.ContentDistributor': 'TMDb',
    })
  }, POWERSHELL_TIMEOUT_MS)

  test('reports a failed write without ending the session', async () => {
    await expect(session.write(join(dir, 'missing.mp4'), { 'System.Title': 'x' })).rejects.toBeInstanceOf(
      WindowsPropertyError,
    )
    const clip = join(dir, 'again.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    await session.write(clip, { 'System.Title': 'Still alive' })
    expect(await session.read(clip, ['System.Title'])).toEqual({ 'System.Title': 'Still alive' })
  }, POWERSHELL_TIMEOUT_MS)

  test('ends the PowerShell process and rejects with the reason when a read is aborted', async () => {
    const own = await openWindowsPropertySession(dir)
    const abort = new AbortController()
    const reason = new Error('stopped')
    const read = own.read(join(dir, 'clip.mp4'), ['System.Title'], abort.signal)
    // long enough for the read to be sent, much shorter than a PowerShell start
    await setTimeout(100)

    abort.abort(reason)

    // the rejection comes only after the process has exited
    await expect(read).rejects.toBe(reason)
    await expect(own.read(join(dir, 'clip.mp4'), ['System.Title'])).rejects.toThrow('PowerShell session je ukončená.')
  }, POWERSHELL_TIMEOUT_MS)

  test('omits properties the file does not have', async () => {
    const clip = join(dir, 'untagged.mp4')
    await copyFile(fixturePath('clip.mp4'), clip)
    expect(await session.read(clip, ['System.Media.Producer'])).toEqual({})
  }, POWERSHELL_TIMEOUT_MS)
})
