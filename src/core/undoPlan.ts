import { access, mkdir, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { PlanRow } from './types.ts'

export interface UndoRow {
  source: string
  destination: string
  status: 'Pending' | 'Skipped' | 'Conflict' | 'Moved' | 'Failed'
  reason: string
}

const REVERSIBLE_ACTIONS = new Set<PlanRow['action']>(['Move', 'MoveSidecar', 'MoveUnmatched'])

export function buildUndoPlan(logRows: PlanRow[]): UndoRow[] {
  const movedRows = logRows.filter((row) => row.status === 'Moved' && REVERSIBLE_ACTIONS.has(row.action))
  return [...movedRows].reverse().map((row) => ({
    source: row.destination,
    destination: row.source,
    status: 'Pending',
    reason: '',
  }))
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

export async function checkUndoRow(row: UndoRow): Promise<UndoRow> {
  if (!(await pathExists(row.source))) {
    return { ...row, status: 'Skipped', reason: 'Cieľ už neexistuje.' }
  }
  if (await pathExists(row.destination)) {
    return { ...row, status: 'Conflict', reason: 'Pôvodná cesta už existuje.' }
  }
  return row
}

export async function applyUndoRow(row: UndoRow): Promise<UndoRow> {
  const checked = await checkUndoRow(row)
  if (checked.status !== 'Pending') return checked
  await mkdir(dirname(checked.destination), { recursive: true })
  await rename(checked.source, checked.destination)
  return { ...checked, status: 'Moved' }
}
