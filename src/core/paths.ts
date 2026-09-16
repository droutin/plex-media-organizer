import { access } from 'node:fs/promises'
import { sep } from 'node:path'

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
