import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareLaunch } from './launch.ts'

const LIMITS = { statusTimeoutMs: 200, waitMs: 100, urlWaitMs: 100, claimMaxAgeMs: 60_000, pollMs: 10 }

let dir: string
let opened: string[]
let errors: string[]
const ui = { openPage: (url: string) => void opened.push(url), showError: (text: string) => void errors.push(text) }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-launch-'))
  opened = []
  errors = []
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function writeEntry(url: string | null): Promise<void> {
  const entry = { pid: process.pid, id: 'other', url, claimedAt: new Date().toISOString() }
  return writeFile(join(dir, 'instance.json'), JSON.stringify(entry), 'utf8')
}

describe('prepareLaunch', () => {
  test('starts without a claim when the claim fails', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    expect(await prepareLaunch(join(dir, 'missing', 'instance.json'), ui, LIMITS)).toEqual({ kind: 'start', claim: null })
    warn.mockRestore()
  })

  test('opens the running program even when its wait cannot be extended', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: (request) => new Response('{}', { status: request.method === 'GET' ? 200 : 500 }),
    })
    const url = `http://127.0.0.1:${server.port}/?t=secret`
    await writeEntry(url)
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    expect(await prepareLaunch(join(dir, 'instance.json'), ui, LIMITS)).toEqual({ kind: 'exit', code: 0 })
    expect(opened).toEqual([url])
    warn.mockRestore()
    await server.stop(true)
  })

  test('shows a message and starts nothing while another program is still starting', async () => {
    await writeEntry(null)

    expect(await prepareLaunch(join(dir, 'instance.json'), ui, LIMITS)).toEqual({ kind: 'exit', code: 1 })
    expect(errors).toEqual(['Plex Media Organizer sa už spúšťa, ale zatiaľ neodpovedá. Skús to znova o chvíľu.'])
    expect(opened).toEqual([])
  })
})
