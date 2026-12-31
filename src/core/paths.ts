import { constants, existsSync, mkdirSync } from 'node:fs'
import { access, copyFile, link, rm } from 'node:fs/promises'
import { join, parse, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export function stripTrailingSep(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

export function isUnderPath(candidate: string, root: string): boolean {
  const candidateNormalized = stripTrailingSep(candidate).toLowerCase()
  const rootNormalized = stripTrailingSep(root).toLowerCase()
  if (candidateNormalized === rootNormalized) return true
  return candidateNormalized.startsWith(rootNormalized + sep)
}

export function samePath(a: string, b: string): boolean {
  return stripTrailingSep(a).toLowerCase() === stripTrailingSep(b).toLowerCase()
}

export function hasErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

// Starting guess: a reader holds the file only for a moment.
const MAX_BUSY_TRIES = 10

/** Windows refuses to open or rename over a file that something else is using at that moment. */
export async function retryWhileBusy<T>(operation: () => Promise<T>, pollMs: number, maxTries = MAX_BUSY_TRIES): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      const busy = hasErrorCode(error, 'EPERM') || hasErrorCode(error, 'EBUSY')
      if (!busy || attempt === maxTries) throw error
      await sleep(pollMs)
    }
  }
}

export function isFileExistsError(error: unknown): boolean {
  return hasErrorCode(error, 'EEXIST')
}

// EXDEV is another drive; the rest are file systems without hard links (exFAT, FAT, SMB shares).
const LINK_UNSUPPORTED_CODES = ['EXDEV', 'EPERM', 'ENOTSUP', 'ENOSYS']

/** Whether a failed `link` means the file system cannot link, as opposed to the target existing. */
export function shouldCopyInsteadOfLink(error: unknown): boolean {
  return LINK_UNSUPPORTED_CODES.some((code) => hasErrorCode(error, code))
}

/** Moves a file and never replaces an existing target; where hard links are unavailable it copies, then deletes the source. */
export async function moveFileNoClobber(from: string, to: string): Promise<void> {
  try {
    // link fails when the target exists; rename would replace it on Windows
    await link(from, to)
  } catch (error) {
    if (!shouldCopyInsteadOfLink(error)) throw error
    await copyThenRemove(from, to)
    return
  }
  await rm(from)
}

// A failure leaves the source as the only copy: the target is removed unless it was already there (EEXIST).
async function copyThenRemove(from: string, to: string): Promise<void> {
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL)
  } catch (error) {
    if (!isFileExistsError(error)) await removeQuietly(to)
    throw error
  }
  try {
    await rm(from)
  } catch (error) {
    await removeQuietly(to)
    throw error
  }
}

// Cleanup must not replace the error that triggered it.
async function removeQuietly(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined)
}

/** Mirrors the target under the backup dir with the drive (or UNC server and share) as the first folders. */
export function backupPathFor(backupDir: string, target: string): string {
  const { root } = parse(target)
  const rootFolders = root.replace(':', '').replace(/^[\\/]+|[\\/]+$/g, '')
  return join(backupDir, rootFolders, target.slice(root.length))
}

/** Creates a folder and its parents; an existing folder, a drive root included, is left alone (Bun throws EPERM for mkdir on a root). */
export function ensureDirectory(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}
