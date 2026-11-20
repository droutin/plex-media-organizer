import { constants } from 'node:fs'
import { access, copyFile, link, rm } from 'node:fs/promises'
import { join, parse, sep } from 'node:path'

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

export function isFileExistsError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

function isCrossDeviceError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EXDEV'
}

/** Moves a file and never replaces an existing target; across drives it copies, then deletes the source. */
export async function moveFileNoClobber(from: string, to: string): Promise<void> {
  try {
    // link fails when the target exists; rename would replace it on Windows
    await link(from, to)
  } catch (error) {
    if (!isCrossDeviceError(error)) throw error
    await copyFile(from, to, constants.COPYFILE_EXCL)
  }
  await rm(from)
}

/** Mirrors the target under the backup dir with the drive (or UNC server and share) as the first folders. */
export function backupPathFor(backupDir: string, target: string): string {
  const { root } = parse(target)
  const rootFolders = root.replace(':', '').replace(/^[\\/]+|[\\/]+$/g, '')
  return join(backupDir, rootFolders, target.slice(root.length))
}
