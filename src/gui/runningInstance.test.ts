import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimInstance, extendPresence, instanceFilePath, retryWhileBusy } from './runningInstance.ts'

const LIMITS = { statusTimeoutMs: 200, waitMs: 300, urlWaitMs: 300, claimMaxAgeMs: 60_000, pollMs: 10 }
const TOKEN = 'secret'

let dir: string
let file: string
let servers: Array<ReturnType<typeof Bun.serve>>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'plexmo-instance-'))
  file = join(dir, 'instance.json')
  servers = []
})

afterEach(async () => {
  await Promise.all(servers.map((server) => server.stop(true)))
  await rm(dir, { recursive: true, force: true })
})

function serve(handler: (request: Request) => Response | Promise<Response>): string {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: handler })
  servers.push(server)
  return `http://127.0.0.1:${server.port}/?t=${TOKEN}`
}

function serveProgram(): string {
  return serve((request) => {
    if (request.headers.get('x-plexmo-token') !== TOKEN) return new Response('Forbidden', { status: 403 })
    const route = `${request.method} ${new URL(request.url).pathname}`
    if (route === 'GET /api/status') return Response.json({})
    if (route === 'POST /api/presence/extend') return new Response(null, { status: 204 })
    return new Response('Not found', { status: 404 })
  })
}

function writeEntry(entry: { pid: number; id: string; url: string | null; claimedAt?: string }): Promise<void> {
  return writeFile(file, JSON.stringify({ claimedAt: new Date().toISOString(), ...entry }), 'utf8')
}

function deadPid(): number {
  return Bun.spawnSync([process.execPath, '--version']).pid
}

describe('claimInstance', () => {
  test('claims when there is no file and publishes the url for the next start', async () => {
    const url = serveProgram()

    const first = await claimInstance(file, LIMITS)
    if (first.kind !== 'claimed') throw new Error('expected a claim')
    await first.publish(url)

    expect(await claimInstance(file, LIMITS)).toEqual({ kind: 'running', url })
  })

  test('counts a program too slow to answer as running', async () => {
    const url = serve(() => new Promise<Response>(() => {}))
    await writeEntry({ pid: process.pid, id: 'other', url })

    expect(await claimInstance(file, LIMITS)).toEqual({ kind: 'running', url })
  })

  test('replaces the file of a program that refuses the connection', async () => {
    const url = serveProgram()
    await servers[0]?.stop(true)
    await writeEntry({ pid: process.pid, id: 'other', url })

    expect((await claimInstance(file, LIMITS)).kind).toBe('claimed')
  })

  test('replaces the file when a foreign program answers on its port', async () => {
    await writeEntry({ pid: process.pid, id: 'other', url: serve(() => new Response('Not found', { status: 404 })) })

    expect((await claimInstance(file, LIMITS)).kind).toBe('claimed')
  })

  test.each([
    ['a corrupt file', () => writeFile(file, '{"pid":', 'utf8')],
    [
      'a file with an address other than 127.0.0.1',
      () => writeEntry({ pid: process.pid, id: 'other', url: serveProgram().replace('127.0.0.1', 'localhost') }),
    ],
    ['a file without a url left by a dead program', () => writeEntry({ pid: deadPid(), id: 'other', url: null })],
    [
      'a claim without a url that is too old to still be starting',
      () => writeEntry({ pid: process.pid, id: 'other', url: null, claimedAt: new Date(Date.now() - 120_000).toISOString() }),
    ],
  ])('replaces %s and warns', async (_, prepare) => {
    await prepare()
    const warn = spyOn(console, 'warn').mockImplementation(() => {})

    expect((await claimInstance(file, LIMITS)).kind).toBe('claimed')
    expect(warn.mock.calls.join()).toContain(file)
    warn.mockRestore()
  })

  test('leaves the file of a live program that has not published its url yet', async () => {
    await writeEntry({ pid: process.pid, id: 'other', url: null })

    expect(await claimInstance(file, LIMITS)).toEqual({ kind: 'starting' })
    expect(await readFile(file, 'utf8')).toContain('other')
  })

  test("refuses to publish over another program's file", async () => {
    const claim = await claimInstance(file, LIMITS)
    if (claim.kind !== 'claimed') throw new Error('expected a claim')
    await writeEntry({ pid: process.pid, id: 'other', url: null })

    await expect(claim.publish(serveProgram())).rejects.toThrow('nepatrí')
    expect(await readFile(file, 'utf8')).toContain('other')
  })

  test('lets one of two simultaneous starts claim and gives the other its url', async () => {
    const url = serveProgram()

    const claims = [claimInstance(file, LIMITS), claimInstance(file, LIMITS)]
    const winner = await Promise.race(claims)
    if (winner.kind !== 'claimed') throw new Error('expected a claim')
    await winner.publish(url)
    const results = await Promise.all(claims)

    expect(results.map((result) => result.kind).sort()).toEqual(['claimed', 'running'])
    expect(results).toContainEqual({ kind: 'running', url })
  })

  test('gives up after three rounds when the file keeps changing', async () => {
    let answers = 0
    const url: string = serve(async () => {
      await writeEntry({ pid: process.pid, id: `other-${++answers}`, url })
      return new Response('Not found', { status: 404 })
    })
    await writeEntry({ pid: process.pid, id: 'other', url })

    await expect(claimInstance(file, LIMITS)).rejects.toThrow('nepodarilo')
    expect(answers).toBe(3)
  })

  test('release removes its own file', async () => {
    const claim = await claimInstance(file, LIMITS)
    if (claim.kind !== 'claimed') throw new Error('expected a claim')

    claim.release()

    await expect(readFile(file, 'utf8')).rejects.toThrow('ENOENT')
  })

  test("release leaves another program's file", async () => {
    const claim = await claimInstance(file, LIMITS)
    if (claim.kind !== 'claimed') throw new Error('expected a claim')
    await writeEntry({ pid: process.pid, id: 'other', url: null })

    claim.release()

    expect(await readFile(file, 'utf8')).toContain('other')
  })
})

describe('retryWhileBusy', () => {
  const failing = (code: string, times: number) => {
    let calls = 0
    return async () => {
      if (calls++ < times) throw Object.assign(new Error(code), { code })
      return calls
    }
  }

  test.each(['EPERM', 'EBUSY'])('tries again after %s', async (code) => {
    expect(await retryWhileBusy(failing(code, 2), 1)).toBe(3)
  })

  test('gives up on a file that stays busy', async () => {
    await expect(retryWhileBusy(failing('EBUSY', 100), 1)).rejects.toThrow('EBUSY')
  })

  test('fails at once on another error', async () => {
    await expect(retryWhileBusy(failing('ENOENT', 1), 1)).rejects.toThrow('ENOENT')
  })
})

describe('extendPresence', () => {
  test('succeeds against the running program and fails when it refuses', async () => {
    await extendPresence(serveProgram())

    await expect(extendPresence(serve(() => new Response('Forbidden', { status: 403 })))).rejects.toThrow('403')
  })
})

describe('instanceFilePath', () => {
  test('gives each config its own file', () => {
    expect(instanceFilePath(join(dir, 'a.json'))).not.toBe(instanceFilePath(join(dir, 'b.json')))
  })

  test.if(process.platform === 'win32')('ignores the letter case of the config path on Windows', () => {
    expect(instanceFilePath(join(dir, 'A.json'))).toBe(instanceFilePath(join(dir, 'a.json')))
  })
})
