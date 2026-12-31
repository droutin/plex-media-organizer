import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { z } from 'zod'
import { hasErrorCode, isFileExistsError } from '../core/paths.ts'

const entrySchema = z.object({
  pid: z.int().positive(),
  id: z.string(),
  /** Null until the program's server listens. Only a local address, because the browser opens it. */
  url: z.url({ protocol: /^http$/, hostname: /^127\.0\.0\.1$/ }).nullable(),
  claimedAt: z.iso.datetime(),
})

type Entry = z.infer<typeof entrySchema>

export type InstanceClaim =
  | { kind: 'claimed'; publish: (url: string) => Promise<void>; release: () => void }
  | { kind: 'running'; url: string }
  /** Another program holds the claim and has not published its url yet. */
  | { kind: 'starting' }

// The url carries the access token. Windows ignores the mode; its temp folder is already private to the user.
const OWNER_ONLY = 0o600

const LIMITS = {
  // Starting guess: a local server answers well within a second.
  statusTimeoutMs: 1_000,
  // Starting guess: how long unreadable content may still be in the middle of a write.
  waitMs: 3_000,
  // Starting guess: a slow start still publishes its url within this.
  urlWaitMs: 30_000,
  // Windows reuses pids, so a live pid proves nothing about an old claim. Starting guess: far longer than any start.
  claimMaxAgeMs: 5 * 60_000,
  // Starting guess.
  pollMs: 50,
}
// Starting guess: each round means another start replaced the file in between.
const MAX_ROUNDS = 3
// Starting guess: a reader holds the file only for a moment.
const MAX_BUSY_TRIES = 10
// About a minute: an unpublished url lets a later start take the claim over, so a virus scan must not end this early.
const MAX_PUBLISH_TRIES = 1_200

export function instanceFilePath(configPath: string): string {
  const path = resolve(configPath)
  const key = process.platform === 'win32' ? path.toLowerCase() : path
  return join(tmpdir(), `plexmo-${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`)
}

/** Makes this program the only one for `file`, or finds the url of the one that already is. */
export async function claimInstance(file: string, limits: typeof LIMITS = LIMITS): Promise<InstanceClaim> {
  const id = randomUUID()
  const claimedAt = new Date().toISOString()
  const content = (url: string | null) => JSON.stringify({ pid: process.pid, id, url, claimedAt } satisfies Entry)

  for (let round = 0; round < MAX_ROUNDS; round++) {
    try {
      await retryWhileBusy(() => writeFile(file, content(null), { encoding: 'utf8', flag: 'wx', mode: OWNER_ONLY }), limits.pollMs)
      return {
        kind: 'claimed',
        async publish(url) {
          const current = await readText(file, limits.pollMs)
          if (current === null || parseEntry(current)?.id !== id) {
            throw new Error(`Súbor ${file} už nepatrí tomuto programu.`)
          }
          // The rename keeps a reader from seeing half of the url.
          const temporary = `${file}.${id}.tmp`
          try {
            await writeFile(temporary, content(url), { encoding: 'utf8', mode: OWNER_ONLY })
            await retryWhileBusy(() => rename(temporary, file), limits.pollMs, MAX_PUBLISH_TRIES)
          } finally {
            await rm(temporary, { force: true })
          }
        },
        release: () => release(file, id),
      }
    } catch (error) {
      if (!isFileExistsError(error)) throw error
    }
    const owner = await inspectOwner(file, limits)
    if (owner.kind !== 'dead') return owner
    // Another start may have replaced the dead program's file meanwhile.
    if (owner.text !== null && (await readText(file, limits.pollMs)) === owner.text) {
      console.warn(`Súbor po skončenom programe ${file} nahrádzam.`)
      await retryWhileBusy(() => rm(file, { force: true }), limits.pollMs)
    }
  }
  throw new Error(`Súbor ${file} sa nepodarilo obsadiť ani na ${MAX_ROUNDS} pokusy.`)
}

export async function extendPresence(url: string): Promise<void> {
  const response = await callProgram(url, 'POST', '/api/presence/extend', LIMITS.statusTimeoutMs)
  if (!response.ok) throw new Error(`Bežiaci program odpovedal ${response.status}.`)
}

// Windows refuses to open or rename over a file that another start is using at that moment.
export async function retryWhileBusy<T>(operation: () => Promise<T>, pollMs: number, maxTries = MAX_BUSY_TRIES): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      const busy = hasErrorCode(error, 'EPERM') || hasErrorCode(error, 'EBUSY')
      if (!busy || attempt === maxTries) throw error
      await setTimeout(pollMs)
    }
  }
}

/** `text` is the dead owner's file as last read, null when it is already gone. */
async function inspectOwner(
  file: string,
  limits: typeof LIMITS,
): Promise<{ kind: 'running'; url: string } | { kind: 'starting' } | { kind: 'dead'; text: string | null }> {
  const started = Date.now()
  for (;;) {
    const text = await readText(file, limits.pollMs)
    if (text === null) return { kind: 'dead', text }
    const entry = parseEntry(text)
    const waited = Date.now() - started
    if (entry === null) {
      // Unreadable content may be in the middle of a write.
      if (waited >= limits.waitMs) return { kind: 'dead', text }
    } else if (entry.url !== null) {
      return (await isServing(entry.url, limits.statusTimeoutMs))
        ? { kind: 'running', url: entry.url }
        : { kind: 'dead', text }
    } else if (!isAlive(entry.pid) || Date.now() - Date.parse(entry.claimedAt) >= limits.claimMaxAgeMs) {
      return { kind: 'dead', text }
    } else if (waited >= limits.urlWaitMs) {
      return { kind: 'starting' }
    }
    await setTimeout(limits.pollMs)
  }
}

async function isServing(url: string, timeoutMs: number): Promise<boolean> {
  try {
    return (await callProgram(url, 'GET', '/api/status', timeoutMs)).status === 200
  } catch (error) {
    // A program too slow to answer is still alive; any other failure means nothing of ours listens.
    return error instanceof Error && error.name === 'TimeoutError'
  }
}

function callProgram(url: string, method: string, path: string, timeoutMs: number): Promise<Response> {
  const target = new URL(url)
  return fetch(new URL(path, target), {
    method,
    headers: { 'x-plexmo-token': target.searchParams.get('t') ?? '' },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  })
}

async function readText(file: string, pollMs: number): Promise<string | null> {
  try {
    return await retryWhileBusy(() => readFile(file, 'utf8'), pollMs)
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return null
    throw error
  }
}

function parseEntry(text: string): Entry | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  const parsed = entrySchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM is a process of another user.
    return hasErrorCode(error, 'EPERM')
  }
}

// Synchronous so it also runs from the 'exit' handler.
function release(file: string, id: string): void {
  try {
    if (parseEntry(readFileSync(file, 'utf8'))?.id === id) rmSync(file)
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) console.warn(`Súbor bežiaceho programu ${file} sa nepodarilo zmazať.`, error)
  }
}
