import { sep } from 'node:path'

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
