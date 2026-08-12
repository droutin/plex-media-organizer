import { access, mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PlanRow, RunMode } from './types.ts'

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function applyPlanRow(row: PlanRow): Promise<PlanRow> {
  if (row.status !== 'Planned') return row
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Failed', reason: 'Zdroj už neexistuje.' }
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Cieľ vznikol počas behu; nič sa neprepísalo.' }
  }
  try {
    await mkdir(dirname(row.destination), { recursive: true })
    await rename(row.source, row.destination)
    return { ...row, status: 'Moved' }
  } catch (error) {
    return { ...row, status: 'Failed', reason: error instanceof Error ? error.message : String(error) }
  }
}

export async function applyPlan(plan: PlanRow[]): Promise<PlanRow[]> {
  const result: PlanRow[] = []
  for (const row of plan) {
    result.push(await applyPlanRow(row))
  }
  return result
}

async function listDirectoriesDeepestFirst(sourcePath: string): Promise<string[]> {
  const relativePaths = await readdir(sourcePath, { recursive: true })
  const directories: string[] = []
  for (const relativePath of relativePaths) {
    const fullPath = join(sourcePath, relativePath)
    const info = await stat(fullPath)
    if (info.isDirectory()) directories.push(fullPath)
  }
  return directories.sort((a, b) => b.length - a.length)
}

export async function removeEmptyFolders(
  sourcePath: string,
  context: { runId: string; timestamp: string; mode: RunMode },
): Promise<PlanRow[]> {
  const rows: PlanRow[] = []
  const directories = await listDirectoriesDeepestFirst(sourcePath)
  for (const directory of directories) {
    const entries = await readdir(directory)
    if (entries.length > 0) continue
    try {
      await rmdir(directory)
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Removed',
        confidence: 'High', reason: 'Prázdny priečinok.',
      })
    } catch (error) {
      rows.push({
        ...context, action: 'RemoveDirectory', mediaType: 'Directory',
        source: directory, destination: '', status: 'Failed',
        confidence: 'High', reason: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return rows
}
