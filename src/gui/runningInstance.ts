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
  /** Null until the program's server listens. */
  url: z.url().nullable(),
})

type Entry = z.infer<typeof entrySchema>

export type InstanceClaim =
  | { kind: 'claimed'; publish: (url: string) => Promise<void>; release: () => void }
  | { kind: 'running'; url: string }

// Starting guesses: a local server answers well within a second, and publishes its url soon after it claims.
const LIMITS = { statusTimeoutMs: 1_000, waitMs: 3_000, pollMs: 50 }
const MAX_ROUNDS = 3
const MAX_RENAMES = 10

export function instanceFilePath(configPath: string): string {
  const path = resolve(configPath)
  const key = process.platform === 'win32' ? path.toLowerCase() : path
  return join(tmpdir(), `plexmo-${createHash('sha256').update(key).digest('hex').slice(0, 16)}.json`)
}

/** Makes this program the only one for `file`, or finds the url of the one that already is. */
export async function claimInstance(file: string, limits: typeof LIMITS = LIMITS): Promise<InstanceClaim> {
  const id = randomUUID()
  const content = (url: string | null) => JSON.stringify({ pid: process.pid, id, url } satisfies Entry)

  for (let round = 0; round < MAX_ROUNDS; round++) {
    try {
      await writeFile(file, content(null), { encoding: 'utf8', flag: 'wx' })
      return {
        kind: 'claimed',
        async publish(url) {
          // The rename keeps a reader from seeing half of the url.
          const temporary = `${file}.${id}.tmp`
          await writeFile(temporary, content(url), 'utf8')
          await replaceFile(temporary, file)
        },
        release: () => release(file, id),
      }
    } catch (error) {
      if (!isFileExistsError(error)) throw error
    }
    const owner = await inspectOwner(file, limits)
    if (owner.kind === 'running') return owner
    // Another start may have replaced the dead program's file meanwhile.
    if ((await readText(file)) === owner.text) await rm(file, { force: true })
  }
  throw new Error(`Súbor ${file} sa nepodarilo obsadiť ani na ${MAX_ROUNDS} pokusy.`)
}

export async function extendPresence(url: string): Promise<void> {
  const response = await callProgram(url, 'POST', '/api/presence/extend', LIMITS.statusTimeoutMs)
  if (!response.ok) throw new Error(`Bežiaci program odpovedal ${response.status}.`)
}

// Windows refuses a rename over a file that another start is reading at that moment.
async function replaceFile(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (!hasErrorCode(error, 'EPERM') || attempt === MAX_RENAMES) throw error
      await setTimeout(LIMITS.pollMs)
    }
  }
}

/** `text` is the dead owner's file as last read, null when it is already gone. */
async function inspectOwner(
  file: string,
  limits: typeof LIMITS,
): Promise<{ kind: 'running'; url: string } | { kind: 'dead'; text: string | null }> {
  const deadline = Date.now() + limits.waitMs
  for (;;) {
    const text = await readText(file)
    if (text === null) return { kind: 'dead', text }
    const entry = parseEntry(text)
    if (entry !== null && entry.url !== null) {
      return (await isServing(entry.url, limits.statusTimeoutMs))
        ? { kind: 'running', url: entry.url }
        : { kind: 'dead', text }
    }
    // Unreadable content may be in the middle of a write.
    if ((entry !== null && !isAlive(entry.pid)) || Date.now() >= deadline) return { kind: 'dead', text }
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

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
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
