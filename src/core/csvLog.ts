import { appendFileSync } from 'node:fs'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureDirectory } from './paths.ts'
import type { PlanRow } from './types.ts'

const CSV_COLUMNS = [
  'RunId',
  'Timestamp',
  'Mode',
  'Action',
  'MediaType',
  'Source',
  'Destination',
  'Status',
  'Confidence',
  'Reason',
  'Backup',
] as const

function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

function prefixFormulaInjection(value: string): string {
  if (/^[=+\-@]/.test(value)) {
    return `'${value}`
  }
  return value
}

function rowToFields(row: PlanRow): string[] {
  return [
    row.runId,
    row.timestamp,
    row.mode,
    row.action,
    row.mediaType,
    row.source,
    row.destination,
    row.status,
    row.confidence,
    row.reason,
    row.backupPath ?? '',
  ]
}

const CSV_HEADER = CSV_COLUMNS.join(',')

function csvLine(row: PlanRow): string {
  return rowToFields(row)
    .map((field, index) => {
      // Only apply prefixFormulaInjection to source (5), destination (6), reason (9) and backup (10)
      if (index === 5 || index === 6 || index === 9 || index === 10) {
        return prefixFormulaInjection(field)
      }
      return field
    })
    .map(escapeCsvField)
    .join(',')
}

export function writeCsvLog(rows: PlanRow[]): string {
  return [CSV_HEADER, ...rows.map(csvLine)].join('\r\n') + '\r\n'
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = []
  let field = ''
  let row: string[] = []
  let inQuotes = false
  let i = 0
  while (i < text.length) {
    const char = text[i]!
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += char
      i += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      i += 1
      continue
    }
    if (char === '\r') {
      i += 1
      continue
    }
    if (char === '\n') {
      row.push(field)
      rows.push(row)
      field = ''
      row = []
      i += 1
      continue
    }
    field += char
    i += 1
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function unstripFormulaInjection(value: string): string {
  if (/^'[=+\-@]/.test(value)) {
    return value.slice(1)
  }
  return value
}

// logs written before the Backup column have no field
function backupField(field: string | undefined): Pick<PlanRow, 'backupPath'> {
  return field === undefined || field === '' ? {} : { backupPath: unstripFormulaInjection(field) }
}

export function parseCsvLog(text: string): PlanRow[] {
  const rows = parseCsvText(text)
  if (rows.length === 0) return []
  const [, ...dataRows] = rows
  return dataRows
    .filter((fields) => fields.length > 1 || (fields[0] ?? '') !== '')
    .map((fields) => ({
      runId: fields[0] ?? '',
      timestamp: fields[1] ?? '',
      mode: (fields[2] ?? '') as PlanRow['mode'],
      action: (fields[3] ?? '') as PlanRow['action'],
      mediaType: (fields[4] ?? '') as PlanRow['mediaType'],
      source: unstripFormulaInjection(fields[5] ?? ''),
      destination: unstripFormulaInjection(fields[6] ?? ''),
      status: (fields[7] ?? '') as PlanRow['status'],
      confidence: (fields[8] ?? '') as PlanRow['confidence'],
      reason: unstripFormulaInjection(fields[9] ?? ''),
      ...backupField(fields[10]),
    }))
}

/** With `wx` it rejects when the file is there already. */
export async function saveRunLog(logsPath: string, fileName: string, rows: PlanRow[], flag: 'w' | 'wx'): Promise<string> {
  ensureDirectory(logsPath)
  const fullPath = join(logsPath, fileName)
  await writeFile(fullPath, writeCsvLog(rows), { encoding: 'utf8', flag })
  return fullPath
}

/** The run log while the run is going: each finished step is appended at once, so a run cut short still leaves one. */
export interface RunJournal {
  path: string
  record(row: PlanRow): void
}

/** Writes the header of a run's CSV log and rejects when the file is there already; `finishApplyRun` later replaces it with the complete log. */
export async function startRunLog(logsPath: string, fileName: string): Promise<RunJournal> {
  ensureDirectory(logsPath)
  const path = join(logsPath, fileName)
  // the log is what an undo works from, so another run's log must never be overwritten
  await writeFile(path, writeCsvLog([]), { encoding: 'utf8', flag: 'wx' })
  return {
    path,
    record(row) {
      // Synchronous, so the line is on disk before the next step starts and survives the process being killed.
      appendFileSync(path, `${csvLine(row)}\r\n`, 'utf8')
    },
  }
}

export async function readRunLog(logPath: string): Promise<PlanRow[]> {
  return parseCsvLog(await readFile(logPath, 'utf8'))
}

export async function listRunLogs(logsPath: string): Promise<string[]> {
  let entries: string[]
  try {
    entries = await readdir(logsPath)
  } catch {
    return []
  }
  return entries
    .filter((name) => name.startsWith('plex-organizer-') && name.endsWith('.csv'))
    .sort((a, b) => b.localeCompare(a))
    .map((name) => join(logsPath, name))
}
